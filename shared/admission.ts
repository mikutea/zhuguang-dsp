export type ApplicationState = 'pending' | 'approved' | 'rejected' | 'claimed' | 'cancelled'
export type ApplicationDecision = 'approve' | 'reject' | 'cancel'
export type AdmissionReceipt = { ticket: string; verification: string; expiresAt: string }
export type AdmissionStatus = { state: ApplicationState; verification: string; expiresAt: string }
export type AdmissionClaim = { code: string }
export const contactChannels = ['qq', 'wechat', 'email'] as const
export type ContactChannel = (typeof contactChannels)[number]
export type ApplicationContact = { channel: ContactChannel; value: string }
export const contactLabels = { qq: 'QQ 号', wechat: '微信号', email: '邮箱' }

// Match the same deliberately narrow, single-account formats in the form and API.
// Empty input is equivalent to omitting contact, even after selecting a channel.
export function contactIssue({ channel, value }: ApplicationContact, name: string, reason: string) {
  if (value.length > 128 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value))
    return '联系方式限一行，最多 128 个字符。'
  const account = value.trim()
  if (!account) return
  if (channel === 'qq' && !/^[1-9]\d{4,11}$/.test(account)) return '请填写 5 至 12 位 QQ 号，或留空。'
  if (channel === 'wechat' && !/^[a-zA-Z][\w-]{5,19}$/.test(account))
    return '微信号须以字母开头，限 6 至 20 位字母、数字、下划线或短横线。也可以留空。'
  if (channel === 'email') {
    const [local, domain, extra] = account.split('@')
    if (
      extra !== undefined || !domain || local.length > 64 ||
      !/^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*$/i.test(local) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)
    ) return '请填写完整的邮箱地址，或留空。'
  }
  if ([name, reason].some(field => field.toLowerCase().includes(account.toLowerCase())))
    return '请从昵称和理由中移除联系方式，只在选填栏填写。'
}

export type Application = Omit<AdmissionStatus, 'verification'> & {
  id: string
  nickname: string
  reason: string
  createdAt: string
  hasContact?: true
}
export type Applications = { applications: Application[] }
