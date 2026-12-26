"""Stage the optional PSP phone core, fixed system assets and both Android SRTP ABIs."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import zipfile

from build_psp_constants import CORE_REVISION, SRTP_REVISION, LIBRARIES


def git(source, *command):
    return subprocess.check_output(["git", "-C", str(source), *command])


def check_checkout(source, revision):
    if git(source, "rev-parse", "HEAD").decode("ascii").strip() != revision:
        raise ValueError(f"{source.name} must be at {revision}")
    if git(source, "status", "--porcelain", "--untracked-files=no").strip():
        raise ValueError(f"{source.name} has changed tracked files")


def check_elf(path, abi):
    with path.open("rb") as library:
        header = library.read(20)
    machine, elf_class = {"arm64-v8a": (183, 2), "armeabi-v7a": (40, 1)}[abi]
    if (len(header) != 20 or header[:4] != b"\x7fELF" or header[4] != elf_class or header[5] != 1
            or int.from_bytes(header[16:18], "little") != 3 or int.from_bytes(header[18:20], "little") != machine):
        raise ValueError(f"Incorrect Android ELF architecture for {path.name}@{abi}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("ppsspp", "core", "libsrtp", "ndk", "cmake", "ninja", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    check_checkout(args.ppsspp, CORE_REVISION)
    check_checkout(args.libsrtp, SRTP_REVISION)
    root = Path(__file__).resolve().parents[1]
    output = args.output.resolve()
    if not output.is_relative_to(root.parent / "artifacts/tmp"):
        parser.error("--output must be under artifacts/tmp")
    output.mkdir(parents=True, exist_ok=True)
    manifest_path = output / "psp-runtime.json"
    manifest_path.unlink(missing_ok=True)
    core = output / LIBRARIES[0]
    core.parent.mkdir(parents=True, exist_ok=True)
    check_elf(args.core, "arm64-v8a")
    shutil.copyfile(args.core, core)
    names = []
    for abi in ("armeabi-v7a", "arm64-v8a"):
        build = output / ("srtp-" + abi)
        subprocess.run([
            str(args.cmake.resolve()), "-S", str(root / "app/src/main/cpp/psp"), "-B", str(build),
            "-G", "Ninja", f"-DCMAKE_MAKE_PROGRAM={args.ninja.resolve()}",
            f"-DCMAKE_TOOLCHAIN_FILE={args.ndk.resolve() / 'build/cmake/android.toolchain.cmake'}",
            f"-DSRTP_SOURCE={args.libsrtp.resolve()}", f"-DANDROID_ABI={abi}",
            "-DANDROID_PLATFORM=android-21", "-DCMAKE_BUILD_TYPE=Release",
        ], check=True)
        subprocess.run([str(args.cmake.resolve()), "--build", str(build), "--target", "arcade_psp_srtp"], check=True)
        relative = abi + "/libarcade_psp_srtp.so"
        names.append(relative)
        target = output / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        check_elf(build / target.name, abi)
        shutil.copyfile(build / target.name, target)
    # Git for Windows writes ZIP entries without Unix file type bits.
    assets = git(args.ppsspp, "archive", "--format=tar", CORE_REVISION, "assets")
    with tarfile.open(fileobj=io.BytesIO(assets), mode="r:") as upstream, zipfile.ZipFile(
            output / "psp-system.zip", "w", compression=zipfile.ZIP_DEFLATED) as system:
        for entry in upstream:
            if entry.isdir() or not entry.name.startswith("assets/"):
                continue
            if not entry.isfile():
                raise ValueError(f"Unsupported PSP system asset: {entry.name}")
            with upstream.extractfile(entry) as asset:
                system.writestr("PPSSPP/" + entry.name[len("assets/"):], asset.read())
        if "PPSSPP/flash0/font/ltn0.pgf" not in system.namelist():
            raise ValueError("Missing PPSSPP system font")
    with zipfile.ZipFile(output / "psp-licenses.zip", "w", compression=zipfile.ZIP_DEFLATED) as licenses:
        licenses.writestr("PPSSPP-LICENSE.TXT", git(args.ppsspp, "show", CORE_REVISION + ":LICENSE.TXT"))
        licenses.writestr("libSRTP-LICENSE", git(args.libsrtp, "show", SRTP_REVISION + ":LICENSE"))
        licenses.write(root / "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md")
    files = {}
    for relative in (LIBRARIES[0], *names, "psp-system.zip", "psp-licenses.zip"):
        with (output / relative).open("rb") as file:
            files[relative] = hashlib.file_digest(file, "sha256").hexdigest()
    manifest_path.write_text(json.dumps({"ppsspp": CORE_REVISION, "srtp": SRTP_REVISION, "files": files},
                                       indent=2) + "\n", encoding="utf-8")
    print(manifest_path)


if __name__ == "__main__":
    main()
