#!/usr/bin/env python3
"""把 publish/apply 的结果回写进远程资源目录（catalog.json）。

用法：
  python apply-publish-state-to-catalog.py \
      --catalog source/www/games/remote/v2/catalog.json \
      --ids-csv <release-import.csv> \
      --skip remote-jackalj \
      --release-tag v2-2026-12-15

做的事：
  * 对本批 id 置 downloadable=true、downloadVerified=true（没进 139 的条目不受影响）
  * 重算 counts/systems/gameCount
  * 写 releaseTag 与 generatedAt
  * 打印新文件的 bytes / sha256，供 version.json 的 remoteCatalogV2 使用
"""
import argparse
import csv
import datetime
import hashlib
import io
import json
import sys
from collections import Counter


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--catalog", required=True)
    ap.add_argument("--ids-csv", required=True)
    ap.add_argument("--ids-column", default="catalog_id")
    ap.add_argument("--skip", default="")
    ap.add_argument("--release-tag", required=True)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    skip = {s.strip() for s in args.skip.split(",") if s.strip()}
    with io.open(args.ids_csv, encoding="utf-8-sig") as f:
        ids = {row[args.ids_column].strip() for row in csv.DictReader(f) if row.get(args.ids_column)}
    ids -= skip

    with io.open(args.catalog, encoding="utf-8") as f:
        doc = json.load(f)

    touched = flipped = missing = 0
    for game in doc["games"]:
        if game["id"] not in ids:
            continue
        touched += 1
        if not (game.get("downloadable") and game.get("downloadVerified")):
            flipped += 1
        game["downloadable"] = True
        game["downloadVerified"] = True

    missing = len(ids) - touched
    systems = Counter(g["system"] for g in doc["games"])
    public = sum(1 for g in doc["games"] if g.get("visible"))
    doc["gameCount"] = len(doc["games"])
    doc["counts"] = {"public": public, "hidden": len(doc["games"]) - public}
    doc["systems"] = dict(sorted(systems.items()))
    doc["releaseTag"] = args.release_tag
    doc["generatedAt"] = datetime.datetime.now().astimezone().replace(microsecond=0).isoformat()

    payload = json.dumps(doc, ensure_ascii=False)
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    print("批次 id：%d（跳过 %d），命中目录 %d，其中新翻真 %d，未命中 %d" % (len(ids), len(skip), touched, flipped, missing))
    print("games=%d public=%d hidden=%d releaseTag=%s" % (doc["gameCount"], public, doc["gameCount"] - public, args.release_tag))
    print("bytes=%d sha256=%s" % (len(payload.encode("utf-8")), digest))
    if args.dry_run:
        print("dry-run，未写入")
        return 0 if missing == 0 else 1

    with io.open(args.catalog, "w", encoding="utf-8", newline="\n") as f:
        f.write(payload)
    print("已写入 %s" % args.catalog)
    return 0 if missing == 0 else 1


if __name__ == "__main__":
    sys.exit(main())