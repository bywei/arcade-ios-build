"""Build a release resource index, optionally grouping games and separating BIOS ZIPs.

No network requests or source-file modifications. Python standard library only.
"""
import argparse
import copy
import hashlib
import json
import re
import shutil
import sys
import tempfile
import zipfile
import zlib
from collections import defaultdict
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'source/app/src/main/assets'
HASH = re.compile(r'[a-f0-9]{64}')
ROM_SYSTEMS = {'.nes': 'nes', '.gba': 'gba', '.md': 'md', '.sfc': 'sfc', '.gbc': 'gbc', '.gb': 'gbc', '.wsc': 'wsc', '.ws': 'wsc', '.pce': 'pce'}
DEFAULT_CORES = {'nes': 'fceumm', 'gba': 'mgba', 'md': 'picodrive',
                 'sfc': 'snes9x2005plus', 'gbc': 'mgba', 'wsc': 'mednafen_wswan', 'pce': 'mednafen_pce_fast'}


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + '.part')
    part.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    part.replace(path)


def copy_atomic(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.resolve() == target.resolve():
        return
    part = target.with_name(target.name + '.part')
    shutil.copy2(source, part)
    part.replace(target)


def digest(stream):
    md = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        md.update(block)
    return md.hexdigest()


def file_hash(path):
    with path.open('rb') as stream:
        return digest(stream)


def safe(path):
    return (isinstance(path, str) and len(path) < 220
            and re.fullmatch(r'[A-Za-z0-9._/-]+', path)
            and not path.startswith('/')
            and all(p not in ('', '.', '..') for p in path.split('/')))


def identifier(value):
    cleaned = re.sub(r'[^a-z0-9-]+', '-', value.lower()).strip('-')
    return cleaned[:70] or 'resource'


def min_version(*versions):
    values = [v for v in versions if v]
    return max(values, key=lambda v: tuple(map(int, re.findall(r'\d+', v)))) if values else ''


class FileSource:
    def __init__(self, path, entry=None):
        self.path, self.entry = path, entry

    @contextmanager
    def open(self):
        if self.entry is None:
            with self.path.open('rb') as stream:
                yield stream
        else:
            with zipfile.ZipFile(self.path) as archive, archive.open(self.entry) as stream:
                yield stream


def metadata(source):
    with source.open() as stream:
        return digest(stream)


def load_catalog(path):
    if not path:
        return {}
    text = path.read_text(encoding='utf-8-sig')
    data = json.loads(text[text.index('['):text.rindex(']') + 1])
    return {g['hash']: g for g in data}


class Builder:
    def __init__(self, args):
        self.args = args
        self.profiles = read_json(ASSETS / 'arcade-core-profiles.json')
        self.by_hash = {g['hash']: g for g in self.profiles.get('games', [])}
        self.catalog = load_catalog(args.catalog)
        self.drivers = read_json(ASSETS / 'arcade-drivers.json')
        self.rom_profiles = read_json(ASSETS / 'arcade-rom-profiles.json')
        self.names = read_json(ASSETS / 'arcade-cn.json')
        self.games, self.packs, self.notes = {}, [], []
        self.loose = defaultdict(list)
        self.bios = {}
        self.signatures, self.hashes, self.support_bios = {}, {}, {}
        self.parent_sources = {}
        self.compressed_sizes = {}
        self.previous_index = None
        self.previous_index_bytes = None
        self.existing_hashes = set()
        self.existing_names = set()
        self.duplicate_games = 0
        self.legacy_temp = None

    def load_previous_index(self):
        if not getattr(self.args, 'append', False):
            return
        website_root = getattr(self.args, 'website_root', None)
        if not website_root or not self.args.split:
            raise ValueError('--append 需要 --website-root，并且必须使用拆包模式')
        path = website_root / 'games/childhood-arcade-games.json'
        if not path.is_file():
            raise ValueError('追加需要已有网站索引：' + str(path))
        self.previous_index_bytes = path.read_bytes()
        index = json.loads(self.previous_index_bytes.decode('utf-8-sig'))
        if index.get('schema') != 1 or index.get('kind') != 'game-resource-index' or not isinstance(index.get('resources'), list):
            raise ValueError('已有资源索引格式无效，未覆盖')
        ids = set()
        for entry in index['resources']:
            name, resource_id = entry.get('name', ''), entry.get('id', '')
            if (not resource_id or resource_id in ids or not safe(name) or '/' in name
                    or name in self.existing_names or not HASH.fullmatch(entry.get('sha256', ''))):
                raise ValueError('已有资源索引标识、文件名或哈希无效，未覆盖')
            ids.add(resource_id)
            self.existing_names.add(name)
            for value in entry.get('gameHashes', []):
                if not HASH.fullmatch(value):
                    raise ValueError('已有索引的游戏哈希无效，未覆盖')
                self.existing_hashes.add(value)
            if entry.get('type') == 'bios':
                for bios in entry.get('provides', []):
                    if not safe(bios.get('name', '')) or not HASH.fullmatch(bios.get('sha256', '')):
                        raise ValueError('已有索引的 BIOS 标识无效，未覆盖')
                    self.bios.setdefault((bios['name'], bios['sha256']), entry)
        self.previous_index = index
        print(f'追加模式：保留 {len(ids)} 个资源包，跳过已收录的 {len(self.existing_hashes)} 个游戏版本。', flush=True)

    def sha(self, path):
        if path not in self.hashes:
            self.hashes[path] = file_hash(path)
        return self.hashes[path]

    def zip_signatures(self, path):
        if path not in self.signatures:
            with zipfile.ZipFile(path) as archive:
                self.signatures[path] = tuple(sorted(
                    f'{e.file_size}:{e.CRC}' for e in archive.infolist()
                    if not e.is_dir() and not re.search(r'\.(png|jpg|jpeg|webp|svg|txt|json)$', e.filename, re.I)))
        return self.signatures[path]

    def bios_matches(self, path, name):
        specs = self.rom_profiles.get(Path(name).stem, [])
        if not specs:
            return False
        actual = set(self.zip_signatures(path))
        selectable = Path(name).stem == 'neogeo' and any(
            not s.get('required', True) and s['name'] != 'neodebug.bin'
            and f"{s['size']}:{int(s['crc'], 16)}" in actual for s in specs)
        return all(f"{s['size']}:{int(s['crc'], 16)}" in actual
                   for s in specs if s.get('required', True)
                   and not (selectable and s['name'] == 'asia-s3.rom'))

    def match_arcade(self, path, actual):
        signatures = self.zip_signatures(path)
        profile = next((g for g in self.profiles.get('games', [])
                        if tuple(g['signatures']) == signatures), None)
        driver = profile['driver'] if profile else path.stem.lower()
        info = self.drivers.get(driver, {})
        if not profile and (driver not in self.drivers or info.get('board')):
            return None
        if profile:
            self.by_hash[actual] = profile
        available = set(signatures)
        specs = [s for s in self.rom_profiles.get(driver, []) if s.get('required', True)]
        missing = {f"{s['size']}:{int(s['crc'], 16)}" for s in specs} - available
        dependencies, visited, current = [], {driver}, info.get('parent')
        while not profile and missing and current and current not in visited:
            visited.add(current)
            candidates = self.loose.get(current + '.zip', [])
            if candidates:
                best = max(candidates, key=lambda p: len(missing & set(self.zip_signatures(p))))
                if missing & set(self.zip_signatures(best)):
                    dependencies.append('arcade/roms/' + current + '.zip')
                    self.parent_sources[(actual, current + '.zip')] = best
                    available.update(self.zip_signatures(best))
                    missing -= available
            current = self.drivers.get(current, {}).get('parent')
        game = {'id': 'custom-' + actual[:20], 'title': self.names.get(driver, path.stem)[:100],
                'system': info.get('bios') if info.get('bios') in ('neogeo', 'pgm') else 'arcade',
                'driver': driver, 'hash': actual, 'path': 'arcade/roms/' + driver + '.zip',
                'dependencies': dependencies, 'version': '资源导入', 'players': '待确认', 'genre': '其他',
                'validation': {'candidateOnly': True, 'runtimeVerificationRequired': True,
                               'coreMatch': 'profile-crc' if profile else 'fba2012-crc' if specs and not missing else 'driver-only',
                               'missingRomEntries': [s['name'] for s in specs if f"{s['size']}:{int(s['crc'], 16)}" in missing]}}
        if not profile:
            game['nativeEngineId'] = 'fba2012-native-749e6f6079e0'
        bios = next((d for d in profile.get('dependencies', [])
                     if self.drivers.get(Path(d['name']).stem, {}).get('board')), None) if profile else None
        name = bios['name'] if bios else info.get('bios', '') + '.zip' if info.get('bios') else ''
        if name:
            game['bios'] = name
            game['biosHash'] = bios['sha256'] if bios else ''
        return game

    def core(self, game):
        profile = self.by_hash.get(game['hash'])
        engine = game.get('nativeEngineId', '')
        if profile:
            core = profile['core']
        elif '-native-' in engine:
            core = engine.split('-native-')[0]
        else:
            core = DEFAULT_CORES.get(game.get('system', 'nes'))
            if game.get('path', '').endswith('sfc-kirby-superstar.sfc'):
                core = 'snes9x2005'
        if not core:
            raise ValueError('无法确认街机核心，请提供 nativeEngineId 或项目中已验证的 ROM SHA-256：' + game['id'])
        requirement = {'id': core, 'required': True, 'delivery': 'apk'}
        if engine:
            requirement['nativeEngineId'] = engine
        binaries = self.profiles.get('cores', {}).get(core, {}).get('abis', {})
        if binaries:
            requirement['abis'] = sorted(binaries)
            requirement['binarySha256'] = {abi: spec['sha256'] for abi, spec in binaries.items()}
        return requirement

    def discover(self):
        include_dirs = getattr(self.args, 'include_dir', None)
        roots = [self.args.input / name for name in include_dirs] if include_dirs else [self.args.input]
        for root in roots:
            if not root.exists() or (include_dirs and (not root.is_dir() or not root.resolve().is_relative_to(self.args.input.resolve()))):
                raise ValueError('输入子目录不存在或超出输入目录：' + str(root))
        paths = sorted({p for root in roots for p in ([root] if root.is_file() else root.rglob('*'))
                        if p.is_file() and not p.is_relative_to(self.args.output)})
        for path in paths:
            if path.suffix.lower() in ROM_SYSTEMS or path.suffix.lower() == '.zip':
                self.loose[path.name.lower()].append(path)
        for path in paths:
            if path.suffix.lower() != '.zip':
                continue
            try:
                with zipfile.ZipFile(path) as archive:
                    entry = next((n for n in ('manifest.json', 'game-pack/manifest.json')
                                  if n in archive.namelist()), None)
                    if not entry:
                        continue
                    if archive.getinfo(entry).file_size > 1024 * 1024:
                        raise ValueError('manifest 超过 1 MiB')
                    manifest = json.loads(archive.read(entry).decode('utf-8-sig'))
                    if entry == 'game-pack/manifest.json' and not manifest.get('kind') and manifest.get('schema') in (1, 2):
                        self.read_legacy(path, archive, manifest)
                        self.packs.append((path, manifest, []))
                        continue
                    if manifest.get('kind') != 'game-resources' or manifest.get('schema') != 1:
                        raise ValueError('自动分组目前只支持 schema=1、kind=game-resources 标准包；旧包请先转换')
                    print('校验资源包：' + str(path), flush=True)
                    items = self.read_pack(path, archive, manifest)
                    self.packs.append((path, manifest, items))
            except (ValueError, KeyError, zipfile.BadZipFile) as error:
                raise ValueError(str(path) + '：' + str(error)) from error
        if self.args.split:
            self.read_loose()
        if not self.packs and not self.games and not self.existing_hashes:
            raise ValueError('未找到可识别的标准资源包或核心支持的散装 ROM；散装 ROM 请使用 --split')

    def read_legacy(self, path, archive, manifest):
        if not self.args.split:
            raise ValueError('旧版资源包需要转换分包，请移除 --no-split；原 ZIP 不会修改')
        rows = manifest.get('files')
        if not isinstance(rows, list) or not 1 <= len(rows) <= 5000:
            raise ValueError('旧包文件清单无效')
        names = [i.filename for i in archive.infolist() if not i.is_dir()]
        if len(names) != len(set(names)) or any(not safe(n) for n in names):
            raise ValueError('ZIP 含重复或不安全路径')
        expected, total = {}, 0
        for row in rows:
            name, relative = row['name'], row['path']
            if (not safe(relative) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,99}\.(zip|gba|md|sfc|gbc|wsc|pce|nes|cht|json)', name, re.I)
                    or not relative.startswith(('files/', 'cheats/', 'metadata/'))
                    or (manifest['schema'] == 1 and relative != 'files/' + name)
                    or not HASH.fullmatch(row['sha256'])):
                raise ValueError('旧包文件标识、路径或 SHA-256 无效：' + str(name))
            entry = 'game-pack/' + relative
            if entry in expected:
                raise ValueError('旧包文件清单重复：' + entry)
            info = archive.getinfo(entry)
            if info.file_size < 1 or info.file_size > 8 * 1024 * 1024 * 1024 - 1 or info.file_size != row['bytes']:
                raise ValueError('旧包资源大小不匹配或超过 8 GiB 安全上限：' + name)
            total += info.file_size
            if total > 8 * 1024 * 1024 * 1024 - 1:
                raise ValueError('旧包解压大小超过 8 GiB 安全上限')
            expected[entry] = row
        if set(names) != set(expected) | {'game-pack/manifest.json'}:
            raise ValueError('ZIP 含未声明的文件')
        if self.legacy_temp is None:
            self.args.output.parent.mkdir(parents=True, exist_ok=True)
            self.legacy_temp = tempfile.TemporaryDirectory(prefix='arcade-legacy-index-', dir=self.args.output.parent)
        folder = Path(self.legacy_temp.name) / str(len(self.packs))
        print('校验并转换旧版资源包：' + str(path), flush=True)
        for entry, row in expected.items():
            target = folder / row['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as stream, target.open('wb') as out:
                shutil.copyfileobj(stream, out, 1024 * 1024)
            if file_hash(target) != row['sha256']:
                raise ValueError('资源 SHA-256 不匹配：' + row['name'])
            if target.suffix.lower() in ROM_SYSTEMS or target.suffix.lower() == '.zip':
                self.loose[target.name.lower()].append(target)
            else:
                self.notes.append({'file': entry, 'result': 'skipped',
                                   'reason': '非游戏/BIOS 辅助文件不参与在线分包，原文件保留在旧包中'})
        # Historical packs contain no game metadata; recover names/versions by exact ROM hash.
        fallback = load_catalog(ROOT / 'source/release-catalog.json')
        self.catalog = dict(fallback, **self.catalog)
        self.notes.append({'file': str(path), 'result': 'converted-legacy',
                           'reason': '旧包已校验并转为标准分包；游戏资料按 SHA-256 匹配，原 ZIP 保留不变'})

    def read_pack(self, path, archive, manifest):
        files, items = {}, []
        if not 1 <= len(manifest['games']) <= 1000 or len(manifest['files']) > 5000:
            raise ValueError('资源包游戏/文件数量无效')
        names = [i.filename for i in archive.infolist() if not i.is_dir()]
        if len(names) != len(set(names)) or any(not safe(n) for n in names):
            raise ValueError('ZIP 含重复或不安全路径')
        for value in manifest['files']:
            name = value['path']
            if not safe(name) or name in files or not HASH.fullmatch(value['sha256']):
                raise ValueError('无效的文件清单：' + str(name))
            if value.get('external'):
                raise ValueError('请以包含完整依赖的原包为输入，不要再次拆分已分离 BIOS 的包')
            info = archive.getinfo(name)
            if info.is_dir() or info.file_size < 1:
                raise ValueError('资源文件为空：' + name)
            source = FileSource(path, name)
            if metadata(source) != value['sha256']:
                raise ValueError('资源 SHA-256 不匹配：' + name)
            files[name] = ({'path': name, 'bytes': info.file_size, 'sha256': value['sha256']}, source)
        if set(names) != set(files) | {'manifest.json' if 'manifest.json' in names else 'game-pack/manifest.json'}:
            raise ValueError('ZIP 含未声明的文件')
        ids = set()
        for original in manifest['games']:
            game = copy.deepcopy(original)
            if (not re.fullmatch(r'[a-z0-9-]{1,100}', game['id'])
                    or game['id'] in ids or not HASH.fullmatch(game['hash']) or len(game['title']) > 100):
                raise ValueError('游戏标识、标题或 SHA-256 无效')
            ids.add(game['id'])
            if game['hash'] in self.existing_hashes:
                self.duplicate_games += 1
                continue
            selected = {game['path'], *game.get('dependencies', [])}
            if game.get('art') in files:
                selected.add(game['art'])
            bios = None
            if game.get('bios'):
                bios_path = str(Path(game['path']).parent / game['bios']).replace('\\', '/')
                selected.add(bios_path)
                bios = files[bios_path]
                if bios[0]['sha256'] != game['biosHash']:
                    raise ValueError('BIOS 与游戏清单不匹配：' + game['id'])
            chosen = {name: files[name] for name in selected}
            if chosen[game['path']][0]['sha256'] != game['hash']:
                raise ValueError('游戏哈希不匹配：' + game['id'])
            item = {'game': game, 'files': chosen, 'core': self.core(game), 'bios': bios,
                    'minHallVersion': min_version(manifest.get('minHallVersion', ''), self.args.min_hall_version)}
            items.append(item)
            self.games.setdefault(game['hash'], item)
        return items

    def read_loose(self):
        for name, paths in self.loose.items():
            for path in paths:
                if path.suffix.lower() not in ROM_SYSTEMS and path.suffix.lower() != '.zip':
                    continue
                if any(path == p for p, _, _ in self.packs):
                    continue
                actual = self.sha(path)
                if actual in self.existing_hashes:
                    self.duplicate_games += 1
                    continue
                if actual in self.games:
                    continue
                if self.drivers.get(path.stem.lower(), {}).get('board') and path.suffix.lower() == '.zip':
                    info = {'path': 'bios/' + path.name.lower(), 'sha256': actual, 'bytes': path.stat().st_size}
                    self.support_bios[(path.name.lower(), actual)] = (info, FileSource(path))
                    continue
                original = self.catalog.get(actual)
                if not original and path.suffix.lower() == '.zip':
                    original = self.match_arcade(path, actual)
                    if not original:
                        self.notes.append({'file': str(path), 'reason': '未匹配现有核心驱动或已验证 CRC 配置，已跳过', 'result': 'skipped'})
                        continue
                system = ROM_SYSTEMS.get(path.suffix.lower(), 'arcade')
                game = copy.deepcopy(original) if original else {
                    'id': 'custom-' + actual[:20], 'title': path.stem[:100], 'system': system,
                    'version': '自定义', 'players': '单人游戏', 'genre': '其他', 'hash': actual}
                folder = 'arcade/roms' if system == 'arcade' else 'roms'
                filename = (game.get('driver', path.stem) + '.zip') if system == 'arcade' else (path.stem + '.' + system if system in ('gbc', 'wsc', 'pce') else path.name)
                game['path'] = folder + '/' + (filename if safe(filename) else actual[:20] + path.suffix.lower())
                game['art'] = ''
                game['bytes'] = path.stat().st_size
                files = {game['path']: ({'path': game['path'], 'sha256': actual, 'bytes': path.stat().st_size}, FileSource(path))}
                bios = None
                validation = game.setdefault('validation', {})
                if game.get('bios'):
                    candidate = self.find_dependency(game['bios'], game.get('biosHash', ''), path)
                    if not candidate and not game.get('biosHash'):
                        candidates = sorted(self.loose.get(game['bios'].lower(), []), key=lambda p: p.parent != path.parent)
                        candidate = next((p for p in candidates if self.bios_matches(p, game['bios'])), None)
                    elif candidate and not game.get('biosHash') and not self.bios_matches(candidate, game['bios']):
                        candidate = None
                    if not candidate:
                        game.pop('bios', None)
                        game.pop('biosHash', None)
                        validation.update(biosStatus='unverified', candidateOnly=True, runtimeVerificationRequired=True)
                    else:
                        bios_path = folder + '/' + game['bios']
                        game['biosHash'] = self.sha(candidate)
                        bios = ({'path': bios_path, 'sha256': game['biosHash'], 'bytes': candidate.stat().st_size}, FileSource(candidate))
                        files[bios_path] = bios
                        validation['biosStatus'] = 'matched'
                # Prefer the parent archive selected by CRC; ambiguous filename-only matches are omitted.
                deps = []
                for dependency in game.get('dependencies', []):
                    candidate = self.parent_sources.get((actual, Path(dependency).name)) or self.find_dependency(Path(dependency).name, '', path)
                    if not candidate:
                        validation.update(candidateOnly=True, runtimeVerificationRequired=True, dependenciesStatus='unverified')
                        continue
                    destination = folder + '/' + Path(dependency).name
                    files[destination] = ({'path': destination, 'sha256': file_hash(candidate), 'bytes': candidate.stat().st_size}, FileSource(candidate))
                    deps.append(destination)
                game['dependencies'] = deps
                if validation.get('candidateOnly'):
                    self.notes.append({'file': str(path), 'reason': '已保留游戏；ROM/BIOS 兼容性需在启动时验证',
                                       'result': 'included-unverified', 'coreMatch': validation.get('coreMatch', 'catalog'),
                                       'biosStatus': validation.get('biosStatus', 'not-required')})
                try:
                    core = self.core(game)
                except ValueError as error:
                    self.notes.append({'file': str(path), 'reason': str(error)})
                    continue
                self.games[actual] = {'game': game, 'files': files, 'core': core, 'bios': bios, 'minHallVersion': self.args.min_hall_version}

    def find_dependency(self, name, wanted, origin):
        candidates = self.loose.get(name.lower(), [])
        candidates = sorted(candidates, key=lambda p: p.parent != origin.parent)
        if wanted:
            return next((p for p in candidates if self.sha(p) == wanted), None)
        return candidates[0] if candidates and len({self.sha(p) for p in candidates}) == 1 else None

    def base_entry(self, path, manifest, games, files):
        cores = {g['core']['id']: g['core'] for g in games}
        bios = {(g['game']['bios'], g['game']['biosHash']) for g in games if g['bios']}
        # The current importer keeps dependencies beside each game's private copy.
        expanded = (sum(sum(v[0]['bytes'] for v in g['files'].values()) for g in games)
                    if games else sum(f['bytes'] for f in files))
        pack_hash = file_hash(path)
        entry = {'id': identifier(path.stem) + '-' + pack_hash[:12], 'version': str(manifest.get('version') or self.args.tag.lstrip('v')),
                'name': path.name, 'description': manifest.get('description') or f'游戏资源包（{len(games)} 个版本）',
                'bytes': path.stat().st_size, 'sha256': pack_hash,
                'url': self.args.base_url.rstrip('/') + '/' + quote(path.name),
                'expandedBytes': expanded, 'requiredBytes': path.stat().st_size + expanded + 10 * 1024 * 1024,
                'gameCount': len({g['game'].get('group', g['game']['id']) for g in games}),
                'gameVersionCount': len(games), 'gameHashes': sorted({g['game']['hash'] for g in games}),
                'coreRequirements': [cores[k] for k in sorted(cores)],
                'biosRequirements': [{'name': name, 'sha256': sha, 'required': True, 'bundled': True}
                                     for name, sha in sorted(bios)],
                'minHallVersion': min_version(manifest.get('minHallVersion', ''), self.args.min_hall_version), 'dependsOn': [], 'type': 'games'}
        if any(g['game'].get('validation', {}).get('biosStatus') == 'unverified' for g in games):
            entry['biosStatus'] = 'unverified'
            if not entry['biosRequirements']:
                del entry['biosRequirements']
        if any(g['game'].get('validation', {}).get('candidateOnly') for g in games):
            entry['verificationStatus'] = 'unverified'
            entry['description'] += '；包含待验证资源，导入后启动时检查 ROM/BIOS'
        return entry

    def write_pack(self, name, manifest, files):
        target = self.args.output / name
        if target.exists():
            raise ValueError('输出已存在，请使用新的输出目录：' + str(target))
        part = target.with_suffix('.zip.part')
        print('生成资源包：' + name, flush=True)
        try:
            with zipfile.ZipFile(part, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as out:
                out.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False).encode('utf-8'))
                for name in sorted(files):
                    _, source = files[name]
                    with source.open() as stream, out.open(name, 'w', force_zip64=True) as dest:
                        shutil.copyfileobj(stream, dest, 1024 * 1024)
            part.replace(target)
        finally:
            part.unlink(missing_ok=True)
        return target

    def batch_contents(self, batch):
        files, external = {}, {}
        for item in batch:
            for name, value in item['files'].items():
                previous = files[name][0] if name in files else external.get(name)
                if previous and previous['sha256'] != value[0]['sha256']:
                    raise ValueError('同一路径存在不同内容：' + name)
                if self.args.separate_bios and item['bios'] and name == item['bios'][0]['path']:
                    external[name] = dict(value[0], external=True)
                else:
                    files[name] = value
        manifest = {'schema': 1, 'kind': 'game-resources', 'version': self.args.tag.lstrip('v'),
                    'minHallVersion': min_version(*(g['minHallVersion'] for g in batch)),
                    'games': [g['game'] for g in batch],
                    'files': [v[0] for v in files.values()] + list(external.values())}
        return manifest, files

    def compressed_size(self, value):
        info, source = value
        key = info['sha256']
        if key not in self.compressed_sizes:
            compressor = zlib.compressobj(6, zlib.DEFLATED, -15)
            size = 0
            with source.open() as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    size += len(compressor.compress(block))
            self.compressed_sizes[key] = size + len(compressor.flush())
            if len(self.compressed_sizes) % 32 == 0:
                print(f'正在计算压缩大小：已检查 {len(self.compressed_sizes)} 个资源文件。', flush=True)
        return self.compressed_sizes[key]

    def batch_size(self, manifest, files):
        # Match write_pack's DEFLATE and ZIP64 local headers; include the manifest and directory.
        compressor = zlib.compressobj(6, zlib.DEFLATED, -15)
        data = json.dumps(manifest, ensure_ascii=False).encode('utf-8')
        size = 22 + 76 + 2 * len('manifest.json')
        size += len(compressor.compress(data)) + len(compressor.flush())
        return size + sum(96 + 2 * len(name) + self.compressed_size(value) for name, value in files.items())

    def split(self):
        resources = []
        if self.args.separate_bios:
            candidates = dict(self.support_bios)
            for item in self.games.values():
                if item['bios']:
                    info, source = item['bios']
                    candidates[(Path(info['path']).name, info['sha256'])] = (info, source)
            for info, source in candidates.values():
                sha = info['sha256']
                name = Path(info['path']).name
                if (name, sha) in self.bios:
                    continue
                pack_id = 'childhood-arcade-games-bios-' + identifier(Path(name).stem) + '-' + sha[:16]
                file = dict(info, path='bios/' + name)
                manifest = {'schema': 1, 'kind': 'bios-resources', 'version': self.args.tag.lstrip('v'), 'files': [file]}
                path = self.write_pack(pack_id + '.zip', manifest, {file['path']: (file, source)})
                if path.stat().st_size > self.args.max_mib * 1024 * 1024:
                    self.notes.append({'file': path.name, 'reason': '单个 BIOS 压缩包超过大小上限，保留为独立完整包'})
                entry = self.base_entry(path, manifest, [], [file])
                entry.update(type='bios', description='公共 BIOS：' + name + '；适用版本在游戏启动时校验', provides=[{'name': name, 'sha256': sha}])
                self.bios[(name, sha)] = entry
                resources.append(entry)
        limit = self.args.max_mib * 1024 * 1024
        batches = []
        items = sorted(self.games.values(), key=lambda item: (
            -self.batch_size(*self.batch_contents([item])), item['game']['id']))
        for item in items:
            for batch in batches:
                if len(batch) >= 1000:
                    continue
                try:
                    manifest, files = self.batch_contents(batch + [item])
                except ValueError:
                    continue
                if len(manifest['files']) <= 5000 and self.batch_size(manifest, files) <= limit:
                    batch.append(item)
                    break
            else:
                batches.append([item])
        number = 1
        while batches:
            batch = batches.pop(0)
            manifest, files = self.batch_contents(batch)
            while True:
                name = f'childhood-arcade-games-mixed-{identifier(self.args.tag)}-{number:03}.zip'
                if name not in self.existing_names:
                    break
                number += 1
            path = self.write_pack(name, manifest, files)
            if path.stat().st_size > limit:
                if len(batch) > 1:
                    path.unlink()
                    batches[0:0] = [batch[:-1], batch[-1:]]
                    continue
                self.notes.append({'file': path.name, 'reason': '单个游戏及依赖压缩后超过大小上限，保留为独立完整包'})
            entry = self.base_entry(path, manifest, batch, manifest['files'])
            if self.args.separate_bios:
                for requirement in entry.get('biosRequirements', []):
                    requirement.update(bundled=False, packageId=self.bios[(requirement['name'], requirement['sha256'])]['id'])
                entry['dependsOn'] = sorted({r['packageId'] for r in entry.get('biosRequirements', [])})
            resources.append(entry)
            number += 1
        return resources

    def run(self):
        try:
            self.generate()
        finally:
            if self.legacy_temp is not None:
                self.legacy_temp.cleanup()
                self.legacy_temp = None

    def generate(self):
        self.load_previous_index()
        self.discover()
        self.args.output.mkdir(parents=True, exist_ok=True)
        if self.args.split:
            resources = self.split()
        else:
            names = set()
            resources = []
            for path, manifest, items in self.packs:
                if path.name in names:
                    raise ValueError('发行附件不能使用重复文件名：' + path.name)
                names.add(path.name)
                files = {k: v[0] for item in items for k, v in item['files'].items()}
                resources.append(self.base_entry(path, manifest, items, files.values()))
        added_resources = len(resources)
        if self.previous_index:
            resources = self.previous_index['resources'] + resources
        if not resources:
            raise ValueError('没有可发布的资源包')
        resource_ids = {r['id'] for r in resources}
        names = set()
        if len(resource_ids) != len(resources):
            raise ValueError('追加后资源 ID 冲突，未更新网站索引')
        for resource in resources:
            if resource['name'] in names or any(d not in resource_ids for d in resource.get('dependsOn', [])):
                raise ValueError('追加后资源文件名冲突或缺少 BIOS 依赖，未更新网站索引')
            names.add(resource['name'])
        index = {'schema': 1, 'kind': 'game-resource-index', 'releaseTag': self.args.tag, 'resources': resources}
        # Append preserves remote releases; it does not recreate their ZIP attachments.
        release_url = self.args.base_url.rstrip('/') + '/'
        missing_output = [r['name'] for r in resources
                          if r.get('url') == release_url + quote(r['name'])
                          and not (self.args.output / r['name']).is_file()]
        index_path = self.args.output / 'childhood-arcade-games.json'
        write_json(index_path, index)
        published = None
        website_root = getattr(self.args, 'website_root', None)
        if website_root:
            website_games = website_root / 'games'
            published = website_games / 'childhood-arcade-games.json'
            if getattr(self.args, 'publish_packs', False):
                package_dir = website_games / 'packages'
                for resource in resources:
                    if resource['name'] in self.existing_names:
                        continue
                    source = self.args.output / resource['name']
                    copy_atomic(source, package_dir / resource['name'])
            if self.previous_index_bytes is not None and published.read_bytes() != self.previous_index_bytes:
                raise ValueError('网站索引在打包过程中已变更，请重试追加；已生成 ZIP 保留在输出目录')
            write_json(published, index)
        write_json(self.args.output / 'generation-report.json', {'resources': len(resources), 'gameVersions': len(self.games),
                   'addedResources': added_resources, 'existingGameVersions': len(self.existing_hashes),
                   'totalGameVersions': len(self.existing_hashes | set(self.games)), 'duplicateGames': self.duplicate_games,
                   'maxZipMiB': self.args.max_mib,
                   'includedUnverified': sum(n.get('result') == 'included-unverified' for n in self.notes),
                   'skipped': sum(n.get('result') == 'skipped' for n in self.notes),
                   'missingOutputPacks': missing_output, 'warnings': self.notes})
        print(f'新增 {added_resources} 个资源包、{len(self.games)} 个游戏版本；索引共 {len(resources)} 个资源包；待处理 {len(self.notes)} 项。')
        if missing_output:
            print('注意：当前下载地址有 ' + str(len(missing_output)) + ' 个包已收录索引，但输出目录缺少 ZIP。'
                  '追加模式只跳过已收录游戏，不会重新生成或下载旧包；请恢复原分包，索引文件不能代替 ZIP。')
            for name in missing_output:
                print('缺少输出包：' + name)
        print(index_path)
        if published:
            print(published)


def main():
    parser = argparse.ArgumentParser(description='默认按压缩大小合并分包，并独立生成公共 BIOS 包和索引（只读源文件）。')
    parser.add_argument('input', type=Path, help='输入标准/旧版资源 ZIP 或资源目录（递归）')
    parser.add_argument('--tag', required=True, help='发行版本，例如 v2.0')
    parser.add_argument('--base-url', required=True, help='资源 ZIP 上传后的 HTTPS 目录 URL')
    parser.add_argument('--output', type=Path, help='输出目录；默认输入目录旁 online-release')
    parser.add_argument('--website-root', type=Path, help='网站根目录；同时更新 games/childhood-arcade-games.json')
    parser.add_argument('--append', action='store_true', help='保留网站已有索引，跳过已收录游戏，只追加新增资源')
    parser.add_argument('--include-dir', nargs='+', help='只扫描输入目录下指定的子文件夹，例如 GBA MD SFC 红白机 兼容版 街机ROM')
    parser.add_argument('--publish-packs', action='store_true', help='将生成的 ZIP 原子复制到网站 games/packages/')
    parser.add_argument('--catalog', type=Path, help='散装街机 ROM 识别用 release-catalog.json 或 catalog.js')
    parser.add_argument('--split', action=argparse.BooleanOptionalAction, default=True,
                        help='按压缩大小混合平台/核心生成标准 ZIP，默认开启；--no-split 只生成索引')
    parser.add_argument('--separate-bios', action=argparse.BooleanOptionalAction, default=None,
                        help='拆包时默认生成公共 BIOS 包和 dependsOn；--no-separate-bios 改为每包自带 BIOS')
    parser.add_argument('--max-mib', type=int, default=90, help='输出 ZIP 大小上限，默认 90 MiB；单个游戏或 BIOS 超限时保留完整包并报告')
    parser.add_argument('--min-hall-version', default='', help='补充建议最低大厅版本；不会降低原包声明')
    args = parser.parse_args()
    if args.separate_bios is None:
        args.separate_bios = args.split
    args.input = args.input.resolve()
    args.output = (args.output or args.input.parent / 'online-release').resolve()
    args.website_root = args.website_root.resolve() if args.website_root else None
    url = urlsplit(args.base_url)
    if not args.input.exists() or args.output == args.input or args.input.is_relative_to(args.output):
        parser.error('输入必须存在，输出目录不能等于或包含输入路径')
    if args.website_root and (args.website_root == args.input or args.input.is_relative_to(args.website_root)):
        parser.error('网站目录不能等于或包含输入资源目录')
    if args.publish_packs and not args.website_root:
        parser.error('--publish-packs 必须与 --website-root 一起使用')
    if url.scheme != 'https' or not url.hostname or url.query or url.fragment:
        parser.error('--base-url 必须是 HTTPS 下载目录，无查询或锚点')
    if not re.fullmatch(r'v?\d+(?:\.\d+){0,3}', args.tag) or args.max_mib < 1:
        parser.error('发行版本或拆包大小无效')
    if args.separate_bios and not args.split:
        parser.error('--separate-bios 必须与 --split 一起使用')
    if args.min_hall_version and not re.fullmatch(r'v?\d+(?:\.\d+){0,3}', args.min_hall_version):
        parser.error('--min-hall-version 版本格式无效')
    Builder(args).run()


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    if hasattr(sys.stderr, 'reconfigure'):
        sys.stderr.reconfigure(encoding='utf-8')
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        print('生成失败：' + str(error), file=sys.stderr)
        sys.exit(1)
