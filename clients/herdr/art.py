"""Herdr 사무실이 쓰는 그림을 콘솔 앱의 코지 원화에서 만든다. install.sh 가 부른다. (Pillow 필요)

python3 art.py <원화 cozy 폴더> <Herdr mods 폴더>
"""
import random
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

R=Path(sys.argv[1]); MODS=Path(sys.argv[2]); O=MODS/'office/art'; FACES=MODS/'idaeri/faces'; S=(250,300)

def ch(n,p): return Image.open(R/f'characters/agent-{n}{p}.png').convert('RGBA').resize(S,Image.LANCZOS)
def up(im,d):
    o=Image.new('RGBA',im.size); o.paste(im,(0,-d)); return o
def frames(fr,name):
    for i,f in enumerate(fr): f.save(O/f'{name}-{i}.png')
def character(n):
    for name,p in dict(stand='',sofa='-sitting',drink='-drinking',read='-reading',water='-tending',papers='-carryingpapers',write='-writing').items(): ch(n,p).save(O/f'{n}-{name}.png')
    a,b=ch(n,'-walk-side'),ch(n,'-walk-side-idle')
    frames([up(a,5),b],f'{n}-right'); frames([up(ImageOps.mirror(a),5),ImageOps.mirror(b)],f'{n}-left')
    a,b=ch(n,'-walk-up'),ch(n,'-walk-up-idle'); frames([up(a,5),b,up(ImageOps.mirror(a),5),b],f'{n}-up')
    a,b=ch(n,'-walk'),ch(n,''); frames([up(a,5),b,up(ImageOps.mirror(a),5),b],f'{n}-down')
    s=ch(n,'-sit-back'); t=s.copy(); cut=int(S[1]*.6); t.paste(Image.new('RGBA',(S[0],cut)),(0,0)); top=s.crop((0,0,S[0],cut)); t2=t.copy(); t2.paste(top.crop((0,0,S[0],cut)).resize((S[0],cut+4)),(0,-4))
    l=top.rotate(1.6,center=(S[0]/2,cut),resample=Image.BICUBIC); r=top.rotate(-1.6,center=(S[0]/2,cut),resample=Image.BICUBIC)
    tl,tr=t.copy(),t.copy(); tl.paste(l,(0,0)); tr.paste(r,(0,0))
    frames([s,tl,t2,tr],f'{n}-type')
def room():
    Image.open(R/'rooms/quality-shell.png').convert('RGB').save(O/'room.jpg',quality=88)
    for f,h in (('sofa',330),('coffee-station',420),('door-closed',390),('door-open',390)):
        a=Image.open(R/f'furniture-3d/{f}.png').convert('RGBA'); a=a.crop(a.getbbox()); a=a.resize((int(a.width*h/a.height),h),Image.LANCZOS); a.save(O/f'{f}.png')
    a=Image.open(R/'furniture-3d/workstation.png').convert('RGBA'); a=a.crop(a.getbbox()); h=370; k=h/a.height; a=a.resize((int(a.width*k),h),Image.LANCZOS); a.save(O/'desk.png')
    # 화면 네 귀퉁이 (목업에서 읽은 비율)
    W=a.width; q=lambda x,y:(x*W/236.5,y*h/185)
    tl,tr,br,bl=q(78,19),q(159,6),q(159,43),q(78,55)
    pt=lambda u,v:tuple((tl[i]*(1-u)+tr[i]*u)*(1-v)+(bl[i]*(1-u)+br[i]*u)*v for i in (0,1))
    random.seed(4); lines=[(random.choice([.06,.14,.22]),random.uniform(.25,.65),random.choice(['#7fe0b0','#8ec7ff','#ffd479','#f29bb5'])) for _ in range(12)]
    fr=[]
    for s in range(0,12,3):
        b=a.copy(); d=ImageDraw.Draw(b); d.polygon([pt(0,0),pt(1,0),pt(1,1),pt(0,1)],fill='#1d2b3a')
        for i in range(6):
            x,w,c=lines[(i+s)%12]; v=.12+i*.145
            if i==5: w*=.5
            d.line([pt(x,v),pt(min(.94,x+w),v)],fill=c,width=6)
        fr.append(b)
    frames(fr,'desk-on')
# 256색으로 줄여 용량을 3분의 1로 만든다.
def shrink(path): Image.open(path).convert('RGBA').quantize(256,method=Image.Quantize.FASTOCTREE).save(path,optimize=True)
def face(name): Image.open(R/f'characters/{name}.png').convert('RGBA').resize((200,240),Image.LANCZOS).save(FACES/f'{name}.png')

if __name__=='__main__':
    O.mkdir(parents=True,exist_ok=True); FACES.mkdir(parents=True,exist_ok=True)
    room()
    with ProcessPoolExecutor() as pool:
        list(pool.map(character,range(20)))
        list(pool.map(shrink,O.glob('*.png')))
        list(pool.map(face,[f'{who}{pose}' for who in [*(f'agent-{n}' for n in range(20)),'mechanic'] for pose in ('','-drinking','-writing')]))
