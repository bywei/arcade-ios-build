#!/usr/bin/env python3
"""检查 docs/ 下 Markdown 的相对链接与图片是否有效。

用法：python -X utf8 source/scripts/check-docs-links.py
退出码 0 表示全部通过，1 表示存在失效链接。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs"
LINK = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
SKIP_PREFIX = ("http://", "https://", "mailto:", "#")


def main() -> int:
    if not DOCS.is_dir():
        print(f"[ERROR] 找不到文档目录：{DOCS}")
        return 1
    broken: list[str] = []
    warnings: list[str] = []
    checked = 0
    for md in sorted(DOCS.rglob("*.md")):
        text = md.read_text(encoding="utf-8")
        for raw in LINK.findall(text):
            if raw.startswith(SKIP_PREFIX):
                continue
            target = raw.split("#", 1)[0].strip()
            if not target:
                continue
            # 代码引用常写成 路径:行号，不当作文件链接
            if re.search(r":\d+$", target):
                continue
            if re.match(r"^[A-Za-z]:[\\/]", target) or target.startswith(("/", "\\")):
                fixed = target.replace("\\", "/")
                inside = fixed.lower().startswith(str(ROOT).replace("\\", "/").lower() + "/")
                if inside:
                    broken.append(f"{md.relative_to(ROOT)} -> {raw}（仓库内文件请改用相对链接）")
                else:
                    warnings.append(f"{md.relative_to(ROOT)} -> {raw}（仓库外绝对路径，无法随仓库迁移）")
                continue
            checked += 1
            path = (md.parent / unquote(target)).resolve()
            if not path.exists():
                broken.append(f"{md.relative_to(ROOT)} -> {raw}")
    print(f"检查 {checked} 个相对链接，失效 {len(broken)} 个，提示 {len(warnings)} 个")
    for item in broken:
        print("  [失效] " + item)
    for item in warnings:
        print("  [提示] " + item)
    return 1 if broken else 0


if __name__ == "__main__":
    sys.exit(main())