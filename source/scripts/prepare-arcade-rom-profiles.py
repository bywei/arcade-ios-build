"""Generate FBA2012 ROM specifications used by the import normalizer."""
import json
import re
import tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
profiles = {}
pattern = re.compile(r'(?:static\s+)?struct\s+BurnRomInfo\s+(\w+)RomDesc\s*\[\]\s*=\s*\{(.*?)\n\};', re.S)
rom = re.compile(r'\{\s*"([^"]+)"\s*,\s*0x([0-9a-fA-F]+)\s*,\s*0x([0-9a-fA-F]+)\s*,(.*?)\}')
driver = re.compile(r'struct\s+BurnDriver\s+\w+\s*=\s*\{\s*"([^"]+)".*?\b(\w+)RomInfo\b', re.S)


def macros(text):
    """Read object-like C macros, including backslash-continued ROM entries."""
    result = {}
    lines = text.splitlines()
    index = 0
    while index < len(lines):
        match = re.match(r'\s*#define\s+([A-Za-z_][A-Za-z0-9_]*)(?!\s*\()', lines[index])
        if not match:
            index += 1
            continue
        name = match.group(1)
        body = lines[index][match.end():]
        while body.rstrip().endswith('\\') and index + 1 < len(lines):
            body = body.rstrip()[:-1] + '\n' + lines[index + 1]
            index += 1
        result[name] = body
        index += 1
    return result


def expand(body, definitions):
    """Expand local object-like macros while leaving ordinary ROM lines intact."""
    for _ in range(32):
        changed = False
        for name, value in definitions.items():
            updated = re.sub(r'\b' + re.escape(name) + r'\b', value, body)
            changed = changed or updated != body
            body = updated
        if not changed:
            break
    return body

with tarfile.open(root / 'third_party/fbalpha2012-0ce31536.tar.gz') as archive:
    for member in archive.getmembers():
        if not member.name.endswith(('.cpp', '.c')) or '/burn/drv/' not in member.name:
            continue
        text = archive.extractfile(member).read().decode('latin1')
        definitions = macros(text)
        driver_names = {descriptor: short for short, descriptor in driver.findall(text)}
        for match in pattern.finditer(text):
            name, body = match.groups()
            body = expand(body, definitions)
            entries = []
            for line in body.splitlines():
                item = rom.search(line)
                if not item:
                    continue
                filename, size, crc, flags = item.groups()
                entries.append({
                    'name': filename,
                    'size': int(size, 16),
                    'crc': crc.lower().zfill(8),
                    'required': 'BRF_OPT' not in flags,
                })
            if entries:
                profiles.setdefault(driver_names.get(name, name), entries)

output = root / 'app/src/main/assets/arcade-rom-profiles.json'
output.write_text(json.dumps(profiles, sort_keys=True, separators=(',', ':')) + '\n', encoding='utf-8')
print(f'{len(profiles)} FBA2012 ROM profiles written to {output}')
