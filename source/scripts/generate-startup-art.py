"""Regenerate the Android starting window with an installed full Chinese font."""
import argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--font', type=Path, default=Path('C:/Windows/Fonts/msyh.ttc'))
args = parser.parse_args()
scale = 2
image = Image.new('RGB', (1280 * scale, 720 * scale), '#f4ebd8')
draw = ImageDraw.Draw(image)


def text(x, y, value, size, color='#8e1835', anchor='la'):
    font = ImageFont.truetype(str(args.font), round(size * scale))
    draw.text((x * scale, y * scale), value, font=font, fill=color, anchor=anchor)


text(51, 29, '童年游戏厅', 18, '#756454')
text(51, 57, 'CHILDHOOD ARCADE', 9, '#998674')
draw.rounded_rectangle((1054 * scale, 25 * scale, 1229 * scale, 68 * scale), radius=10 * scale, outline='#b5aa9c', width=2 * scale)
text(1141, 46, '重新加载', 16, '#756b60', 'mm')
with Image.open(root / 'app/src/main/assets/brand-logo.png') as source:
    logo = ImageOps.contain(source.convert('RGBA'), (132 * scale, 120 * scale), Image.Resampling.LANCZOS)
image.paste(logo, (640 * scale - logo.width // 2, 268 * scale - logo.height // 2), logo)
text(640, 361, '让经典重启，让快乐继续', 35, anchor='mm')
text(640, 408, '空正 · 专注软件定制开发', 15, '#998674', 'mm')
text(77, 583, '正在进入游戏厅…', 18, anchor='ls')
draw.rounded_rectangle((77 * scale, 605 * scale, 1203 * scale, 611 * scale), radius=3 * scale, fill='#dfd0bb')
text(77, 650, '正在准备启动组件…', 14, '#786450', 'ls')
text(77, 676, '首页准备完成后自动进入，首次启动可能稍慢。', 12, '#998674', 'ls')
target = root / 'app/src/main/res/drawable-nodpi/startup_art.png'
target.parent.mkdir(parents=True, exist_ok=True)
image.resize((1280, 720), Image.Resampling.LANCZOS).save(target, optimize=True)
print(target)
