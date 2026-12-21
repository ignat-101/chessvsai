#!/usr/bin/env python3
"""Render the 9:16 campaign spot. Requires Pillow and FFmpeg, plus voice.mp3."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageOps
from pathlib import Path
import math, os, subprocess, tempfile, wave, struct

ROOT = Path(__file__).resolve().parent
FFMPEG = os.environ.get('FFMPEG', 'ffmpeg')
W,H,FPS=720,1280,24
FONT='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
BOLD='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
IVORY='#f3efe3'; LIME='#c6f35c'; MUTED='#cbd1c5'

def font(size, bold=False): return ImageFont.truetype(BOLD if bold else FONT, size)
def draw_text(d,xy,text,size,fill=IVORY,bold=True,spacing=8):
    d.multiline_text(xy,text,font=font(size,bold),fill=fill,spacing=spacing,stroke_width=0)

def frame(index):
    im=ImageOps.fit(Image.open(ROOT/'chess-ai-keyvisual.png').convert('RGB'),(W,H),method=Image.Resampling.LANCZOS,centering=(.5,.5)).convert('RGBA')
    shade=Image.new('RGBA',(W,H)); px=shade.load()
    for y in range(H):
        if y < 315: a=int(160-(y/315)*80)
        elif y < 700: a=70
        else: a=int(min(225,90+(y-700)*.28))
        for x in range(W): px[x,y]=(8,13,10,a)
    im=Image.alpha_composite(im,shade); d=ImageDraw.Draw(im)
    d.rounded_rectangle((40,40,90,90),radius=12,fill='#1c211d',outline='#62744f',width=2)
    d.text((49,38),'♞',font=font(43,True),fill=IVORY)
    d.polygon([(73,50),(61,69),(69,69),(63,82),(79,62),(71,62)],fill=LIME)
    d.text((105,51),'CHESS AI',font=font(23,True),fill=IVORY)
    d.text((555,55),f'0{index+1} / 05',font=font(17,True),fill=MUTED)
    d.rectangle((40,108,680,110),fill='#6c795b')
    if index==0:
        draw_text(d,(40,155),'ЗНАЕШЬ\nПРАВИЛА?',65)
        d.rounded_rectangle((40,1085,510,1144),radius=6,fill=LIME)
        d.text((58,1099),'А ОН — НЕ ВСЕГДА.',font=font(22,True),fill='#1c211d')
        draw_text(d,(40,1170),'ШАХМАТЫ С ХАРАКТЕРОМ',17,MUTED)
    elif index==1:
        draw_text(d,(40,155),'ЗНАКОМЬСЯ\nС CHESS AI',62)
        draw_text(d,(40,1065),'Бот играет\nпо своим правилам.',40,IVORY,True,4)
        draw_text(d,(40,1190),'НЕОЖИДАННО. КАЖДЫЙ РАЗ.',17,LIME)
    elif index==2:
        draw_text(d,(40,155),'КАЖДЫЙ ХОД —\nСЮРПРИЗ.',57)
        d.rounded_rectangle((40,1083,478,1141),radius=7,fill=LIME)
        d.text((56,1099),'ЧЕСТНО? НЕ ВСЕГДА.',font=font(21,True),fill='#1c211d')
        draw_text(d,(40,1180),'ШАХМАТНАЯ ДУЭЛЬ С ИИ',17,MUTED)
    elif index==3:
        draw_text(d,(40,155),'ВЫБИРАЙ\nУРОВЕНЬ.',65)
        draw_text(d,(40,1070),'АТАКУЙ.\nЗАЩИЩАЙСЯ.',44,IVORY,True,4)
        draw_text(d,(40,1190),'СМОЖЕШЬ ПОБЕДИТЬ?',17,LIME)
    else:
        draw_text(d,(40,145),'CHESS AI',78)
        draw_text(d,(40,1050),'ТВОЙ ХОД.\nЕГО ПРАВИЛА.',48,IVORY,True,2)
        d.rounded_rectangle((40,1183,398,1236),radius=7,fill=LIME)
        d.text((57,1198),'t.me/chessagainstai  ↗',font=font(20,True),fill='#1c211d')
    return im.convert('RGB')

def bed(path, seconds):
    rate=24000
    with wave.open(str(path),'wb') as f:
        f.setparams((1,2,rate,0,'NONE','not compressed'))
        buf=bytearray()
        for i in range(int(rate*seconds)):
            t=i/rate; fade=min(1,t/1.2,(seconds-t)/2)
            # Low, sparse, original ambient bed. Kept quiet under the narration.
            pulse=math.exp(-((t%1.5)/.32)**2)
            value=(.035*math.sin(2*math.pi*55*t)+.016*math.sin(2*math.pi*82.41*t)+.014*pulse*math.sin(2*math.pi*110*t))*max(0,fade)
            buf.extend(struct.pack('<h',int(32767*value)))
        f.writeframes(buf)

with tempfile.TemporaryDirectory(prefix='chess-ai-promo-') as temp:
    temp=Path(temp); durations=[3.9,4.0,4.5,4.8,4.9]; seconds=sum(durations)
    for i in range(5): frame(i).save(temp/f'{i}.jpg',quality=94)
    bed(temp/'bed.wav',seconds)
    command=[FFMPEG,'-y','-hide_banner','-loglevel','error']
    for i,d in enumerate(durations): command+=['-loop','1','-t',str(d),'-i',str(temp/f'{i}.jpg')]
    command+=['-i',str(ROOT/'voice.mp3'),'-i',str(temp/'bed.wav')]
    filters=[]
    for i,d in enumerate(durations):
        n=round(d*FPS)
        filters.append(f'[{i}:v]scale=756:1344,zoompan=z=\'min(zoom+0.00018,1.035)\':x=\'iw/2-(iw/zoom/2)\':y=\'ih/2-(ih/zoom/2)\':d=1:s={W}x{H}:fps={FPS},trim=duration={d},setpts=PTS-STARTPTS,fade=t=in:st=0:d=0.22,fade=t=out:st={d-.20}:d=0.2[v{i}]')
    filters.append(''.join(f'[v{i}]' for i in range(5))+'concat=n=5:v=1:a=0,format=yuv420p[v]')
    filters.append('[5:a]volume=1.0,adelay=300|300[voice];[6:a]volume=0.8[music];[voice][music]amix=inputs=2:duration=longest:dropout_transition=0,alimiter=limit=0.95[a]')
    command+=['-filter_complex',';'.join(filters),'-map','[v]','-map','[a]','-c:v','libx264','-preset','veryfast','-crf','21','-threads','2','-c:a','aac','-b:a','128k','-movflags','+faststart','-t',str(seconds),str(ROOT/'chess-ai-promo.mp4')]
    subprocess.run(command,check=True)
