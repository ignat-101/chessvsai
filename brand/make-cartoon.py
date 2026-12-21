#!/usr/bin/env python3
"""Chess AI animated promo. Pillow + FFmpeg required. Voice: cartoon-voice.mp3."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import math, os, struct, subprocess, tempfile, wave

ROOT=Path(__file__).resolve().parent
FF=os.environ.get('FFMPEG','ffmpeg')
W,H,FPS,SECONDS=540,960,24,30.0
BLACK='#141c18'; DARK='#202b24'; INK='#0e1411'; IVORY='#f4f0e4'; LIME='#c6f35c'; GREEN='#779a57'; PINK='#ff8477'; MUTED='#afbdab'
BOLD='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; REG='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
fonts={}
def ft(n,b=True):
    k=(n,b)
    if k not in fonts: fonts[k]=ImageFont.truetype(BOLD if b else REG,n)
    return fonts[k]
def ease(a):
    a=max(0,min(1,a)); return a*a*(3-2*a)
def mix(a,b,x): return a+(b-a)*ease(x)
def text(draw,xy,s,n,c=IVORY,anchor=None,stroke=0):
    draw.text(xy,s,font=ft(n),fill=c,anchor=anchor,stroke_width=stroke,stroke_fill=INK)
def center(draw,x,y,s,n,c=IVORY,stroke=0): text(draw,(x,y),s,n,c,'mt',stroke)
def rounded(draw,box,r,fill,outline=None,width=1): draw.rounded_rectangle(box,radius=r,fill=fill,outline=outline,width=width)
def speech(draw,box,lines,fill=IVORY,fg=BLACK):
    rounded(draw,box,16,fill,INK,3)
    x1,y1,x2,y2=box
    for i,line in enumerate(lines): text(draw,(x1+14,y1+10+i*26),line,19,fg)
def robot(draw,x,y,t,mood='smug',scale=1):
    # A single character drawn as vectors, animated by the timeline.
    bob=math.sin(t*3)*3; x=int(x);y=int(y+bob); S=scale
    def box(a,b,c,d):return (int(x+a*S),int(y+b*S),int(x+c*S),int(y+d*S))
    draw.line([box(44,2,44,-12)[:2],box(44,-12,44,-12)[:2]],fill=LIME,width=max(2,int(3*S)))
    draw.ellipse(box(39,-18,49,-8),fill=LIME)
    rounded(draw,box(2,8,86,71),int(16*S),'#50684c',INK,max(2,int(3*S)))
    rounded(draw,box(9,15,79,62),int(11*S),'#15231a')
    blink=(t%4.3)<.16
    if blink:
        draw.line((x+22*S,y+35*S,x+34*S,y+35*S),fill=LIME,width=max(2,int(3*S)))
        draw.line((x+55*S,y+35*S,x+67*S,y+35*S),fill=LIME,width=max(2,int(3*S)))
    else:
        draw.ellipse(box(21,26,33,39),fill=LIME);draw.ellipse(box(54,26,66,39),fill=LIME)
    if mood=='shock':draw.ellipse(box(39,45,50,55),fill=IVORY)
    else:draw.arc(box(34,35,55,55),0,175,fill=IVORY,width=max(2,int(2*S)))
    draw.line((x+18*S,y+78*S,x+4*S,y+91*S),fill='#8ba580',width=max(3,int(5*S)))
    draw.line((x+70*S,y+78*S,x+84*S,y+(88+math.sin(t*4)*4)*S),fill='#8ba580',width=max(3,int(5*S)))
    rounded(draw,box(15,69,74,96),int(9*S),'#374b39',INK,max(2,int(3*S)))
    draw.polygon([(x+46*S,y+73*S),(x+37*S,y+85*S),(x+44*S,y+85*S),(x+40*S,y+93*S),(x+54*S,y+80*S),(x+47*S,y+80*S)],fill=LIME)

# Static background and board are built once; every movement below is freshly drawn.
bg=Image.new('RGB',(W,H)); p=bg.load()
for y in range(H):
    v=y/H
    for x in range(W):
        glow=max(0,1-math.hypot((x-430)/650,(y-200)/650))
        p[x,y]=(int(17+12*glow),int(25+18*glow),int(20+12*glow))
b=ImageDraw.Draw(bg)
for i in range(10):
    x=30+i*54;b.line((x,128,x+170,850),fill='#25352b',width=1)
for y in range(160,900,90):b.line((0,y,W,y),fill='#25352b',width=1)
board=Image.new('RGBA',(W,H)); d=ImageDraw.Draw(board)
BX,BY,SQ=30,350,60
rounded(d,(BX-5,BY-5,BX+485,BY+485),8,'#141d16','#7d9673',3)
for row in range(8):
    for col in range(8): d.rectangle((BX+col*SQ,BY+row*SQ,BX+(col+1)*SQ-1,BY+(row+1)*SQ-1),fill='#ced8b8' if (col+row)%2==0 else '#6e925d')
# Coordinate labels help communicate that this is a game board.
for i,ch in enumerate('abcdefgh'): d.text((BX+i*SQ+5,BY+458),ch,font=ft(11),fill='#263f2b')
for i in range(8):d.text((BX+4,BY+i*SQ+3),str(8-i),font=ft(11),fill='#263f2b')
chars={'K':'♚','Q':'♛','R':'♜','B':'♝','N':'♞','P':'♟'}
def pos(col,row):return (BX+col*SQ+SQ/2,BY+row*SQ+SQ/2)
def piece(draw,kind,col,row,side,scale=1,alpha=255,offset=0):
    if alpha<255:
        layer=Image.new('RGBA',(W,H)); piece(ImageDraw.Draw(layer),kind,col,row,side,scale,255,offset); layer.putalpha(layer.getchannel('A').point(lambda a: a*alpha//255)); return layer
    x,y=pos(col,row); y+=offset
    # Bold outlines and shadows keep moving pieces legible against both square colours.
    draw.ellipse((x-19*scale,y+18*scale,x+19*scale,y+25*scale),fill='#486247')
    glyph=chars[kind]; draw.text((x,y-33*scale),glyph,font=ft(int(51*scale)),fill=IVORY if side=='w' else '#29372c',anchor='mt',stroke_width=2,stroke_fill='#25372b' if side=='w' else '#edf3d8')

def title(draw,lines,tag):
    text(draw,(26,20),'CHESS AI',18,LIME)
    text(draw,(514,22),tag,13,MUTED,'rt')
    for i,line in enumerate(lines):center(draw,270,54+i*47,line,38,IVORY,1)

def frame(t):
    im=bg.copy().convert('RGBA'); d=ImageDraw.Draw(im)
    scene=0 if t<3 else 1 if t<6.7 else 2 if t<11.8 else 3 if t<15 else 4 if t<20 else 5 if t<25.1 else 6
    local=t-[0,3,6.7,11.8,15,20,25.1][scene]
    if scene<6:
        titles=[['КАКОГО ХРЕНА?!'],['А ВСЁ НАЧАЛОСЬ...'],['КОНЬ: B6 → B2!'],['ЕЩЁ ОДИН ХОД?!'],['ЖАЛОБА ПРИНЯТА.'],['ВЫБЕРИ УРОВЕНЬ']]
        title(d,titles[scene],f'0{scene+1} / 06')
        robot(d,406,217,t,'shock' if scene==1 else 'smug',.86)
        if scene==0: speech(d,(29,213,365,283),['ЭТО ЧТО ЗА ХОД?!', 'ГДЕ МОЙ СЛОН?!'])
        elif scene==1: speech(d,(29,220,390,277),['...С ПОЧТИ МАТА!'])
        elif scene==2: speech(d,(29,220,338,277),['КОНЬ СЪЕЛ СЛОНА!'])
        elif scene==3: speech(d,(29,220,336,277),['А ТАК МОЖНО?'])
        elif scene==4: speech(d,(29,215,365,287),['ЖАЛУЙСЯ.', 'ХОД НЕ ОТМЕНЮ.'])
        else: speech(d,(29,218,355,277),['НАГЛОСТЬ БОТА'])
        im=Image.alpha_composite(im,board);d=ImageDraw.Draw(im)
        # Setup: both kings stay on the board in every scene.
        for kind,c,r,side in [('K',4,0,'b'),('P',2,1,'b'),('P',5,1,'b'),('K',4,7,'w'),('P',2,6,'w'),('P',5,6,'w'),('R',6,6,'w')]:piece(d,kind,c,r,side)
        if (scene == 0 and local < 1.0) or scene == 1 or (scene == 2 and local < 2.2): piece(d,'B',1,6,'w')
        if scene==0:
            piece(d,'Q',3,2,'w');piece(d,'R',6,0,'b')
            if local < 1.0:
                piece(d,'N',1,2,'b')
                x,y=pos(1,2); r=22+int(local*14);d.ellipse((x-r,y-r,x+r,y+r),outline=LIME,width=5)
                center(d,270,835,'КОНЬ НА B6...',25,IVORY)
            else:
                piece(d,'N',1,6,'b')
                x,y=pos(1,6); elapsed=local-1.0
                if elapsed < .7:
                    for k in range(12):
                        angle=k*math.pi/6+elapsed*2
                        r1=28+elapsed*14; r2=54+elapsed*30
                        d.line((x+math.cos(angle)*r1,y+math.sin(angle)*r1,x+math.cos(angle)*r2,y+math.sin(angle)*r2),fill=PINK if k%2 else LIME,width=4)
                    rr=30+int(elapsed*38);d.ellipse((x-rr,y-rr,x+rr,y+rr),outline=PINK,width=5)
                rounded(d,(BX+60,BY+360,BX+119,BY+419),4,None,PINK,4)
                center(d,270,835,'ДА БЛЯДЬ! МОЙ СЛОН!',25,PINK,1)
        elif scene==1:
            piece(d,'Q',3,mix(5,2,local/.8),'w');piece(d,'N',1,2,'b');piece(d,'R',6,0,'b')
            x,y=pos(4,0); d.ellipse((x-28,y-28,x+28,y+28),outline=PINK,width=4)
            center(d,270,835,'НО БОТ НЕ СДАЁТСЯ.',24,IVORY)
        elif scene==2:
            piece(d,'Q',3,2,'w');piece(d,'R',6,0,'b')
            # Teleport from b6 to b2: the bishop disappears at the destination.
            u=(local-1.0)/1.2
            if u<0:piece(d,'N',1,2,'b')
            elif u<1:
                x,y=pos(1,2);r=int(12+30*ease(u));d.ellipse((x-r,y-r,x+r,y+r),outline=LIME,width=5)
                x,y=pos(1,6);r=int(12+30*ease(u));d.ellipse((x-r,y-r,x+r,y+r),outline=PINK,width=5)
            else: piece(d,'N',1,6,'b')
            if u>=1: rounded(d,(BX+60,BY+360,BX+119,BY+419),4,None,PINK,4);piece(d,'N',1,6,'b')
            center(d,270,835,'B6 → B2: СЛОНА БОЛЬШЕ НЕТ!',20,PINK)
        elif scene==3:
            piece(d,'Q',3,2,'w');piece(d,'N',1,6,'b')
            r=mix(0,2,local/.8) if local<1.2 else mix(2,4,(local-1.2)/.8)
            piece(d,'R',6,r,'b')
            rounded(d,(382,357,492,401),9,INK);center(d,437,365,'×2',24,LIME)
            center(d,270,835,'ДВА ХОДА ПОДРЯД.',24,IVORY)
        elif scene==4:
            piece(d,'Q',3,2,'w');piece(d,'N',1,6,'b');piece(d,'R',6,4,'b')
            rounded(d,(67,513,473,671),16,'#202d23','#c6f35c',3)
            center(d,270,530,'🚩' if False else 'ЖАЛОБА',29,LIME)
            center(d,270,571,'«Так нечестно!»',23,IVORY)
            center(d,270,613,'Бот: «Я предупреждал.»',18,MUTED)
            center(d,270,835,'ХОД НЕ МЕНЯЕТСЯ.',24,IVORY)
        else:
            piece(d,'N',1,6,'b');piece(d,'R',6,4,'b')
            if local < 2.0:
                piece(d,'Q',3,2,'w')
                rounded(d,(58,518,482,659),16,'#202d23','#c6f35c',3)
                center(d,270,530,'ВЫБИРАЙ СВОЙ УРОВЕНЬ',18,MUTED)
                for i,label in enumerate(['1','2','3','4']):
                    x=83+i*95; chosen=min(3,int(local*2))==i
                    rounded(d,(x,568,x+75,631),9,LIME if chosen else '#425640');center(d,x+37,579,label,30,BLACK if chosen else IVORY)
                center(d,270,835,'ЗАЩИЩАЙ КОРОЛЯ.',24,IVORY)
            else:
                u=ease((local-2.0)/.9)
                piece(d,'Q',mix(3,4,u),mix(2,1,u),'w')
                if u >= 1:
                    x,y=pos(4,0); rr=28+int(4*math.sin(t*9));d.ellipse((x-rr,y-rr,x+rr,y+rr),outline=PINK,width=5)
                center(d,270,835,'ШАХ! ТВОЙ ХОД.',25,LIME)
        # Progress strip.
        rounded(d,(30,916,510,922),3,'#415341');rounded(d,(30,916,30+int(480*t/SECONDS),922),3,LIME)
    else:
        title(d,['ТВОЙ ХОД.','ЕГО ПРАВИЛА.'],'ФИНАЛ')
        robot(d,165,185,t,'smug',2.35)
        rounded(d,(48,487,492,742),22,'#273a2b','#8aa17e',4)
        center(d,270,515,'♞',140,IVORY,2)
        center(d,270,692,'ШАХ И МАТ?',28,LIME)
        rounded(d,(40,792,500,858),11,LIME)
        center(d,270,805,'ИГРАЙ В CHESS AI',24,BLACK)
        center(d,270,882,'t.me/chessagainstai',18,IVORY)
    # Short screen shake, flash and impact streaks accompany impossible moves.
    for impact in (1.0, 8.9, 12.6, 13.8):
        dt=t-impact
        if 0 <= dt < .30:
            strength=(1-dt/.30)
            dx=int(math.sin(t*93)*9*strength); dy=int(math.cos(t*81)*7*strength)
            im=im.transform((W,H), Image.Transform.AFFINE, (1,0,dx,0,1,dy), fillcolor='#202b24')
            flash=Image.new('RGBA',(W,H),(255,92,80,int(65*strength)))
            im=Image.alpha_composite(im,flash)
            dd=ImageDraw.Draw(im)
            for k in range(8):
                ang=k*math.pi/4+t; r=30+dt*150
                x,y=pos(1,6) if impact<10 else pos(6,4)
                dd.line((x+math.cos(ang)*r,y+math.sin(ang)*r,x+math.cos(ang)*(r+26),y+math.sin(ang)*(r+26)),fill=IVORY,width=3)
    return im.convert('RGB')

def audio(path):
    rate=24000
    with wave.open(str(path),'wb') as f:
        f.setparams((1,2,rate,0,'NONE','not compressed'));buf=bytearray()
        for i in range(int(rate*SECONDS)):
            t=i/rate;fade=max(0,min(1,t/.5,(SECONDS-t)/1.2)); beat=math.exp(-((t%0.5)/.09)**2)
            tone=.027*math.sin(2*math.pi*65.4*t)+.012*math.sin(2*math.pi*98*t)+.012*beat*math.sin(2*math.pi*130*t)
            for hit in (0.08,1.0,6.7,8.9,11.8,12.6,13.8,15.0,20.0,25.1):
                dt=t-hit
                if 0<=dt<.16: tone+=.055*math.sin(2*math.pi*(380-400*dt)*dt)*math.exp(-dt*16)
            buf.extend(struct.pack('<h',int(max(-1,min(1,tone*fade))*32767)))
        f.writeframes(buf)

with tempfile.TemporaryDirectory(prefix='chess-cartoon-') as tmp:
    music=Path(tmp)/'music.wav';audio(music)
    cmd=[FF,'-y','-hide_banner','-loglevel','error','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','pipe:0','-i',str(ROOT/'cartoon-voice-v2.mp3'),'-i',str(music),'-filter_complex','[1:a]adelay=250|250[voice];[2:a]volume=0.9[music];[voice][music]amix=inputs=2:duration=longest:dropout_transition=0,alimiter=limit=0.95[a]','-map','0:v','-map','[a]','-vf','scale=720:1280:flags=lanczos,format=yuv420p','-c:v','libx264','-preset','veryfast','-crf','20','-threads','2','-c:a','aac','-b:a','128k','-movflags','+faststart','-t',str(SECONDS),str(ROOT/'chess-ai-cartoon.mp4')]
    proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
    try:
        for i in range(round(SECONDS*FPS)): proc.stdin.write(frame(i/FPS).tobytes())
    finally: proc.stdin.close()
    if proc.wait()!=0: raise RuntimeError('FFmpeg failed')
