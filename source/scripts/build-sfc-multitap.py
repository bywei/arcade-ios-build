"""Rebuild the Snes9x 2005 Plus Multitap library for both Android ABIs."""

import argparse
import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ndk', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    source = Path(__file__).resolve().parents[1]
    archive = source / 'third_party/snes9x2005-a79dfe9.tar.gz'
    patch = source / 'third_party/snes9x2005-multitap.patch'
    if hashlib.sha256(archive.read_bytes()).hexdigest() != 'ed988a94a83ac67c2f8afa89dd7d444e61dc2f47ab9e4c75d8c90a46ce779975':
        raise ValueError('Snes9x source archive checksum mismatch')
    ndk_build = args.ndk.resolve() / ('ndk-build.cmd' if os.name == 'nt' else 'ndk-build')
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='sfc-build-', dir=output) as work:
        with tarfile.open(archive) as packaged:
            packaged.extractall(work, filter='data')
        checkout = Path(work) / 'snes9x2005-a79dfe9047e7fec58808aefe48ad2bf499c7af11'
        env = dict(os.environ, GIT_CEILING_DIRECTORIES=work)
        subprocess.run(['git', 'apply', '--no-index', str(patch)], cwd=checkout, env=env, check=True)
        subprocess.run([str(ndk_build), '-j4', 'APP_ABI=armeabi-v7a arm64-v8a', 'APP_PLATFORM=android-21',
                        'USE_BLARGG_APU=1', 'GIT_VERSION='], cwd=checkout, check=True)
        for abi in ('armeabi-v7a', 'arm64-v8a'):
            dest = output / abi / 'libsnes9x2005multitap.so'
            dest.parent.mkdir(exist_ok=True)
            shutil.copyfile(checkout / 'libs' / abi / dest.name, dest)
            print(abi, hashlib.sha256(dest.read_bytes()).hexdigest())


if __name__ == '__main__':
    main()
