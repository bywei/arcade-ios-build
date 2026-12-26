"""Extract ZIP identities and BIOS markers from the pinned FB Alpha 2012 source."""
import json
import re
import tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
drivers = {}
with tarfile.open(root / 'third_party/fbalpha2012-0ce31536.tar.gz') as archive:
    for member in archive.getmembers():
        if not member.name.endswith(('.cpp', '.c')) or '/burn/drv/' not in member.name:
            continue
        text = archive.extractfile(member).read().decode('latin1')
        for match in re.finditer(r'struct\s+BurnDriver\s+\w+\s*=\s*\{(.*?)\n\};', text, re.S):
            body = match.group(1)
            fields = re.match(r'\s*"([^"\n]+)"\s*,\s*(NULL|"[^"\n]*")\s*,\s*(NULL|"[^"\n]*")', body)
            if not fields:
                raise ValueError('Cannot parse driver identity: ' + member.name)
            name, parent, bios = fields.groups()
            board = bool(re.search(r'\bBDF_BOARDROM\b', body))
            entry = {'board': board}
            if parent != 'NULL':
                entry['parent'] = parent.strip('"')
            if bios != 'NULL':
                entry['bios'] = bios.strip('"')
            # neogeo also has an alternative multi-slot definition; keep its BIOS identity.
            if name not in drivers or board:
                drivers[name] = entry
output = root / 'app/src/main/assets/arcade-drivers.json'
output.write_text(json.dumps(drivers, sort_keys=True, separators=(',', ':')) + '\n', encoding='utf-8')
print(f'{len(drivers)} arcade ZIP identities written')
