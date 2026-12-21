#!/usr/bin/env python3
"""Animated vertical promo: Pillow + imageio-ffmpeg. Art/audio live beside this file."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import imageio_ffmpeg, math, struct, subprocess, tempfile, wave

ROOT=Path(__file__).resolve().parent
FF=imageio_ffmpeg.get_ffmpeg_exe(); W,H,FPS,T=540,960,24,44.0
IVORY='#f5f0e3'; INK='#101b15'; LIME='#c6f35c'; GREEN='#63864e'; PINK='#ff766e'; BLUE='#77dbff'; BLACK='#101713'
BOLD='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; REG='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
fonts={}
def font(size,bold=True):
    key=(size,bold)
    if key not in fonts: fonts[key]=ImageFont.truetype(BOLD if bold else REG,size)
    return fonts[key]
def center(d,x,y,s,size,color=IVORY,stroke=0): d.text((x,y),s,font=font(size),fill=color,anchor='mt',stroke_width=stroke,stroke_fill=INK)
def txt(d,x,y,s,size,color=IVORY):d.text((x,y),s,font=font(size),fill=color)
def rounded(d,xy,r,fill,outline=None,width=1):d.rounded_rectangle(xy,radius=r,fill=fill,outline=outline,width=width)
def ease(x):
    x=min(1,max(0,x));return x*x*(3-2*x)
def lerp(a,b,t):return a+(b-a)*ease(t)
# Each scene uses a distinct illustrated environment; animated actors and board are drawn every frame.
backgrounds=[]
for file in ['scene-hook.png','scene-duel.png','scene-finale.png']:
    img=Image.open(ROOT/file).convert('RGB').resize((W,H)).filter(ImageFilter.GaussianBlur(7))
    dim=Image.new('RGB',(W,H),(7,18,12)); backgrounds.append(Image.blend(img,dim,.69).convert('RGBA'))
BX,BY,S=30,342,60
board=Image.new('RGBA',(W,H)); d=ImageDraw.Draw(board)
rounded(d,(BX-5,BY-5,BX+485,BY+485),8,'#101a13','#9bb294',3)
for r in range(8):
    for c in range(8):d.rectangle((BX+c*S,BY+r*S,BX+(c+1)*S-1,BY+(r+1)*S-1),fill='#d2dabf' if (c+r)%2==0 else '#75965f')
for i,c in enumerate('abcdefgh'):d.text((BX+i*S+4,BY+462),c,font=font(10),fill='#2d452c')
for i in range(8):d.text((BX+4,BY+i*S+3),str(8-i),font=font(10),fill='#2d452c')
def pos(c,r):return BX+(c+.5)*S,BY+(r+.5)*S
chars={'K':'♚','Q':'♛','R':'♜','B':'♝','N':'♞','P':'♟'}
def piece(d,k,c,r,side,scale=1, lift=0):
    x,y=pos(c,r);y+=lift
    d.ellipse((x-18*scale,y+18*scale,x+18*scale,y+24*scale),fill='#466046')
    d.text((x,y-33*scale),chars[k],font=font(int(51*scale)),fill=IVORY if side=='w' else '#233329',anchor='mt',stroke_width=2,stroke_fill='#233329' if side=='w' else '#edf3d8')
def robot(d,x,y,t,mood='smug',scale=1):
    x=int(x);y=int(y+math.sin(t*3)*3);s=scale
    def box(a,b,c,e):return tuple(map(int,(x+a*s,y+b*s,x+c*s,y+e*s)))
    d.line((x+44*s,y+3*s,x+44*s,y-12*s),fill=LIME,width=max(2,int(3*s)))
    d.ellipse(box(39,-18,49,-8),fill=LIME)
    rounded(d,box(2,8,86,71),int(16*s),'#50684c',INK,max(2,int(3*s)))
    rounded(d,box(9,15,79,62),int(11*s),'#15231a')
    if t%4.3 < .16:
        d.line((x+22*s,y+33*s,x+34*s,y+33*s),fill=LIME,width=max(2,int(3*s)));d.line((x+54*s,y+33*s,x+66*s,y+33*s),fill=LIME,width=max(2,int(3*s)))
    else:d.ellipse(box(21,26,33,39),fill=LIME);d.ellipse(box(54,26,66,39),fill=LIME)
    if mood=='shock':d.ellipse(box(39,44,51,57),fill=IVORY)
    else:d.arc(box(34,35,55,56),0,175,fill=IVORY,width=max(2,int(2*s)))
    d.line((x+18*s,y+78*s,x+4*s,y+91*s),fill='#8ba580',width=max(3,int(5*s)))
    d.line((x+70*s,y+78*s,x+84*s,y+(88+math.sin(t*5)*5)*s),fill='#8ba580',width=max(3,int(5*s)))
    rounded(d,box(15,69,74,96),int(9*s),'#374b39',INK,max(2,int(3*s)))
    d.polygon([(x+46*s,y+73*s),(x+37*s,y+85*s),(x+44*s,y+85*s),(x+40*s,y+93*s),(x+54*s,y+80*s),(x+47*s,y+80*s)],fill=LIME)
def card(d,x,y,label,color='#c73536',w=85,h=108):
    rounded(d,(x,y,x+w,y+h),11,IVORY,INK,3);rounded(d,(x+5,y+5,x+w-5,y+h-5),8,color)
    center(d,x+w/2,y+h*.25,label,34,IVORY,1)
def speech(d,lines):
    rounded(d,(24,213,375,299),14,'#eef2df',INK,3)
    for j,line in enumerate(lines):txt(d,39,224+29*j,line,19,INK)
def header(d,tag,lines):
    rounded(d,(0,0,W,185),0,(10,19,13,218))
    txt(d,22,16,'CHESS AI',15,LIME)
    d.text((518,17),tag,font=font(12),fill='#d1dfc7',anchor='rt')
    for i,line in enumerate(lines):center(d,W/2,49+i*45,line,34,IVORY,1)
def caption(d,line,sub=''):
    rounded(d,(20,837,520,910),12,(13,24,17,238),'#73916c',2)
    center(d,270,849,line,22,LIME)
    if sub:center(d,270,882,sub,15,IVORY)
def ring(d,c,r,t,color=LIME):
    x,y=pos(c,r); radius=26+3*math.sin(t*9);d.ellipse((x-radius,y-radius,x+radius,y+radius),outline=color,width=4)
def burst(d,c,r,t,col=PINK):
    x,y=pos(c,r);r1=20+min(t,1)*55
    for i in range(12):
        a=i*math.pi/6+t*2;d.line((x+math.cos(a)*r1,y+math.sin(a)*r1,x+math.cos(a)*(r1+26),y+math.sin(a)*(r1+26)),fill=col,width=4)
    d.ellipse((x-r1,y-r1,x+r1,y+r1),outline=IVORY,width=4)
def common(d):
    piece(d,'K',4,0,'b');piece(d,'K',4,7,'w')
def frame(t):
    scene=0 if t<6.9 else 1 if t<15.4 else 2 if t<24.6 else 3 if t<33.4 else 4
    start=[0,6.9,15.4,24.6,33.4][scene]; u=t-start
    img=backgrounds[[0,1,1,2,2][scene]].copy();d=ImageDraw.Draw(img)
    heads=[['КАКОГО ХУЯ?!','В ШАХМАТАХ ПУШКА!'],['ЛОМАЕМ ПРАВИЛА','ВМЕСТЕ!'],['АТАКА?','ДОСТАНЬ КАРТЫ!'],['МОРСКОЙ ЗАЛП','ПО ШАХМАТНОЙ ДОСКЕ'],['ПОЛНЫЙ ХАОС','БЕЗ ПРАВИЛ']]
    header(d,['01 / ХУК','02 / ТВОЙ ХОД','03 / ЗАЩИТА','04 / ЗАЛП','05 / ПОБЕДА'][scene],heads[scene])
    robot(d,411,209,t,'shock' if scene in (0,3,4) else 'smug',.9)
    speech(d,[['ЭТО ЧТО ЗА ПИЗДЕЦ?!','ПУШКА НА ДОСКЕ!'],['ТЕПЕРЬ ТВОЯ ОЧЕРЕДЬ','ЛОМАТЬ ПРАВИЛА!'],['БЬЁШЬ ФИГУРУ?','ВОТ ТЕБЕ КОЗЫРЬ!'],['ПИЗДЕЦ ЛАДЬЕ!','КОРОЛЯ НЕ ТРОГАЙ.'],['ВСЁ, КРОМЕ КОРОЛЯ!','ВОТ ЭТО ХАОС.']][scene])
    img=Image.alpha_composite(img,board);d=ImageDraw.Draw(img);common(d)
    if scene==0:
        piece(d,'N',1,6,'w');piece(d,'R',2,2,'b');piece(d,'P',5,2,'b');piece(d,'B',6,6,'w')
        card(d,380,374,'+2','#c73f39',70,90)
        # The opening starts with a cannonball racing toward the board.
        if u<2.0:
            x=lerp(-15,pos(2,2)[0],u/2);y=lerp(290,pos(2,2)[1],u/2)
            d.ellipse((x-20,y-20,x+20,y+20),fill='#172f40',outline=BLUE,width=3)
            d.line((x-55,y-18,x-22,y-7),fill=BLUE,width=5)
        elif u<3.0:burst(d,2,2,u-2,BLUE)
        else:ring(d,2,2,t,PINK)
        caption(d,'КАРТЫ. ПУШКА. ПОЛНЫЙ ПИЗДЕЦ.','Но короли всегда в безопасности')
    elif scene==1:
        piece(d,'R',2,2,'b');piece(d,'P',5,2,'b');piece(d,'B',6,6,'w')
        # Player makes two visibly distinct moves with one +2 card.
        card(d,390,360,'+2','#cf3836',75,100)
        if u<2: c,r=1,6
        elif u<3.3: c,r=lerp(1,5,(u-2)/1.3),lerp(6,4,(u-2)/1.3)
        elif u<5: c,r=5,4
        elif u<6.3: c,r=lerp(5,1,(u-5)/1.3),lerp(4,3,(u-5)/1.3)
        else:c,r=1,3
        piece(d,'N',c,r,'w',lift=-math.sin(math.pi*min(1,max(0,(u-2)/1.3)))*18 if 2<u<3.3 else 0)
        ring(d,1 if u<5 else 5,6 if u<5 else 4,t)
        caption(d,'+2 = ДВА ХОДА ПОДРЯД','Фигуры свободно ходят по доске')
    elif scene==2:
        piece(d,'R',2,2,'b');piece(d,'B',6,6,'w')
        # The knight lunges, hits the shield, and recoils to its original square.
        if u < 1.4: reach = 0
        elif u < 2.5: reach = ease((u-1.4)/1.1) * .62
        elif u < 3.2: reach = .62
        elif u < 4.1: reach = .62 * (1 - ease((u-3.2)/.9))
        else: reach = 0
        piece(d,'N',1+reach,3-reach,'w')
        ring(d,2,2,t,PINK)
        if u>1:
            card(d,52,405,'9♠','#273a32',92,120);card(d,390,405,'10♠','#286a92',92,120)
        if u>2.5:
            x,y=pos(2,2);q=31+4*math.sin(t*9);d.ellipse((x-q,y-q,x+q,y+q),fill='#2d83b2aa',outline=BLUE,width=5)
            center(d,x,y-18,'ЩИТ',18,IVORY)
        caption(d,'КАРТА ЗАЩИТЫ СТАРШЕ','АТАКА ОТБИТА: фигуры на месте')
    elif scene==3:
        piece(d,'N',1,3,'w');piece(d,'B',6,6,'w')
        if u<3.3:piece(d,'R',2,2,'b')
        card(d,389,358,'⚓','#177e9c',76,103)
        ring(d,2,2,t,PINK)
        if u<3.3:
            x=lerp(470,pos(2,2)[0],max(0,(u-1.1)/2.2)); y=lerp(738,pos(2,2)[1],max(0,(u-1.1)/2.2))
            d.ellipse((x-17,y-17,x+17,y+17),fill='#253950',outline=BLUE,width=3)
            d.line((x+20,y+17,x+49,y+39),fill=BLUE,width=4)
        elif u<4.6:burst(d,2,2,u-3.3,BLUE)
        caption(d,'ВЫБЕРИ КЛЕТКУ И СТРЕЛЯЙ','Залп проходит без защиты картой')
    else:
        piece(d,'N',1,3,'w');piece(d,'B',6,6,'w')
        # The last opponent piece has gone, but the king stays on the board.
        ring(d,4,0,t,BLUE)
        if u<2.0:burst(d,2,2,u,BLUE)
        if u>2:
            rounded(d,(73,513,467,686),18,'#202d23',LIME,4)
            center(d,270,527,'ПОБЕДА!',35,LIME)
            center(d,270,574,'КОРОЛЬ НА МЕСТЕ.',20,IVORY)
            center(d,270,610,'ВСЕ ОСТАЛЬНЫЕ',18,IVORY)
            center(d,270,638,'ФИГУРЫ ВЗЯТЫ!',20,IVORY)
        caption(d,'ТВОЙ ХОД. ТЕПЕРЬ ТВОИ ПРАВИЛА.','ИГРАЙ В ПОЛНЫЙ ХАОС')
    rounded(d,(30,926,510,932),3,'#415341');rounded(d,(30,926,30+int(480*t/T),932),3,LIME)
    # Instant impact and short camera jolt make the opening land before the narration.
    if scene == 0 and t < .48:
        strength = max(0, 1-t/.48)
        dx = int(math.sin(t*96)*8*strength); dy = int(math.cos(t*81)*6*strength)
        img = img.transform((W,H), Image.Transform.AFFINE, (1,0,dx,0,1,dy), fillcolor='#202b24')
        img = Image.alpha_composite(img, Image.new('RGBA',(W,H),(255,85,55,int(65*strength))))
    return img.convert('RGB')

def music(path):
    rate=24000
    with wave.open(str(path),'wb') as f:
        f.setparams((1,2,rate,0,'NONE','not compressed'));buf=bytearray()
        for i in range(int(rate*T)):
            t=i/rate; fade=max(0,min(1,t/.5,(T-t)/1.4)); beat=math.exp(-((t%.5)/.11)**2)
            bass=[65.41,77.78,87.31,73.42][int(t/2)%4]
            tone=.021*math.sin(2*math.pi*bass*t)+.012*beat*math.sin(2*math.pi*130*t)+.006*math.sin(2*math.pi*(bass*2)*t)
            for hit in (0.05,0.3,2.0,6.9,9,12,15.4,19,24.6,27.9,33.4,35.5):
                dt=t-hit
                if 0<=dt<.18:tone+=.065*math.sin(2*math.pi*(340-360*dt)*dt)*math.exp(-dt*15)
            buf.extend(struct.pack('<h',int(max(-1,min(1,tone*fade))*32767)))
        f.writeframes(buf)

with tempfile.TemporaryDirectory(prefix='chaos-cartoon-') as tmp:
    music_file=Path(tmp)/'music.wav';music(music_file)
    args=[FF,'-y','-hide_banner','-loglevel','error','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','pipe:0']
    for i in range(1,6):args+=['-i',str(ROOT/f'voice-v3-{i}.wav')]
    args+=['-i',str(music_file)]
    starts=[100,6900,15400,24600,33400]
    filters=';'.join(f'[{i+1}:a]adelay={ms}:all=1,volume=1.0[v{i+1}]' for i,ms in enumerate(starts))
    filters+=';[6:a]volume=0.65[m];[v1][v2][v3][v4][v5][m]amix=inputs=6:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]'
    out=ROOT/'full-chaos-uncensored.mp4'
    args+=['-filter_complex',filters,'-map','0:v','-map','[a]','-vf','scale=720:1280:flags=lanczos,format=yuv420p','-c:v','libx264','-preset','veryfast','-crf','20','-threads','2','-c:a','aac','-b:a','128k','-movflags','+faststart','-t',str(T),str(out)]
    proc=subprocess.Popen(args,stdin=subprocess.PIPE)
    try:
        for i in range(round(T*FPS)):proc.stdin.write(frame(i/FPS).tobytes())
    finally:proc.stdin.close()
    if proc.wait()!=0:raise RuntimeError('video encoding failed')
    print('Rendered:',out)
