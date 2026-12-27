import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { contactChannels, contactIssue, type ApplicationContact } from '../shared/admission.js'
import type { Config } from './config.js'

export const contactFields = z.strictObject({ channel: z.enum(contactChannels), value: z.string().max(128) })
type Options = Pick<Config, 'dataDir' | 'authenticatorKey'>
const purpose = 'dyson/application-contact/v1'
const ivSize = 12, tagSize = 16, blockSize = 192
const header = 1 + ivSize + tagSize

// Node's mode argument does not restrict a Windows DACL. Only a legacy
// installation needs this check. Never pass credentials to the child process.
const aclCheck = String.raw`
$ErrorActionPreference='Stop'
$allowed = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')
# The service runs Windows PowerShell 5.1 with a minimal environment.
# Read the same ACLs directly so module discovery cannot stall a request.
$items = @([IO.Directory]::GetAccessControl($env:DSP_CONTACT_DIR))
if ($env:DSP_CONTACT_FILE) { $items += [IO.File]::GetAccessControl($env:DSP_CONTACT_FILE) }
foreach ($acl in $items) {
  if (!$acl) { throw 'acl' }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw 'owner' }
  $rules = $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if (!$rules.Count) { throw 'acl' }
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { throw 'acl' }
  }
}
`
// Avoid starting Windows PowerShell for each public application. Recheck
// ownership and ACLs on restart, identity or metadata changes, or after a minute.
// Cache no secret bytes. Every operation still inspects and opens the key file.
const checked = new WeakMap<Options, { stamp: string; until: number }>()
function privateAccess(config: Options, file?: string) {
  const dir = config.dataDir
  if (process.platform !== 'win32') {
    for (const path of file ? [dir, file] : [dir]) {
      const info = lstatSync(path)
      if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw Error()
    }
    return
  }
  const root = process.env.SystemRoot
  if (!root) throw Error()
  const stamp = file && [dir, file].map(path => {
    const s = lstatSync(path, { bigint: true })
    return [s.dev, s.ino, s.ctimeNs, s.mtimeNs].join('/')
  }).join(':')
  const current = checked.get(config)
  if (stamp && current?.stamp === stamp && current.until > Date.now()) return
  execFileSync(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', aclCheck], {
      windowsHide: true, timeout: 5000, stdio: 'ignore',
      env: { SystemRoot: root, WINDIR: root, DSP_CONTACT_DIR: dir, DSP_CONTACT_FILE: file ?? '' }
    })
  if (stamp) checked.set(config, { stamp, until: Date.now() + 60_000 })
}

function legacyKey(config: Options, create: boolean) {
  const dir = config.dataDir
  if (!isAbsolute(dir) || /^[\\/]{2}/.test(dir) || dir === dirname(dir)) throw Error()
  for (let p = dir; p !== dirname(p); p = dirname(p)) {
    if (!lstatSync(p).isDirectory()) throw Error()
  }
  const path = join(dir, 'application-contact.key')
  if (create && !lstatSync(path, { throwIfNoEntry: false })) {
    privateAccess(config)
    const bytes = randomBytes(32)
    try {
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o600, flush: true })
    } finally {
      bytes.fill(0)
    }
  }
  const info = lstatSync(path, { bigint: true })
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n || info.size !== 32n) throw Error()
  privateAccess(config, path)
  const fd = openSync(path, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.nlink !== 1n || opened.size !== 32n ||
        opened.dev !== info.dev || opened.ino !== info.ino) throw Error()
    const bytes = Buffer.alloc(32)
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw Error()
    return bytes
  } finally {
    closeSync(fd)
  }
}

function contactKey(config: Options, create: boolean) {
  if (config.authenticatorKey === undefined) return legacyKey(config, create)
  const master = Buffer.from(config.authenticatorKey, 'base64url')
  try {
    if (master.length !== 32 || master.toString('base64url') !== config.authenticatorKey) throw Error()
    return createHmac('sha256', master).update(purpose).digest()
  } finally {
    master.fill(0)
  }
}

// A fixed-width plaintext avoids exposing the channel or account length.
// Layout: version byte, 96-bit nonce, 128-bit authentication tag, ciphertext.
export function sealContact(config: Options, id: string, contact: ApplicationContact, create: boolean) {
  const iv = randomBytes(ivSize)
  const bytes = Buffer.alloc(blockSize, 0x20)
  const key = contactKey(config, create)
  try {
    const json = JSON.stringify(contact)
    if (Buffer.byteLength(json) > bytes.length) throw Error()
    bytes.write(json)
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: tagSize })
    cipher.setAAD(Buffer.from(id))
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()])
    return Buffer.concat([Buffer.of(1), iv, cipher.getAuthTag(), encrypted])
  } finally {
    key.fill(0)
    bytes.fill(0)
  }
}

export function openContact(config: Options, id: string, envelope: unknown): ApplicationContact {
  if (!(envelope instanceof Uint8Array) || envelope.byteLength !== header + blockSize || envelope[0] !== 1)
    throw Error()
  const key = contactKey(config, false)
  let bytes: Buffer | undefined
  try {
    const iv = envelope.subarray(1, 1 + ivSize)
    const cipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: tagSize })
    cipher.setAAD(Buffer.from(id))
    cipher.setAuthTag(envelope.subarray(1 + ivSize, header))
    bytes = cipher.update(envelope.subarray(header))
    cipher.final()
    const contact = contactFields.parse(JSON.parse(bytes.toString('utf8')))
    if (!contact.value.trim() || contactIssue(contact, '', '')) throw Error()
    return contact
  } finally {
    bytes?.fill(0)
    key.fill(0)
  }
}
