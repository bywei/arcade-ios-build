"""Analyze discovered arcade ZIPs against the bundled FBA2012 ROM profiles.

The check is signature based (CRC32 + byte size), matching the import normalizer.
It also follows parent drivers and scans nested game-pack ZIP entries without
extracting them. The report describes the files present in this checkout; it is
not a claim that missing 440-game catalog entries are available.
"""
import io
import json
import zipfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]  # source/
REPO = ROOT.parent
ASSETS = ROOT / "app" / "src" / "main" / "assets"
OUT = REPO / "docs" / "街机FBA2012兼容性报告.md"


def archive_entries(zipped, label):
    entries = {}
    for info in zipped.infolist():
        if info.is_dir():
            continue
        entries.setdefault((info.CRC, info.file_size), []).append(Path(info.filename).name)
    return label, entries


def collect_archives():
    archives = {}
    for path in REPO.rglob("*.zip"):
        try:
            with zipfile.ZipFile(path) as zipped:
                label, entries = archive_entries(zipped, str(path.relative_to(ROOT.parent)))
                archives.setdefault(path.stem.lower(), []).append((label, entries))
                # The official game pack contains game-pack/files/*.zip. Read each
                # nested ZIP in memory so the report can inspect the shipped pack.
                for info in zipped.infolist():
                    if info.is_dir() or not info.filename.lower().endswith(".zip"):
                        continue
                    try:
                        with zipfile.ZipFile(io.BytesIO(zipped.read(info))) as nested:
                            label, entries = archive_entries(nested, f"{path.name}!{info.filename}")
                            archives.setdefault(Path(info.filename).stem.lower(), []).append((label, entries))
                    except zipfile.BadZipFile:
                        continue
        except (OSError, zipfile.BadZipFile):
            continue
    return archives


def driver_chain(drivers, driver):
    result, seen = [], set()
    while driver and driver not in seen:
        seen.add(driver)
        result.append(driver)
        driver = drivers.get(driver, {}).get("parent", "")
    return result


def signatures(archives, names):
    result = set()
    sources = []
    for name in names:
        for label, entries in archives.get(name, []):
            result.update(entries)
            sources.append(label)
    return result, sorted(set(sources))


def check_driver(drivers, profiles, archives, driver):
    info = drivers.get(driver, {})
    chain = driver_chain(drivers, driver)
    bios = info.get("bios", "")
    dependency_names = chain + ([bios] if bios else [])
    available, sources = signatures(archives, dependency_names)
    missing_archives = [f"{name}.zip" for name in dependency_names if name not in archives]
    missing, mismatched = [], []
    for spec in profiles.get(driver, []):
        if not spec.get("required", True):
            continue
        expected = (int(spec["crc"], 16), int(spec["size"]))
        if expected in available:
            continue
        expected_stem = Path(spec["name"]).stem.lower()
        same_name = False
        for name in dependency_names:
            for _, entries in archives.get(name, []):
                if expected_stem in {Path(n).stem.lower() for names in entries.values() for n in names}:
                    same_name = True
                    break
        (mismatched if same_name else missing).append(spec["name"])
    if driver not in profiles:
        status = "当前核心不支持"
    elif mismatched:
        status = "CRC/大小不匹配"
    elif missing or missing_archives:
        status = "缺文件或父包/BIOS"
    else:
        status = "可按 FBA2012 加载"
    return {
        "driver": driver,
        "status": status,
        "chain": chain,
        "bios": bios or "无",
        "sources": sources,
        "missing_archives": missing_archives,
        "missing": missing,
        "mismatched": mismatched,
        "profile_count": len(profiles.get(driver, [])),
    }


def main():
    drivers = json.loads((ASSETS / "arcade-drivers.json").read_text(encoding="utf-8"))
    profiles = json.loads((ASSETS / "arcade-rom-profiles.json").read_text(encoding="utf-8"))
    archives = collect_archives()
    candidates = sorted(name for name in archives if name not in {"neogeo", "pgm"} and name in drivers)
    rows = [check_driver(drivers, profiles, archives, name) for name in candidates]
    counts = Counter(row["status"] for row in rows)
    report = [
        "# 街机 FBA2012 ROM/BIOS 兼容性报告",
        "",
        "本报告由 `source/scripts/analyze-arcade-fba2012.py` 根据当前工作区可读取的 ZIP 生成。匹配规则是 FBA2012 driver 清单中的 CRC32 与字节数，并沿 driver 父包链合并 ROM；它不把文件名相同视为 CRC 正确。",
        "",
        f"扫描结果：发现 {len(candidates)} 个有 driver 的街机 ZIP；其中 "
        + "、".join(f"{key} {value} 个" for key, value in counts.items()) + "。",
        "",
        "当前资源目录和 1.0.0 资源包只提供了这批可扫描 ZIP，不能据此证明完整 440 款街机已经具备。完整 440 款需要先提供对应 ZIP，再运行本脚本生成逐项结果。",
        "",
        "| driver | 结论 | BIOS | 父包链 | 缺失/不匹配条目 |",
        "|---|---|---|---|---|",
    ]
    for row in rows:
        details = row["missing_archives"] + row["missing"] + [f"{name}（CRC/大小）" for name in row["mismatched"]]
        report.append(f"| `{row['driver']}` | {row['status']} | `{row['bios']}` | `{' -> '.join(row['chain'])}` | {', '.join(details) if details else '—'} |")
    report += [
        "",
        "## 重点样本",
        "",
        "- `strhoop.zip` 的程序、图形和部分音频条目能按 CRC 找到，但 `079-m1.m1`、`079-v2.v2` 的大小/CRC 与 FBA2012 profile 不同；仅把扩展名改成 `.m1/.v2` 不能修复，必须提供匹配的 ROM 集，或增加能接受该 ROM 集的其他核心。",
        "- `mslug4.zip`、`mslug5.zip` 各有一个关键 `m1` 条目不匹配；`kov.zip` 的 PGM BIOS/程序大部分匹配，但 `kov_igs027a.bin` 不匹配。",
        "- `xi\\1\\neogeo.zip` 包含 `000-lo.lo`、`sfix.sfix`、`sm1.sm1` 和 `sp-s3.sp1`，满足当前 profile 的必需 BIOS；`xi\\2\\neogeo.zip` 只包含 `asia-s3.rom` 等另一套 BIOS 文件，不能单独作为所有 Neo Geo 游戏的通用 BIOS。",
        "- `xi\\1\\pgm.zip` 的 6 个 PGM BIOS 条目均与当前 profile 匹配；`xi\\2\\pgm.zip` 缺少 `bios.u42`、`ddp3_bios.u37` 和 `pgm_p02s.u20`，不能单独满足当前 PGM profile。",
        "",
        "## 使用建议",
        "",
        "1. 继续使用导入时的 CRC/大小匹配和兼容副本生成；不要只按 ZIP 文件名判定可运行。",
        "2. 对缺父包、缺 BIOS 和 CRC 不匹配分别提示用户；多个 BIOS 版本可保存在版本目录，由匹配结果自动选择。",
        "3. 收齐 440 款 ZIP 后再次运行脚本，把报告中的“可按 FBA2012 加载”作为可发布候选，其余条目保留为待补资源或待增加核心。",
    ]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(report) + "\n", encoding="utf-8")
    print(json.dumps({"report": str(OUT), "drivers": len(candidates), "status": counts}, ensure_ascii=False))


if __name__ == "__main__":
    main()
