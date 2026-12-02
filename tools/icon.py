from pathlib import Path
from PIL import Image, ImageDraw
p=Path(__file__).resolve().parents[1]/'assets';p.mkdir(exist_ok=True)
im=Image.new('RGBA',(256,256),(17,30,49,255));d=ImageDraw.Draw(im)
for i,c in enumerate([(38,88,116,255),(35,133,149,255),(62,190,167,255)]):
 d.rounded_rectangle((34+i*16,42+i*13,177+i*16,197+i*13),radius=16,fill=c,outline=(220,250,245,220),width=5)
d.line((79,112,103,137,151,91),fill=(237,255,249,255),width=14,joint='curve')
d.line((118,170,139,187,180,146),fill=(237,255,249,255),width=10,joint='curve')
im.save(p/'icon.png',optimize=True)
