"""Verify or restore the pinned WSC/PCE Android libraries; never build an APK."""
import argparse
import hashlib
import io
import json
import struct
import urllib.request
import zipfile
from pathlib import Path


def verify(data, item):
    elf_class, machine = (1, 40) if item['abi'] == 'armeabi-v7a' else (2, 183)
    if (data[:6] != b'\x7fELF' + bytes([elf_class, 1])
            or struct.unpack_from('<H', data, 18)[0] != machine
            or hashlib.sha256(data).hexdigest() != item['sha256']):
        raise ValueError('Cartridge core identity/ABI mismatch: ' + item['abi'] + '/' + item['library'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--cache', type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    origin = json.loads((root / 'CARTRIDGE_CORE_ORIGIN.json').read_text(encoding='utf-8'))
    for item in origin['libraries']:
        target = root / 'app/src/main/jniLibs' / item['abi'] / item['library']
        if not args.verify:
            if not args.cache:
                parser.error('--cache is required when restoring libraries')
            args.cache.mkdir(parents=True, exist_ok=True)
            archive = args.cache / (item['abi'] + '-' + item['library'] + '.zip')
            if archive.exists():
                data = archive.read_bytes()
            else:
                with urllib.request.urlopen(item['url'], timeout=60) as response:
                    data = response.read()
            if hashlib.sha256(data).hexdigest() != item['archiveSha256']:
                raise ValueError('Upstream nightly changed; use the pinned cache: ' + str(archive))
            archive.write_bytes(data)
            with zipfile.ZipFile(io.BytesIO(data)) as zipped:
                library = zipped.read(item['member'])
            verify(library, item)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(library)
        verify(target.read_bytes(), item)
    for item in origin.get('gbcReuse', []):
        data = (root / 'app/src/main/jniLibs' / item['abi'] / 'libmgba.so').read_bytes()
        if hashlib.sha256(data).hexdigest() != item['sha256'] or b'gba|gb|gbc|sgb\0' not in data:
            raise ValueError('Pinned mGBA GB/GBC support mismatch: ' + item['abi'])
    print('Verified GBC mGBA reuse and both WSC/PCE ABI sets')


if __name__ == '__main__':
    main()
