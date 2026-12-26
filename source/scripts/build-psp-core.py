"""Build the pinned Android ARM64 PPSSPP core and its EGL smoke-test executable."""

import argparse
import hashlib
import os
import platform
import shutil
import subprocess
import tarfile
from pathlib import Path, PurePosixPath


REVISION = 'e49c0bd8836a8a8f678565357773386f1174d3f5'
OPENXR_REVISION = 'be392bf6949adeeabad5082aa79d12aacbda781f'
OPENXR_ARCHIVE_SHA256 = 'f91007ec5cd5380184678cb282353a6b97b6ba2278ef4911e217472186a31762'
MINIUPNP_REVISION = '27d13ca9beeb5541f5fbf11959dced03dac39972'
MINIUPNP_ARCHIVE_SHA256 = 'a07a32b2db1f6c5f2823847d47ba6e326b08fbcfe78690801fda9c3aeddf25a3'
SUBMODULES = (
    'ext/SPIRV-Cross', 'ext/cpu_features', 'ext/glslang', 'ext/libadrenotools',
    'ext/libchdr', 'ext/lua', 'ext/naett', 'ext/rapidjson', 'ext/rcheevos', 'ext/zstd',
    'ffmpeg', 'libretro/libretro-common',
)


def git(source, *arguments):
    return subprocess.check_output(['git', '-C', str(source), *arguments], encoding='utf-8').rstrip()


def verify_source(source, required_submodules):
    if git(source, 'rev-parse', 'HEAD') != REVISION:
        raise ValueError(f'Expected PPSSPP revision {REVISION}')
    if git(source, 'status', '--porcelain', '--untracked-files=no', '--ignore-submodules=all'):
        raise ValueError('PPSSPP contains tracked changes')
    status = git(source, 'submodule', 'status', '--recursive', '--', *required_submodules)
    for line in status.splitlines():
        # RapidJSON is used through its headers. Its own test dependency is optional.
        if line.startswith('-') and line.endswith(' ext/rapidjson/thirdparty/gtest'):
            continue
        if line.startswith(('-', '+', 'U')):
            raise ValueError(f'Submodule must match the pinned checkout: {line}')
    if git(source, 'status', '--porcelain', '--untracked-files=no', '--ignore-submodules=untracked', '--', *required_submodules):
        raise ValueError('Required submodules contain tracked changes')


def staged_headers(source_include, archive, sha256, archive_path, target):
    if source_include.exists():
        raise ValueError(f'Use either the pinned submodule or the verified archive. Include path already present: {source_include}')
    if hashlib.sha256(archive.read_bytes()).hexdigest() != sha256:
        raise ValueError(f'Header archive checksum mismatch: {archive.name}')
    target.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive) as packaged:
        for member in packaged.getmembers():
            parts = PurePosixPath(member.name).parts
            if member.isfile() and parts[1:-1] == archive_path and parts[-1].endswith('.h'):
                with packaged.extractfile(member) as header:
                    (target / parts[-1]).write_bytes(header.read())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ppsspp', type=Path, required=True)
    parser.add_argument('--ndk', type=Path, required=True)
    parser.add_argument('--cmake', type=Path, required=True)
    parser.add_argument('--ninja', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--openxr-archive', type=Path, help='Pinned OpenXR SDK tar.gz when its Git submodule cannot be fetched')
    parser.add_argument('--miniupnp-archive', type=Path, help='Pinned miniupnp tar.gz when its Git submodule cannot be fetched')
    parser.add_argument('--jobs', type=int, default=4)
    args = parser.parse_args()

    project = Path(__file__).resolve().parents[2]
    output = args.output.resolve()
    if not output.is_relative_to(project / 'artifacts/tmp'):
        parser.error('--output must be under the project artifacts/tmp directory')
    if args.jobs < 1:
        parser.error('--jobs must be positive')
    source = args.ppsspp.resolve()
    ndk = args.ndk.resolve()
    cmake = str(args.cmake.resolve())
    host = {'Windows': 'windows-x86_64', 'Linux': 'linux-x86_64', 'Darwin': 'darwin-x86_64'}[platform.system()]
    toolchain = ndk / 'toolchains/llvm/prebuilt' / host / 'bin'
    exe = '.exe' if os.name == 'nt' else ''
    required_submodules = list(SUBMODULES)
    include_paths = []
    if args.openxr_archive:
        include = output / f'openxr-{OPENXR_REVISION}' / 'include'
        staged_headers(source / 'ext/OpenXR-SDK/include', args.openxr_archive, OPENXR_ARCHIVE_SHA256,
                       ('include', 'openxr'), include / 'openxr')
        include_paths.append(include.as_posix())
    else:
        required_submodules.append('ext/OpenXR-SDK')
    if args.miniupnp_archive:
        include = output / f'miniupnp-{MINIUPNP_REVISION}'
        miniupnp_include = 'ext/miniupnp/miniupnpc/include'
        staged_headers(source / miniupnp_include, args.miniupnp_archive, MINIUPNP_ARCHIVE_SHA256,
                       ('miniupnpc', 'include'), include / miniupnp_include)
        include_paths.append(include.as_posix())
    else:
        required_submodules.append('ext/miniupnp')
    verify_source(source, required_submodules)

    build = output / 'build'
    subprocess.run([
        cmake, '-S', str(source), '-B', str(build), '-G', 'Ninja',
        f'-DCMAKE_MAKE_PROGRAM={args.ninja.resolve()}',
        f'-DCMAKE_TOOLCHAIN_FILE={ndk / "build/cmake/android.toolchain.cmake"}',
        '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_CXX_STANDARD=17',
        '-DCMAKE_C_FLAGS_RELEASE=-O3 -DNDEBUG -g0', '-DCMAKE_CXX_FLAGS_RELEASE=-O3 -DNDEBUG -g0',
        '-DANDROID_ABI=arm64-v8a', '-DANDROID_PLATFORM=android-21', '-DANDROID_STL=c++_static',
        '-DLIBRETRO=ON', '-DHEADLESS=OFF', '-DUNITTEST=OFF', '-DOPENXR=OFF',
        '-DUSE_FFMPEG=ON', '-DUSE_SYSTEM_LIBPNG=OFF', '-DUSE_ARMIPS=OFF',
        '-DUSE_DISCORD=OFF', '-DUSE_MINIUPNPC=OFF',
        f'-DCMAKE_CXX_STANDARD_INCLUDE_DIRECTORIES={";".join(include_paths)}',
    ], check=True)
    subprocess.run([cmake, '--build', str(build), '--target', 'ppsspp_libretro', '--parallel', str(args.jobs)], check=True)

    smoke = output / 'psp-core-smoke'
    subprocess.run([
        str(toolchain / f'clang++{exe}'), '--target=aarch64-linux-android21', '-std=c++17',
        '-Wall', '-Wextra', '-Werror', '-O2', '-static-libstdc++', '-I', str(source / 'libretro'),
        str(project / 'source/tests/PspCoreSmoke.cpp'), '-o', str(smoke), '-lEGL', '-lGLESv2', '-ldl',
    ], check=True)

    library = output / 'libppsspp_libretro_android.so'
    shutil.copyfile(build / 'ppsspp_libretro_android.so', library)
    readelf = str(toolchain / f'llvm-readelf{exe}')
    for artifact in (library, smoke):
        header = subprocess.check_output([readelf, '-h', str(artifact)], encoding='utf-8')
        if 'AArch64' not in header:
            raise ValueError(f'{artifact.name} is not an Android ARM64 build')
    symbols = subprocess.check_output([
        str(toolchain / f'llvm-nm{exe}'), '-D', '--defined-only', '--just-symbol-name', str(library),
    ], encoding='utf-8').splitlines()
    exports = (source / 'libretro/libretro.def').read_text(encoding='utf-8').splitlines()
    missing = {line.strip() for line in exports if line.strip().startswith('retro_')} - set(symbols)
    if missing:
        raise ValueError(f'Missing libretro exports: {", ".join(sorted(missing))}')
    subprocess.run([readelf, '-d', str(library)], check=True)
    print(f'PPSSPP {REVISION}, {len(missing)} missing libretro exports')
    for artifact in (library, smoke):
        with artifact.open('rb') as handle:
            digest = hashlib.file_digest(handle, 'sha256').hexdigest()
        print(f'{artifact}: {artifact.stat().st_size} bytes, SHA-256 {digest}')


if __name__ == '__main__':
    main()
