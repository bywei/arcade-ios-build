"""Build a presentation-only ZIP for games already imported in the arcade."""
import argparse
import base64
import json
from pathlib import Path
import re
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="UTF-8 JSON array of game patches")
    parser.add_argument("output", type=Path, help="New .arcade-metadata.zip file")
    args = parser.parse_args()
    if not args.output.name.lower().endswith(".arcade-metadata.zip"):
        parser.error("输出文件名须以 .arcade-metadata.zip 结尾")
    games = json.loads(args.input.read_text(encoding="utf-8"))
    if not isinstance(games, list) or not 1 <= len(games) <= 1000:
        parser.error("资料清单须包含 1–1000 项")
    hashes = set()
    limits = {"title": 100, "genre": 60, "description": 1000}
    mime = {".jpg": "jpeg", ".jpeg": "jpeg", ".png": "png", ".webp": "webp"}
    for game in games:
        if not isinstance(game, dict) or len(game) < 2 or set(game) - {"hash", "cover", *limits}:
            parser.error("每项须包含 hash 和至少一个资料字段")
        digest = game.get("hash")
        if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest) or digest in hashes:
            parser.error("hash 无效或重复")
        hashes.add(digest)
        for field, limit in limits.items():
            if field in game:
                value = game[field]
                if not isinstance(value, str) or len(value.encode("utf-16-le")) // 2 > limit or field == "title" and not value.strip():
                    parser.error(f"{field} 格式或长度无效")
        if "cover" in game:
            cover = args.input.parent / game.pop("cover")
            image_type = mime.get(cover.suffix.lower())
            if not image_type or not 1 <= cover.stat().st_size <= 524288:
                parser.error(f"封面须为 512 KiB 以内的 JPG、PNG 或 WebP：{cover.name}")
            encoded = base64.b64encode(cover.read_bytes()).decode("ascii")
            game["art"] = f"data:image/{image_type};base64,{encoded}"
    manifest = json.dumps({"schema": 1, "kind": "game-metadata", "games": games}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(manifest) > 1048576:
        parser.error("资料清单超过 1 MiB，请拆成多份资料包")
    with zipfile.ZipFile(args.output, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", manifest)
    print(f"已生成 {args.output.name}，共 {len(games)} 项")


if __name__ == "__main__":
    main()
