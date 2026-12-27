"""Pack reviewed host and LAN releases from a clean public build, never a live instance."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
NODE_SHA = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e"
LAN = "Zhuguang-LAN.exe"
NODE_LICENSE = "64baf6633cdbe45fcb8c0cabcb9c278b325b1ff1f828b51481d4e4e2b4c8c7c6"
MAX = 128 * 1024 * 1024


def check(condition, text):
    if not condition:
        raise ValueError(text)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    path = path.absolute()
    check(not path.is_symlink() and path.resolve() == path and path.is_file()
          and path.stat().st_nlink == 1 and path.stat().st_size < MAX, "Unexpected build input")
    return path.read_bytes()


def add(files, name, data):
    check(not PurePosixPath(name).is_absolute() and not re.search(r"[:\\\x00-\x1f]", name)
          and not any(p in ("", ".", "..") or p.endswith((" ", ".")) for p in name.split("/"))
          and len(name) < 185 and name not in files, "Unexpected or duplicate archive path")
    check(not re.search(r"(\.key|\.pem|\.sqlite.*|\.cfg|\.zglan|\.server|\.moddsv|\.dsv|\.pfx|\.bak|\.pdb|\.env.*|\.zip)$", name, re.I)
          and PurePosixPath(name).name not in ("control.config.json","mod-lock.json","signing.key"), "Private data in package")
    check(not re.search(rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|scrypt-v1:[\w-]{22}:[\w-]{43}", data),
          "Credential material in package")
    files[name] = data


def release(directory, filename, files):
    check(len({k.casefold() for k in files}) == len(files), "Duplicate path under Windows")
    out = directory / filename
    with zipfile.ZipFile(out,"x",compression=zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=(2000,1,1,0,0,0))
            info.external_attr = 0o100644 << 16
            z.writestr(info,files[name],compress_type=zipfile.ZIP_DEFLATED,compresslevel=6)
    with zipfile.ZipFile(out) as z:
        check(z.namelist() == sorted(files) and all(z.read(k)==v for k,v in files.items()),"Archive mismatch")
    return sha(read(out)) + "  " + filename + "\n"


def check_lan_exe(data, version):
    """Inspect the bytes to be packed. Do not start the player or trust a file name."""
    exe = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    command = (
        "$ErrorActionPreference='Stop'; "
        "$info = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:ZHUGUANG_EXE); "
        "$info.ProductVersion; $info.FileVersion"
    )
    with tempfile.TemporaryDirectory(prefix="zhuguang-pe-") as work:
        sample = Path(work) / LAN
        sample.write_bytes(data)
        info = subprocess.run([str(exe), "-NoProfile", "-NonInteractive", "-Command", command],
                              env={**os.environ, "ZHUGUANG_EXE": str(sample)}, check=True,
                              capture_output=True, text=True, timeout=30)
    check(info.stdout.splitlines() == [version, version + ".0"], "Unexpected LAN executable version")


def panel(files, version, archive):
    name = "dyson-control-" + version + "-windows.zip"
    check(archive.name == name and read(archive.with_suffix(".zip.sha256")).decode("ascii").strip()
          == sha(read(archive)) + "  " + name, "Panel checksum mismatch")
    with zipfile.ZipFile(archive) as z:
        manifest = json.loads(z.read("release-manifest.json"))
        check(manifest["name"]=="dyson-control" and manifest["version"]==version and
              len(z.infolist()) == len(manifest["files"])+1 and len(z.infolist())<4096 and
              sum(i.file_size for i in z.infolist())<MAX, "Panel manifest mismatch")
        for row in manifest["files"]:
            data = z.read(row["path"])
            check(sha(data)==row["sha256"] and len(data)==row["bytes"],"Panel member changed")
            add(files,row["path"],data)
        add(files,"release-manifest.json",z.read("release-manifest.json"))
    check(all(x in files for x in ["Setup.cmd","Start.cmd","Starter.cmd","Demo.cmd",
          "scripts/windows/ai-deploy.ps1","docs/ai-deploy.md","dist/server/lan.js","dist/server/cli.js",
          "dist/server/addons/starter.js","dist/web/index.html"]), "Use the community panel archive")
    for name in ("package-lock.json","package.json","AGENTS.md","SECURITY.md","CONTRIBUTING.md","Host.cmd",
                 "shared/host.ts","launcher/player-guide.txt","launcher/offline/README.md"):
        data=read(ROOT/name)
        if name in files:
            check(files[name]==data,"Build and source mismatch")
        else:
            add(files,name,data)
    for name in ["scripts/selfhost/"+n+".ps1" for n in ("bridge-files","path-policy","game-task",
                 "configure-game","interactive","start-game")]:
        add(files,name,read(ROOT/name))


def dependencies(files, runtime, npm, offline):
    node = runtime/"node.exe"
    check(sha(read(node))==NODE_SHA and sha(read(runtime/"LICENSE"))==NODE_LICENSE,
          "Unexpected Windows x64 Node.js 24.24.0 runtime or license")
    add(files,"runtime/node.exe",read(node))
    add(files,"runtime/LICENSE",read(runtime/"LICENSE"))
    with tempfile.TemporaryDirectory(prefix="zhuguang-deps-") as path:
        work = Path(path)
        for name in ("package.json","package-lock.json"):
            (work/name).write_bytes(files[name])
        args=[str(node),str(npm),"ci","--ignore-scripts","--no-fund","--no-audit","--bin-links=false","--omit=dev"]
        if offline:
            args.append("--offline")
        env={k:v for k,v in os.environ.items() if k.upper() in (
             "SYSTEMROOT","WINDIR","TEMP","TMP","USERPROFILE","APPDATA","LOCALAPPDATA","PROGRAMFILES","PATH")}
        subprocess.run(args,cwd=work,check=True,env=env,shell=False)
        packages=json.loads(files["package-lock.json"])["packages"]
        for name in sorted((work/"node_modules").rglob("*")):
            check(not name.is_symlink() and name.resolve()==name,"Dependency links not allowed")
            if not name.is_file():
                continue
            rel=name.relative_to(work)
            if rel.name==".package-lock.json" or any(part.lower() in ("test","tests","__tests__","fixture","fixtures",
                    "bench","benchmarks","example","examples","coverage",".github",".vscode") for part in rel.parts):
                continue
            if rel.name.startswith(".") or name.suffix.lower() in (".map",".crt",".cer",".ts",".tgz"):
                continue
            if name.suffix.lower() in (".exe",".dll",".node",".so",".ps1",".bat",".cmd"):
                raise ValueError("Unexpected executable dependency")
            if rel.name=="package.json" and rel.parent.as_posix() in packages:
                row=packages[rel.parent.as_posix()]
                check(not row.get("dev") and row.get("integrity") and
                      row["version"]==json.loads(read(name))["version"],"Unpinned dependency")
            add(files,rel.as_posix(),read(name))


def bridge(files, folder):
    data=read(folder/"DysonControlBridge.dll")
    manifest=read(folder/"bridge-manifest.json")
    meta=json.loads(manifest)
    check(meta["pluginVersion"]=="0.1.7" and meta["dll"]["sha256"]==sha(data) and
          meta["dll"]["bytes"]==len(data) and len(meta["references"])==9 and
          set(meta)=={"schema","pluginVersion","dll","references","builtAtUtc"} and
          all(set(ref)=={"name","file","assemblyVersion","bytes","sha256"} and ":" not in ref["file"]
              and ref["file"].startswith(("DSPGAME_Data\\Managed\\","BepInEx\\")) for ref in meta["references"]),
          "Unexpected Bridge identity")
    add(files,"bridge/DysonControlBridge.dll",data)
    add(files,"bridge/bridge-manifest.json",manifest)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ("runtime","npm","panel","bridge","lan","out"):
        parser.add_argument("--"+arg,type=Path,required=True)
    parser.add_argument("--offline",action="store_true")
    args=parser.parse_args()
    check(os.name=="nt","Build on Windows x64")
    args.npm=args.npm.resolve(strict=True)
    check(args.npm.name=="npm-cli.js" and not args.out.exists(),"Choose an unused output directory and npm-cli.js")
    version=json.loads(read(ROOT/"package.json"))["version"]
    check(re.fullmatch(r"\d+\.\d+\.\d+(?:-rc\.\d+)?",version),"Unexpected version")
    host={}
    panel(host,version,args.panel)
    dependencies(host,args.runtime,args.npm,args.offline)
    bridge(host,args.bridge)
    from xml.etree import ElementTree as et
    client=et.fromstring(read(ROOT/"launcher/lan/Lan.csproj")).findtext("PropertyGroup/Version")
    check(re.fullmatch(r"\d+\.\d+\.\d+", client or "") and client == version,
          "Expected matching stable host and player versions")
    lan={}
    for name in (LAN, "LICENSE", "SHA256SUMS.txt"):
        add(lan,name,read(args.lan/name))
    check(lan["SHA256SUMS.txt"].decode().strip()==sha(lan[LAN])+"  "+LAN, "LAN build mismatch")
    check_lan_exe(lan[LAN], client)
    for name in ("lan-player.md", "doorstop-credits.md", "images/lan.webp"):
        data = read(args.lan / name)
        check(data == read(ROOT / "docs" / name), "Stale player guide or illustration")
        add(lan, name, data)
    notices=list((args.lan/"licenses").glob("*.txt"))
    check(len(notices)==3,"Missing runtime license")
    for p in notices:
        check(re.fullmatch(r"Microsoft\.(?:NETCore|WindowsDesktop)\.App\.Runtime\.win-x64-[0-9.]+-(?:LICENSE|THIRD-PARTY-NOTICES)\.txt",p.name), "Unexpected notice")
        add(lan,"licenses/"+p.name,read(p))
    args.out.mkdir()
    result=release(args.out,f"Zhuguang-Host-{version}-win-x64.zip",host)
    result+=release(args.out,f"Zhuguang-LAN-{client}-win-x64.zip",lan)
    (args.out/"SHA256SUMS.txt").write_bytes(result.encode("ascii"))
    print(result)


if __name__=="__main__":
    main()
