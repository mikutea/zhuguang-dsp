"""Build and check the Windows LAN player. No server config, signing keys or mod repository required."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BINARY = "Zhuguang-LAN.exe"


def notices(artifacts: Path, release: Path):
    # Match the exact runtime packs chosen by the SDK, not the newest cached version.
    assets = json.loads((artifacts / "obj/Lan/project.assets.json").read_text(encoding="utf-8-sig"))
    deps = [d for f in assets["project"]["frameworks"].values() for d in f.get("downloadDependencies", [])]
    target = release / "licenses"
    target.mkdir()
    for package, names in [
        ("Microsoft.NETCore.App.Runtime.win-x64", ["LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT"]),
        ("Microsoft.WindowsDesktop.App.Runtime.win-x64", ["LICENSE"]),
    ]:
        dep = next(d for d in deps if d["name"] == package)
        match = re.match(r"^\[([0-9.]+),", dep["version"])
        if not match:
            raise ValueError("Unrecognized .NET pack version")
        for name in names:
            files = [Path(root) / package.lower() / match[1] / name for root in assets["packageFolders"]]
            source = next((p for p in files if p.is_file()), None)
            if not source or source.is_symlink() or not 0 < source.stat().st_size < 4 * 1024 ** 2:
                raise ValueError("Missing .NET runtime notices")
            shutil.copyfile(source, target / f"{package}-{match[1]}-{Path(name).stem}.txt")


def local(value: Path) -> Path:
    path = Path(os.path.abspath(value))
    if (not re.fullmatch(r"[A-Za-z]:", path.drive)
            or ctypes.windll.kernel32.GetDriveTypeW(str(path.anchor)) not in (2, 3)):
        raise ValueError("Use an ordinary local disk")
    for part in [*reversed(path.parents), path]:
        try:
            flags = part.lstat().st_file_attributes
        except FileNotFoundError:
            continue
        if flags & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Paths through links or junctions are not supported")
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bepinex", required=True, type=Path, help="Reviewed BepInEx 5.4.17 x64 ZIP")
    parser.add_argument("--out", required=True, type=Path, help="New local directory outside this repository")
    parser.add_argument("--offline", action="store_true", help="Use only the local .NET SDK and cached NuGet packages")
    parser.add_argument("--world", type=Path, help="Optional host-generated .zglan for an isolated integration check")
    parser.add_argument("--sha256", help="Independently verified SHA-256 of --world")
    parser.add_argument("--runtime-patch", help="Publish with a specific reviewed .NET 10 runtime, e.g. 10.0.15")
    args = parser.parse_args()
    if args.runtime_patch and not re.fullmatch(r"10\.0\.\d{1,4}", args.runtime_patch):
        parser.error("Expected a .NET 10.0 patch version")
    if sys.platform != "win32":
        parser.error("Run on Windows x64 with .NET 10 SDK and Python 3.10+")
    if bool(args.world) != bool(args.sha256) or (args.sha256 and not re.fullmatch(r"[a-fA-F0-9]{64}", args.sha256)):
        parser.error("Supply both --world and its complete --sha256")
    out = local(args.out)
    if out.exists() or not out.parent.is_dir() or out == ROOT or ROOT in out.parents:
        parser.error("Use a new directory outside the repository with an existing local parent")
    package = local(args.bepinex)
    sample = [local(args.world), args.sha256] if args.world else []
    env = os.environ.copy()
    env.update({
        "DOTNET_GENERATE_ASPNET_CERTIFICATE": "false",
        "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
        "DOTNET_NOLOGO": "1",
        "DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE": "true",
        "DOTNET_ADD_GLOBAL_TOOLS_TO_PATH": "false",
    })
    cache = Path(env.get("NUGET_PACKAGES", Path.home() / ".nuget" / "packages"))
    if args.offline:
        env["NUGET_PACKAGES"] = str(local(cache))

    # Publish into a fresh sibling. Move only reviewed files into place after all checks pass.
    with tempfile.TemporaryDirectory(prefix=".lan-build-", dir=out.parent) as temporary:
        work = Path(temporary)
        for name in ("TMP", "TEMP", "DOTNET_CLI_HOME"):
            env[name] = str(work)
        env.setdefault("NUGET_PACKAGES", str(cache))

        def run(*command):
            subprocess.run(command, cwd=ROOT, check=True, env=env)

        run(sys.executable, "-B", ROOT / "scripts/prepare-launcher.py", package, "--dist", work)
        artifacts = work / "artifacts"
        options = ["--artifacts-path", artifacts, "-c", "Release", "--nologo",
                   "--disable-build-servers", "-p:UseSharedCompilation=false",
                   "-p:LauncherDist=" + str(work), "-p:NuGetAudit=false"]
        if args.offline:
            source = work / "empty"
            source.mkdir()
            options.append("-p:RestoreSources=" + str(source))
        run("dotnet", "build", "launcher/lan/checks/LanChecks.csproj", *options)
        run("dotnet", artifacts / "bin/LanChecks/release/LanChecks.dll", work / "sandbox", *sample)
        release = work / "player"
        if args.runtime_patch:
            options.append("-p:RuntimeFrameworkVersion=" + args.runtime_patch)
        run("dotnet", "publish", "launcher/lan/Lan.csproj", *options, "-o", release)
        if [p.name for p in release.iterdir()] != [BINARY]:
            raise ValueError("Unexpected publish contents")
        for name in ("docs/lan-player.md", "docs/doorstop-credits.md", "LICENSE"):
            shutil.copyfile(ROOT / name, release / Path(name).name)
        (release / "images").mkdir()
        shutil.copyfile(ROOT / "docs/images/lan.webp", release / "images/lan.webp")
        notices(artifacts, release)
        digest = hashlib.sha256((release / BINARY).read_bytes()).hexdigest()
        (release / "SHA256SUMS.txt").write_text(f"{digest}  {BINARY}\n", encoding="ascii")
        # Exercise the actual published Windows image with an ephemeral signing key and local HTTP fixtures.
        run("dotnet", artifacts / "bin/LanChecks/release/LanChecks.dll", "--updates", work / "updates", release)
        release.rename(out)  # No replacement on Windows.
        print(f"{BINARY}  SHA-256  {digest}")


if __name__ == "__main__":
    main()
