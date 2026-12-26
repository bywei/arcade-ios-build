"""Install pinned ARM64 prebuilts, or verify both ABI sets before building."""
import argparse
import hashlib
import json
import struct
import urllib.request
import zipfile
from pathlib import Path


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def check(data, abi, expected, label):
    elf_class, machine = (1, 40) if abi == 'armeabi-v7a' else (2, 183)
    if (data[:6] != b'\x7fELF' + bytes([elf_class, 1])
            or struct.unpack_from('<H', data, 18)[0] != machine
            or sha256(data) != expected):
        raise ValueError('Native library identity/ABI mismatch: ' + label)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, help='Archive cache; required when installing')
    parser.add_argument('--verify', action='store_true', help='Verify installed libraries without downloading')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    origin = json.loads((root / 'ARM64_CORE_ORIGIN.json').read_text(encoding='utf-8'))
    jni = root / 'app/src/main/jniLibs'
    if not args.verify:
        if args.cache is None:
            parser.error('--cache is required when installing')
        args.cache.mkdir(parents=True, exist_ok=True)
        prepared = []
        for item in origin['libraries']:
            archive = args.cache / item['archive']
            if not archive.is_file():
                with urllib.request.urlopen(item['url'], timeout=60) as response:
                    data = response.read()
                if sha256(data) != item['archiveSha256']:
                    raise ValueError('Upstream archive changed; supply the pinned cache: ' + item['archive'])
                archive.write_bytes(data)
            if sha256(archive.read_bytes()) != item['archiveSha256']:
                raise ValueError('Archive checksum mismatch: ' + str(archive))
            with zipfile.ZipFile(archive) as zipped:
                data = zipped.read(item['member'])
            check(data, 'arm64-v8a', item['sha256'], item['library'])
            prepared.append((item['library'], data))
        target = jni / 'arm64-v8a'
        target.mkdir(parents=True, exist_ok=True)
        for name, data in prepared:
            (target / name).write_bytes(data)
    expected_names = {item['library'] for item in origin['libraries']}
    extra_path = root / 'MULTICORE_ORIGIN.json'
    extra = json.loads(extra_path.read_text(encoding='utf-8')) if extra_path.exists() else None
    if extra:
        expected_names.add('libfbneo.so')
        if json.loads((root/'app/src/main/assets/arcade-core-profiles.json').read_text(encoding='utf-8')) != extra:
            raise ValueError('Multicore asset/origin mismatch')
    cartridge = json.loads((root / 'CARTRIDGE_CORE_ORIGIN.json').read_text(encoding='utf-8'))
    expected_names.update(item['library'] for item in cartridge['libraries'])
    multitap = json.loads((root / 'SFC_CORE_ORIGIN.json').read_text(encoding='utf-8'))['multitap']
    expected_names.add(multitap['library'])
    ps1 = json.loads((root / 'PS1_CORE_ORIGIN.json').read_text(encoding='utf-8'))
    expected_names.add(ps1['library'])
    for abi in ['armeabi-v7a', 'arm64-v8a']:
        if {path.name for path in (jni / abi).glob('*.so')} != expected_names:
            raise ValueError('Incomplete/unexpected native library set: ' + abi)
        for item in origin['libraries']:
            expected = item['arm32Sha256'] if abi == 'armeabi-v7a' else item['sha256']
            check((jni / abi / item['library']).read_bytes(), abi, expected, abi + '/' + item['library'])
        for item in cartridge['libraries']:
            if item['abi'] == abi:
                check((jni / abi / item['library']).read_bytes(), abi, item['sha256'], abi+'/'+item['library'])
        if extra:
            check((jni / abi / 'libfbneo.so').read_bytes(), abi, extra['cores']['fbneo']['abis'][abi]['sha256'], abi+'/libfbneo.so')
        check((jni / abi / multitap['library']).read_bytes(), abi, multitap['abis'][abi], abi+'/'+multitap['library'])
        check((jni / abi / ps1['library']).read_bytes(), abi, ps1['abis'][abi], abi+'/'+ps1['library'])
    print('Verified base and optional multicore native libraries for each ABI: armeabi-v7a, arm64-v8a')


if __name__ == '__main__':
    main()
