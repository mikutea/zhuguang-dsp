"""Prepare the unmodified x64 UnityDoorstop 3.4 component of the approved BepInEx 5.4.17 release."""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

sources = {
    # Upstream x64 release, then its Dyson Sphere Program community package.
    "7a510688d1d1bf0deab2fcc85c42068cd22d054a3173794d3e655e62623565df": "winhttp.dll",
    "ea24d1c33fa63be98768d65057a79002a77a5fb20dab3c7e072cbd3044a1b9fe": "BepInExPack/winhttp.dll",
}
expected = "cf9dd372ca0ddbe01153502c49f8f756197bb260001792fe766f6c0242dc7fc0"


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--dist", type=Path, default=Path(__file__).resolve().parents[1] / "dist",
                        help="Private build work directory, never the game or server directory")
    args = parser.parse_args()
    if (args.package.is_symlink() or not args.package.is_file() or
            args.package.stat().st_nlink != 1 or args.package.stat().st_size > 1_000_000):
        raise ValueError("Select the reviewed BepInEx 5.4.17 x64 package")
    data = args.package.read_bytes()
    member = sources.get(sha256(data).hexdigest())
    if not member:
        raise ValueError("Unsupported archive hash")
    with ZipFile(BytesIO(data)) as archive:
        image = archive.read(member)
        if len(image) != 25088 or sha256(image).hexdigest() != expected:
            raise ValueError("Unexpected Windows component")
    target = args.dist.absolute() / "launcher-deps" / "UnityDoorstop-3.4.0.0.bin"
    if target.resolve() != target or target.is_symlink():
        raise ValueError("Refusing link")
    target.parent.mkdir(exist_ok=True, parents=True)
    if target.exists():
        if not target.is_file() or target.stat().st_nlink != 1 or target.read_bytes() != image:
            raise ValueError("Build output already exists with different contents")
    else:
        with target.open("xb") as output:
            output.write(image)
    print("Verified UnityDoorstop 3.4.0.0 x64 build input", expected)


if __name__ == "__main__":
    main()
