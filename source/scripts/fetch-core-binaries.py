"""Resumable fetcher for pinned cartridge cores.

Retries by resuming the partial file, so a flaky/host-limited link still makes progress.
After a successful download it prints the CARTRIDGE_CORE_ORIGIN.json entries, or writes them
with --pin. Nothing is installed into jniLibs unless --install is given.
"""
import argparse
import hashlib
import io
import json
import struct
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

BASE = 'https://buildbot.libretro.com/nightly/android/latest'
# core -> the platform ids it serves in CARTRIDGE_CORE_ORIGIN.json
CORES = {
    'mednafen_ngp': ('ngp',),
    'handy': ('lynx',),
    'genesis_plus_gx': ('sms', 'gg'),
    'stella2023': ('a2600',),
    'prosystem': ('a7800',),
    'mednafen_vb': ('vb',),
}
LIBRARY = {
    'mednafen_ngp': 'libmednafen_ngp.so',
    'handy': 'libhandy.so',
    'genesis_plus_gx': 'libgenesis_plus_gx.so',
    'stella2023': 'libstella2023.so',
    'prosystem': 'libprosystem.so',
    'mednafen_vb': 'libmednafen_vb.so',
}
ELF = {'arm64-v8a': (2, 183), 'armeabi-v7a': (1, 40)}


def fetch(url, target, attempts, timeout, base_wait):
    target.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(1, attempts + 1):
        have = target.stat().st_size if target.exists() else 0
        headers = {'User-Agent': 'childhood-arcade-core-fetch'}
        if have:
            headers['Range'] = 'bytes=%d-' % have
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                status = response.getcode()
                mode = 'ab' if have and status == 206 else 'wb'
                if mode == 'wb':
                    have = 0
                total = response.headers.get('Content-Length')
                total = int(total) + have if total else 0
                started, mark = time.time(), have
                with open(target, mode) as handle:
                    while True:
                        chunk = response.read(262144)
                        if not chunk:
                            break
                        handle.write(chunk)
                        have += len(chunk)
                        if total and have - mark >= 8 * 1024 * 1024:
                            mark = have
                            rate = (have - started) / max(0.001, time.time() - started)
                            print('  %d/%d KiB (%.0f KiB/s)' % (have // 1024, total // 1024, rate / 1024), flush=True)
            if total and have < total:
                raise IOError('short read %d/%d' % (have, total))
            return have
        except (urllib.error.URLError, IOError, OSError) as error:
            wait = min(base_wait * attempt, 120)
            print('  attempt %d/%d failed at %d bytes: %s (retry in %ds)' % (attempt, attempts, have, error, wait), flush=True)
            if attempt == attempts:
                raise
            time.sleep(wait)
    raise IOError('unreachable')


def open_archive(path):
    data = path.read_bytes()
    if not zipfile.is_zipfile(io.BytesIO(data)):
        raise ValueError('下载内容不是完整 zip，可能是限速截断或被网关改写：%s' % path)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = [n for n in archive.namelist() if n.endswith('.so')]
        if len(names) != 1:
            raise ValueError('zip 里应恰好有一个 .so：%s' % names)
        return names[0], archive.read(names[0]), data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--core', action='append', choices=sorted(CORES), help='可重复，默认全部')
    parser.add_argument('--abi', action='append', choices=sorted(ELF), help='可重复，默认两个 ABI')
    parser.add_argument('--base', default=BASE)
    parser.add_argument('--cache', type=Path)
    parser.add_argument('--attempts', type=int, default=10)
    parser.add_argument('--timeout', type=int, default=120, help='单次请求的 socket 超时秒数')
    parser.add_argument('--wait', type=int, default=5, help='首次重试等待秒数，逐次递增')
    parser.add_argument('--install', action='store_true', help='校验通过后复制进 jniLibs')
    parser.add_argument('--pin', action='store_true', help='写回 CARTRIDGE_CORE_ORIGIN.json')
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[1]
    # 缓存放在仓库外的同级构建目录（docs/项目目录管理规范.md 第 2 节），避免构建物进入工作树。
    cache = (args.cache or (root.parents[1] / 'childhood-arcade-build-work' / 'cores'))
    cores = args.core or sorted(CORES)
    abis = args.abi or ['arm64-v8a', 'armeabi-v7a']
    entries, failed = [], []
    for core in cores:
        for abi in abis:
            url = '%s/%s/%s_libretro_android.so.zip' % (args.base, abi, core)
            partial = cache / ('%s-%s.zip.part' % (abi, core))
            print('[下载] %s %s' % (core, abi), flush=True)
            try:
                if not (partial.exists() and zipfile.is_zipfile(partial)):
                    fetch(url, partial, args.attempts, args.timeout, args.wait)
                member, binary, raw = open_archive(partial)
                elf_class, machine = ELF[abi]
                if binary[:6] != b'\x7fELF' + bytes([elf_class, 1]) or struct.unpack_from('<H', binary, 18)[0] != machine:
                    raise ValueError('%s 的 ELF 头与 ABI %s 不符' % (member, abi))
                library = LIBRARY[core]
                if args.install:
                    target = root / 'app/src/main/jniLibs' / abi / library
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(binary)
                for platform in CORES[core]:
                    entries.append({'platform': platform, 'library': library, 'core': core, 'abi': abi,
                                    'url': url, 'member': member,
                                    'archiveSha256': hashlib.sha256(raw).hexdigest(),
                                    'sha256': hashlib.sha256(binary).hexdigest(),
                                    'bytes': len(binary)})
                print('  OK %s %d bytes sha256=%s' % (member, len(binary), hashlib.sha256(binary).hexdigest()[:12]), flush=True)
            except Exception as error:
                failed.append('%s/%s: %s' % (core, abi, error))
                print('  FAILED %s' % error, flush=True)

    if entries and args.pin:
        origin_path = root / 'CARTRIDGE_CORE_ORIGIN.json'
        origin = json.loads(origin_path.read_text(encoding='utf-8'))
        libraries = origin.setdefault('libraries', [])
        for entry in entries:
            for index, existing in enumerate(libraries):
                if existing.get('library') == entry['library'] and existing.get('abi') == entry['abi']:
                    libraries[index] = entry
                    break
            else:
                libraries.append(entry)
        origin_path.write_text(json.dumps(origin, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('[写入] CARTRIDGE_CORE_ORIGIN.json 已更新 %d 条' % len(entries))

    if entries:
        print(json.dumps(entries, ensure_ascii=False, indent=2))
    if failed:
        print('失败项：\n  ' + '\n  '.join(failed), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())