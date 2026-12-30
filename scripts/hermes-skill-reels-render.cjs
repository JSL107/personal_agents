// 스킬쟁이 릴스 렌더러: 타임라인 JSON 한 개를 1080x1920 mp4 로 그린다.
// 사용: node hermes-skill-reels-render.cjs <timeline.json> <출력 mp4>
// 캐릭터 점프 동작(발 바닥 고정, 엉덩이 선 y=848 기준 몸 변형, 웅크림 → 공중 발 오므림 → 착지 반동)은
// ~/Desktop/skill-jaengyi-character/tools/render-parts.cjs 에서 사용자가 확정한 것을 그대로 옮겼다. 바꾸지 않는다.
// 말하는 동안에는 손짓 포즈(point·wave·think) 위에 talk-* 의 입 부분만 합성해 손짓하며 말하게 한다
// (포즈 이미지들의 얼굴 위치가 같아 이음매가 보이지 않는다, 2026-11-04 확인).
// 입 모양은 프레임별 문자열(c/h/o), 끄덕임은 프레임별 음성 크기(0~9)를 따른다.
// 점프 위에 덧붙인 움직임(그림 없이 코드로): 첫 장면 걸어 들어오기, 꼭지 전환 때 한 바퀴 돌기,
// 고개 갸웃(event.cock), 포인트 카드가 뜰 때 카드 쪽으로 늘어나며 기울기.
// 프레임은 디스크에 쓰지 않고 PNG 를 ffmpeg stdin 으로 바로 흘린다.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// hermes 는 ~/.hermes/scripts 복사본을 실행하므로 레포 node_modules 의 puppeteer 를 절대경로로도 찾는다.
const REPO_PUPPETEER = path.join(process.env.HOME || '', 'Desktop/backend/기타/personal_agents/node_modules/puppeteer');
const puppeteer = (() => {
  try {
    return require('puppeteer');
  } catch {
    return require(REPO_PUPPETEER);
  }
})();

const W = 1080;
const H = 1920;
const GESTURE_BODIES = ['body-point', 'body-wave', 'body-think', 'body-point-up', 'body-explain', 'body-together', 'body-laptop'];
const NAMES = ['body-idle', ...GESTURE_BODIES, 'body-surprise', 'body-thumbsup', 'talk-closed', 'talk-half', 'talk-open', 'blink', 'foot-left', 'foot-right'];

// 자막·제목은 뉴스에서 온 텍스트로 만들어진다. </script> 가 섞여도 스크립트 태그를 닫지 못하게 < 와 줄 구분 문자를 이스케이프한다(PR #966 리뷰).
function safeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function html(timeline) {
  return `<!doctype html><body style="margin:0"><canvas id="c" width="${W}" height="${H}"></canvas><script>
  const W=${W}, H=${H}, T=${safeJson(timeline)}, imgs={}, talking={}, GESTURE_BODIES=${JSON.stringify(GESTURE_BODIES)};
  const FONT='"Apple SD Gothic Neo", sans-serif';
  const MOUTH={c:'talk-closed', h:'talk-half', o:'talk-open'};

  // 손짓 포즈 + 입 합성본을 미리 만든다. 입 영역은 rig2 를 만들 때 쓴 타원(505,575 r85x70)과 같다.
  function withMouth(body, mouth){
    const out=document.createElement('canvas'); out.width=out.height=1024;
    const o=out.getContext('2d'); o.drawImage(body,0,0);
    const m=document.createElement('canvas'); m.width=m.height=1024;
    const g=m.getContext('2d'); g.drawImage(mouth,0,0);
    g.globalCompositeOperation='destination-in';
    g.setTransform(1,0,0,70/85,0,575*(1-70/85));
    const grad=g.createRadialGradient(505,575,0,505,575,85);
    grad.addColorStop(0,'rgba(0,0,0,1)'); grad.addColorStop(0.82,'rgba(0,0,0,1)'); grad.addColorStop(1,'rgba(0,0,0,0)');
    g.fillStyle=grad; g.fillRect(0,0,1024,1024);
    o.drawImage(m,0,0);
    return out;
  }
  window.hasImage=(k)=>!!imgs[k];
  window.load=async(d)=>{
    // 못 읽은 그림은 비워 두고 넘어간다. onerror 가 없으면 Promise 가 안 끝나 렌더 타임아웃까지 멈춘다. 원문 미디어(hook-image)가
    // 깨졌으면 글씨 첫 화면으로 그리고, 새싹 그림이 깨졌으면 drawImage 에서 바로 실패해 드러난다.
    await Promise.all(Object.entries(d).map(([k,v])=>new Promise(r=>{const i=new Image(); i.onload=()=>{imgs[k]=i;r();}; i.onerror=()=>r(); i.src=v;})));
    for(const [mark,name] of Object.entries(MOUTH)){
      talking['body-idle'+mark]=imgs[name];
      for(const body of GESTURE_BODIES) talking[body+mark]=withMouth(imgs[body], imgs[name]);
    }
  };

  // render-parts.cjs 와 같은 점프 단계: 웅크림(0~0.1) → 공중(0.1~0.42) → 착지 반동
  const PRE=0.10, AIR=0.32;
  function motion(dt, power){
    if(power<=0){ return {jump:0, tuck:0, squash:-0.06*Math.exp(-dt*9)*Math.cos(dt*22)}; }
    if(dt<PRE){ const k=Math.sin(dt/PRE*Math.PI/2); return {jump:0, tuck:0, squash:-0.11*k*Math.min(1,power)}; }
    if(dt<PRE+AIR){ const u=(dt-PRE)/AIR; const h=Math.sin(u*Math.PI);
      return {jump:power*85*h, tuck:16*power*h, squash:0.07*Math.cos(u*Math.PI)*Math.min(1,power)}; }
    const l=dt-PRE-AIR; return {jump:0, tuck:0, squash:-0.12*Math.min(1,power)*Math.exp(-l*10)*Math.cos(l*20)};
  }

  function greedy(c, text, maxWidth){
    const lines=[]; let line='';
    for(const word of text.split(' ')){
      const next=line?line+' '+word:word;
      if(c.measureText(next).width>maxWidth && line){ lines.push(line); line=word; } else { line=next; }
    }
    if(line) lines.push(line);
    return lines;
  }
  // 두 줄이면 가장 긴 줄이 가장 짧아지는 곳에서 끊는다("될까요?" 한 단어만 넘어가는 것 방지).
  function balanced(c, text, maxWidth){
    if(c.measureText(text).width<=maxWidth) return [text];
    const words=text.split(' '); let best=null;
    for(let i=1;i<words.length;i++){
      const a=words.slice(0,i).join(' '), b=words.slice(i).join(' ');
      const width=Math.max(c.measureText(a).width, c.measureText(b).width);
      if(width<=maxWidth && (!best || width<best.width)) best={lines:[a,b], width};
    }
    return best?best.lines:greedy(c,text,maxWidth);
  }
  function roundRect(c,x,y,w,h,r){ c.beginPath(); c.moveTo(x+r,y); c.arcTo(x+w,y,x+w,y+h,r); c.arcTo(x+w,y+h,x,y+h,r); c.arcTo(x,y+h,x,y,r); c.arcTo(x,y,x+w,y,r); c.closePath(); }
  const ease=(u)=>1-Math.pow(1-Math.min(1,Math.max(0,u)),3);
  function shadow(c,on){ if(on){ c.shadowColor='rgba(138,74,16,0.12)'; c.shadowBlur=26; c.shadowOffsetY=6; } else { c.shadowColor='transparent'; } }

  // 지금 시각의 화면 구간(꼭지·정리). 구간이 바뀌면 헤더가 0.25초 동안 옆에서 밀려 들어온다.
  const sectionAt=(t)=>T.sections.filter(s=>s.start<=t).at(-1)||T.sections[0];

  // 상단 제목 카드 + 출처. 높이를 돌려줘 포인트 카드가 그 아래에서 시작하게 한다.
  // 위끝 y=280: 화면 위쪽 약 14%(269px)는 앱 UI 가 덮는다(2026-11-05 조사, 광고 안전 영역 기준).
  function drawHeader(c,t){
    const S=sectionAt(t), u=S.start>0?ease((t-S.start)/0.25):1, dx=(1-u)*80;
    c.font='900 60px '+FONT; const lines=balanced(c,S.headline,920-96).slice(0,2);
    const x=80+dx, y=280, w=920, chip=!!S.subject, h=118+lines.length*72+(chip?58:0);   // 맨 아래 줄은 대상 이름(검색해서 찾을 수 있게 꼭지 내내 보인다)
    c.save(); c.globalAlpha=u; shadow(c,true); c.fillStyle='#FFFFFF'; roundRect(c,x,y,w,h,40); c.fill(); shadow(c,false);
    c.font='800 34px '+FONT; const badgeW=c.measureText(S.badge).width+48;
    c.fillStyle='#FB8826'; roundRect(c,x+44,y+34,badgeW,56,28); c.fill();
    c.fillStyle='#FFFFFF'; c.textBaseline='middle'; c.textAlign='left'; c.fillText(S.badge,x+68,y+63);
    if(S.source){ c.font='600 28px '+FONT; c.fillStyle='#9A6B45'; c.textAlign='right'; c.fillText('출처: '+S.source, x+w-44, y+63); }
    c.fillStyle='#3F2613'; c.font='900 60px '+FONT; c.textAlign='left'; c.textBaseline='alphabetic';
    lines.forEach((line,i)=>c.fillText(line,x+44,y+160+i*72));
    // 대상 이름은 위 날짜 배지와 같은 모양의 연한 배지로 카드 안에 둔다(맨 글자만 두면 카드 밖에 뜬 것처럼 보였다).
    if(chip){
      c.font='800 32px '+FONT; const chipW=c.measureText(S.subject).width+44, chipY=y+160+(lines.length-1)*72+22;
      c.fillStyle='#FDE3C8'; roundRect(c,x+44,chipY,chipW,50,25); c.fill();
      c.fillStyle='#B85A12'; c.textBaseline='middle'; c.fillText(S.subject, x+66, chipY+26); c.textBaseline='alphabetic';
    }
    c.restore();
    return y+h;
  }

  // 「오늘의 한 줄」: 꼭지마다 분야 라벨 + 한 줄. 릴스 정리 구간과 스토리가 같은 카드를 쓴다.
  function drawSummary(c,p,x,y){
    c.font='900 52px '+FONT;
    const rows=p.items.map(item=>({label:item.label, lines:balanced(c,item.text,920-210).slice(0,2)}));
    const h=104+rows.reduce((sum,row)=>sum+row.lines.length*64+24,0);
    shadow(c,true); c.fillStyle='#FB8826'; roundRect(c,x,y,920,h,36); c.fill(); shadow(c,false);
    c.fillStyle='#FFF4E6'; c.font='800 32px '+FONT; c.textAlign='left'; c.textBaseline='alphabetic'; c.fillText('오늘의 한 줄',x+44,y+62);
    let rowY=y+104;
    rows.forEach((row)=>{
      c.font='800 30px '+FONT; const labelW=c.measureText(row.label).width+36;
      c.fillStyle='#FFFFFF'; roundRect(c,x+44,rowY,labelW,46,23); c.fill();
      c.fillStyle='#E06E10'; c.textBaseline='middle'; c.fillText(row.label,x+62,rowY+24);
      c.fillStyle='#FFFFFF'; c.font='900 52px '+FONT; c.textBaseline='alphabetic';
      row.lines.forEach((line,i)=>c.fillText(line,x+44+labelW+24,rowY+40+i*64));
      rowY+=row.lines.length*64+24;
    });
    return h;
  }

  // 포인트 카드: 가장 최근 한 장만 보인다. 지난 숫자 카드가 새 자막과 함께 남아 있으면 무엇의 숫자인지 헷갈렸다
  // (2026-11-04 리뷰). number 는 숫자를 크게, bridge 는 꼭지 전환 안내, summary2 는 「오늘의 한 줄」.
  // 번호는 꼭지마다 1부터(p.number). 번호가 없는 카드는 번호 원을 그리지 않는다.
  function drawPoints(c,t,top){
    const p=T.points.filter(p=>p.start<=t).at(-1);
    if(!p) return;
    const u=ease((t-p.start)/0.25), dx=(1-u)*80, y=top+36;
    c.save(); c.globalAlpha=u;
    if(p.kind==='summary2'){
      drawSummary(c,p,80+dx,y);
    } else {
      const big=p.kind==='number', numbered=p.number!=null, textX=80+dx+(numbered?118:44);
      c.font=(big?'900 64px ':'800 44px ')+FONT; const lines=balanced(c,p.text,920-(numbered?170:96)).slice(0,2);
      const lineH=big?76:56, h=56+lines.length*lineH;
      shadow(c,true); c.fillStyle='#FFFFFF'; roundRect(c,80+dx,y,920,h,30); c.fill(); shadow(c,false);
      if(numbered){
        c.fillStyle='#FDE3C8'; c.beginPath(); c.arc(80+dx+62,y+h/2,30,0,Math.PI*2); c.fill();
        c.fillStyle='#E06E10'; c.font='900 34px '+FONT; c.textAlign='center'; c.textBaseline='middle'; c.fillText(String(p.number),80+dx+62,y+h/2+2);
      }
      c.fillStyle=big?'#E06E10':'#3F2613'; c.font=(big?'900 64px ':'800 44px ')+FONT; c.textAlign='left'; c.textBaseline='middle';
      lines.forEach((line,i)=>c.fillText(line,textX,y+28+lineH/2+i*lineH));
    }
    c.restore();
  }

  // 표지 구간: 두 꼭지 제목을 큰 글씨 두 줄로. 피드는 가운데 1:1(y 420~1500), 프로필 격자는 3:4 로 잘리므로 그 안에 둔다.
  function drawCover(c){
    c.fillStyle='#FDF5E7'; c.fillRect(0,0,W,H);
    c.font='800 40px '+FONT; c.textAlign='center'; c.textBaseline='alphabetic';
    c.fillStyle='#FB8826'; c.fillText(T.cover.label,W/2,560);  // 한 꼭지만 나간 날은 그 분야만
    c.font='900 84px '+FONT;
    T.cover.lines.forEach((line,i)=>{
      const rows=balanced(c,line,940).slice(0,2);
      rows.forEach((row,j)=>{ c.fillStyle=i===0?'#3F2613':'#E06E10'; c.fillText(row,W/2,700+i*190+j*96); });
    });
    const k=0.42; c.save(); c.translate(W/2,1500); c.scale(k,k); c.drawImage(imgs['body-idle'],-512,-905); c.restore();
  }

  // 스토리: 날짜 배지 + 「오늘의 한 줄」 + 릴스로 보내는 안내. 링크 스티커는 API 로 못 붙인다(2026-11-05 Meta 문서).
  function drawStoryTop(c){
    const S=T.sections[0];
    c.font='800 40px '+FONT; const badgeW=c.measureText(S.badge).width+56;
    c.fillStyle='#FB8826'; roundRect(c,(W-badgeW)/2,300,badgeW,66,33); c.fill();
    c.fillStyle='#FFFFFF'; c.textAlign='center'; c.textBaseline='middle'; c.fillText(S.badge,W/2,334);
    const h=drawSummary(c,T.points[0],80,420);
    c.font='800 46px '+FONT; c.fillStyle='#3F2613'; c.textAlign='center'; c.textBaseline='alphabetic';
    c.fillText('프로필에서 오늘 릴스 보기',W/2,420+h+110);
  }

  // hook_frame=big_text: 첫 hook.until 초 동안 제목 카드·포인트·자막 대신 첫 줄만 크게(2026-11-23 시안 A).
  // 대상 이름은 위 배지로 둔다. 마지막 줄을 주황으로 해 끝말(질문·결과)에 눈이 가게 한다.
  function drawHook(c,t){
    const cx=W/2;
    if(T.hook.style==='bold') return drawBoldHook(c);
    if(imgs['hook-image']) return drawVisualHook(c,t);
    if(T.hook.subject){
      c.font='800 40px '+FONT; const w=c.measureText(T.hook.subject).width+56;
      c.fillStyle='#FDE3C8'; roundRect(c,cx-w/2,360,w,64,32); c.fill();
      c.fillStyle='#B85A12'; c.textAlign='center'; c.textBaseline='middle'; c.fillText(T.hook.subject,cx,394);
    }
    c.font='900 116px '+FONT; c.textAlign='center'; c.textBaseline='alphabetic';
    const lines=greedy(c,T.hook.text,940).slice(0,3);
    lines.forEach((line,i)=>{
      const y=600+i*150;
      c.lineJoin='round'; c.lineWidth=22; c.strokeStyle='#FFFFFF'; c.strokeText(line,cx,y);
      c.fillStyle=i===lines.length-1&&lines.length>1?'#E06E10':'#3F2613'; c.fillText(line,cx,y);
    });
  }

  // 원문 미디어가 있으면(hook.image) 첫 줄을 조금 줄여 위에 두고, 그 아래를 미디어로 채운다. 매 편 같은 크림색 화면이라
  // 피드에서 넘겨진다는 진단(2026-12-14)에 따라 0초 프레임부터 편마다 다른 그림이 보이게 한다. 새싹은 오른쪽 아래에 작게(draw 참고).
  const VISUAL_BOTTOM=1420;
  function drawVisualHook(c,t){
    const cx=W/2, img=imgs['hook-image'];
    let y=300;
    if(T.hook.subject){
      c.font='800 40px '+FONT; const w=c.measureText(T.hook.subject).width+56;
      c.fillStyle='#FDE3C8'; roundRect(c,cx-w/2,y,w,64,32); c.fill();
      c.fillStyle='#B85A12'; c.textAlign='center'; c.textBaseline='middle'; c.fillText(T.hook.subject,cx,y+34);
      y+=64;
    }
    c.font='900 92px '+FONT; c.textAlign='center'; c.textBaseline='alphabetic';
    const lines=greedy(c,T.hook.text,960).slice(0,3);
    lines.forEach((line,i)=>{
      const ly=y+110+i*112;
      c.lineJoin='round'; c.lineWidth=18; c.strokeStyle='#FFFFFF'; c.strokeText(line,cx,ly);
      c.fillStyle=i===lines.length-1&&lines.length>1?'#E06E10':'#3F2613'; c.fillText(line,cx,ly);
    });
    const top=y+110+(lines.length-1)*112+60;
    // 화면 폭에 맞추되 남은 높이를 넘지 않게 줄인다(잘라 내지 않는다 — 4분할 생성 이미지 같은 건 잘리면 뜻이 없다).
    const scale=Math.min(W/img.width,(VISUAL_BOTTOM-top)/img.height), w=img.width*scale, h=img.height*scale;
    const zoom=1+0.05*Math.min(1,t/T.hook.until);   // 정지 화면이 멈춰 보이지 않게 천천히 다가간다
    c.save(); c.beginPath(); c.rect(cx-w/2,top,w,h); c.clip();
    c.translate(cx,top+h/2); c.scale(zoom,zoom); c.drawImage(img,-w/2,-h/2,w,h); c.restore();
  }

  // hook_frame=bold: 진한 바탕(날짜로 고른 색)에 핵심 숫자 또는 첫 꼭지 제목을 크게, 첫 줄은 아래 자막으로(2026-12-30 시안).
  // 매일 같은 크림색 화면이 피드에서 넘겨진다는 가설을 외부 이미지 없이 시험한다. 새싹은 오른쪽 아래에 작게(draw 참고).
  const BOLD_TONES=[['#1D2B64','#0B0F2A','#FFD54A'],['#0F7B5F','#064233','#B8FFDF'],['#E0532F','#8F2412','#FFF3C4'],['#5B3CC4','#2A1670','#D9CCFF']];
  // 큰 글씨를 maxLines 줄 안에 다 넣는 가장 큰 크기. 줄이 넘치면 자르지 않고 글씨를 줄인다(잘리면 끝말이 사라진다).
  function fitLines(c,text,size,maxWidth,maxLines,weight=900,min=90){
    for(;;size-=(size>120?10:4)){
      c.font=weight+' '+size+'px '+FONT;
      const lines=greedy(c,text,maxWidth);
      if(size<=min || (lines.length<=maxLines && lines.every(l=>c.measureText(l).width<=maxWidth))) return {size,lines};
    }
  }
  // 글씨는 모두 y=1248 위에 둔다. 인스타 하단 UI(계정 이름·설명)가 덮을 수 있는 아래 35%(광고 기준)에 들면 첫 줄이 가려져
  // big_text 와의 비교가 기운다(2026-12-30 시험 영상). 배지 300~376, 큰 글씨 430~1030, 자막 1070~1230.
  function drawBoldHook(c){
    const [top,bottom,accent]=BOLD_TONES[T.hook.tone%BOLD_TONES.length], X=90, MAXW=W-2*X;
    const g=c.createLinearGradient(0,0,W*0.45,H); g.addColorStop(0,top); g.addColorStop(1,bottom);
    c.fillStyle=g; c.fillRect(0,0,W,H);
    c.textAlign='left'; c.textBaseline='alphabetic';
    if(T.hook.subject){
      c.font='800 46px '+FONT; const w=c.measureText(T.hook.subject).width+60;
      c.fillStyle='rgba(255,255,255,0.18)'; roundRect(c,X,300,w,76,38); c.fill();
      c.fillStyle='#FFFFFF'; c.textBaseline='middle'; c.fillText(T.hook.subject,X+30,340); c.textBaseline='alphabetic';
    }
    // 숫자는 한 줄로 크게, 숫자가 없어 제목을 쓰는 날은 세 줄까지 접는다. 넘치면 글씨를 줄인다(자르지 않는다).
    const number=T.hook.number;   // 숫자만 있는 카드는 small 이 비므로 small 로 판단하지 않는다(PR #1192 리뷰)
    const {size,lines:bigLines}=fitLines(c,T.hook.big,number?340:190,MAXW,number?1:3);
    let y=430+size*0.85;
    c.fillStyle=accent;
    bigLines.forEach((line,i)=>{ c.fillText(line,X,y); if(i<bigLines.length-1) y+=size*1.05; });
    if(T.hook.small){
      const small=fitLines(c,T.hook.small,110,MAXW,2,800,60); c.fillStyle='#FFFFFF';
      small.lines.forEach((line,i)=>c.fillText(line,X,y+150+i*130));
    }
    // 첫 줄은 새싹(머리 끝 약 y=1365) 위에 전체 폭 두 줄 자막으로.
    const {lines:caption}=fitLines(c,T.hook.text,64,MAXW,2,800,40);
    caption.forEach((line,i)=>{
      const ly=1214-(caption.length-1-i)*84;
      c.lineJoin='round'; c.lineWidth=14; c.strokeStyle='rgba(0,0,0,0.35)'; c.strokeText(line,X,ly);
      c.fillStyle='#FFFFFF'; c.fillText(line,X,ly);
    });
  }

  function drawSubtitle(c,t){
    const sub=T.subtitles.find(s=>s.start<=t && t<s.end);
    if(!sub) return;
    c.font='900 60px '+FONT; c.textAlign='center'; c.textBaseline='alphabetic';
    const lines=balanced(c,sub.text,940).slice(0,3);
    const top=1020-(lines.length-1)*38;
    lines.forEach((line,i)=>{
      const y=top+i*76;
      c.lineJoin='round'; c.lineWidth=14; c.strokeStyle='#FFFFFF'; c.strokeText(line,W/2,y);
      c.fillStyle='#3F2613'; c.fillText(line,W/2,y);
    });
  }

  // 0 → 1 로 올라 hold 동안 머문 뒤 0 으로 돌아오는 곡선(갸웃·카드 쪽 기울기).
  const envelope=(dt,rise,hold,fall)=>dt<0?0:dt<rise?ease(dt/rise):dt<rise+hold?1:1-ease((dt-rise-hold)/fall);
  // 첫 장면: 화면 오른쪽 밖에서 걸어 들어온다. 걸음마다 한 발씩 들리고 몸이 살짝 튄다.
  const STEPS=4;
  // 스토리는 정지 화면이라 새 움직임을 모두 끈다(아래 셋은 지금 타임라인 구조로도 꺼지지만 명시한다).
  const FX=T.mode!=='story';
  function walk(t){
    const WALK=FX?T.walk_in||0:0;
    if(t>=WALK) return {x:0, bob:0, lean:0, lift:[0,0]};
    const u=t/WALK, phase=u*STEPS, i=Math.floor(phase), s=Math.sin((phase-i)*Math.PI);
    return {x:(1-ease(u))*W*0.7, bob:s*10, lean:-4*(1-u), lift:i%2?[0,s*22]:[s*22,0]};
  }
  // 꼭지가 바뀌는 순간 종이 인형처럼 한 바퀴 돈다(가로 폭이 1 → -1 → 1).
  const TURN=0.5;
  const spin=(t)=>{ const s=FX&&T.sections.find(s=>s.start>0 && t>=s.start && t<s.start+TURN); return s?Math.cos((t-s.start)/TURN*2*Math.PI):1; };
  // 숫자·포인트 카드가 뜨면 손짓이 바뀐 뒤(반응 줄은 반응이 끝난 뒤) 0.4초에 1.5초 동안 카드 쪽(위)으로 늘어나며 기운다.
  // 포즈 전환과 같은 순간에 기울면 전환에 묻혀 안 보였다(11-07 실측). 카드가 겹치면 큰 쪽을 써서 끊기지 않게 한다.
  // shortcut: 갸웃(cock) 줄에 카드가 뜨면 두 기울기가 더해진다(11-09 기준 카드 줄 13개 중 0개). 생기면 갸웃이 끝난 뒤로 미룬다.
  const cardLean=(t)=>FX?Math.max(0,...T.points.filter(p=>p.kind==='point'||p.kind==='number').map(p=>{
    const r=T.events.find(e=>!e.talk && e.start===p.start); return envelope(t-(r?r.end:p.start)-0.4,0.3,0.8,0.4); })):0;

  const level=(f)=>{ let sum=0, n=0; for(let i=f-2;i<=f+2;i++){ if(T.energy[i]!==undefined){ sum+=+T.energy[i]; n++; } } return n?sum/n/9:0; };

  window.draw=(f)=>{
    const t=f/T.fps;
    const c=document.getElementById('c').getContext('2d');
    if(T.cover && t>=T.cover.start){ drawCover(c); return; }
    c.fillStyle='#FDF5E7'; c.fillRect(0,0,W,H);
    const hook=FX&&T.hook&&t<T.hook.until;
    if(T.mode==='story') drawStoryTop(c); else if(hook) drawHook(c,t); else drawPoints(c,t,drawHeader(c,t));
    const visual=hook&&(T.hook.style==='bold'||!!imgs['hook-image']);

    let cur=T.events[0]; for(const e of T.events){ if(e.start<=t) cur=e; }
    const dt=Math.max(0,t-cur.start);
    const react=!cur.talk && t<cur.end;
    const m=react?motion(dt,cur.power):(cur.bounce?motion(dt,0):{jump:0,tuck:0,squash:0});
    const breath=Math.sin(t*2*Math.PI*0.9)*0.012;
    const nod=level(f)*0.022;                          // 말소리가 클수록 살짝 눌렸다 펴진다(끄덕임)
    const lean=cardLean(t), wk=walk(t), turn=spin(t);
    const stretch=m.squash+breath-nod+0.05*lean;
    const sy=1+stretch, sx=(1-stretch*0.6)*turn;
    const sway=cur.talk?Math.sin(t*2*Math.PI*0.45)*1.4*(1-lean):0;   // 기우는 동안은 흔들림이 기울기를 깎지 않게 죽인다
    const cock=FX&&cur.talk&&cur.cock?(Math.sign(cur.tilt)||-1)*8*envelope(dt,0.25,0.5,0.4):0;
    const tilt=((react||cur.talk?cur.tilt*Math.min(1,dt/0.25):0)+sway+cock+8*lean+wk.lean)*Math.PI/180;
    const mark=T.mouth[f]||'c';
    let image;
    if(react) image=imgs[cur.body];
    else if(cur.talk) image=talking[cur.body+mark];   // 문장 사이 짧은 쉼에도 손짓을 유지해 팔이 깜빡이지 않게 한다
    else image=talking['body-idle'+mark];
    if(!react && (!cur.talk || cur.body==='body-idle') && T.blinks.some(b=>t>=b && t<b+0.1)) image=imgs['blink'];

    // 미디어 첫 화면에서는 새싹이 미디어를 가리지 않게 오른쪽 아래에 작게 선다. 훅이 끝나면 원래 자리로 돌아간다.
    const k=visual?0.42:0.68, cx=(visual?W-200:W/2)+wk.x, ground=visual?1700:1650;   // 이미지 좌표 (512,905)=발바닥 중앙
    const HIP=848;                                      // 몸 변형 기준선(이미지 y)
    const lift=m.jump*k;
    const sh=1-m.jump/170;
    c.save(); c.globalAlpha=0.18*sh; c.fillStyle='#8a4a10'; c.beginPath();
    c.ellipse(cx,ground+6,170*k*sh,22*k*sh,0,0,Math.PI*2); c.fill(); c.restore();
    const drawFoot=(name,dir,step)=>{ c.save();
      c.translate(cx+dir*m.tuck*0.35*k, ground-lift-m.tuck*k-step*k); c.scale(k*turn,k); c.drawImage(imgs[name],-512,-905); c.restore(); };   // 돌 때 발도 같이 돈다
    drawFoot('foot-left',1,wk.lift[0]); drawFoot('foot-right',-1,wk.lift[1]);
    c.save(); c.translate(cx, ground-lift-wk.bob*k-(905-HIP)*k); c.rotate(tilt); c.scale(sx*k, sy*k);
    c.drawImage(image,-512,-HIP); c.restore();
    if(!hook) drawSubtitle(c,t);  // 점프한 새싹이 자막을 가리지 않게 맨 마지막에 그린다
  };</script>`;
}

(async () => {
  const [timelinePath, outFile] = process.argv.slice(2);
  const timeline = JSON.parse(fs.readFileSync(timelinePath, 'utf8'));
  const total = timeline.mouth.length;
  const ffmpeg = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(timeline.fps), '-c:v', 'png', '-i', '-',
    '-i', timeline.audio, '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    '-shortest', '-movflags', '+faststart', outFile], { stdio: ['pipe', 'inherit', 'inherit'] });
  const finished = new Promise((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
  });

  const browser = await puppeteer.launch({ headless: true, args: ['--hide-scrollbars'] });
  try {
    const tab = await browser.newPage();
    await tab.setViewport({ width: W, height: H });
    await tab.setContent(html(timeline));
    const data = Object.fromEntries(NAMES.map((n) => [n, 'data:image/png;base64,' + fs.readFileSync(path.join(timeline.rig, n + '.png')).toString('base64')]));
    if (timeline.hook && timeline.hook.image) {
      data['hook-image'] = 'data:image/jpeg;base64,' + fs.readFileSync(timeline.hook.image).toString('base64');
    }
    await tab.evaluate((d) => window.load(d), data);
    if (data['hook-image']) {
      // 파이썬 render() 가 이 줄로 실제 노출 여부를 기록한다(못 읽었으면 글씨 첫 화면으로 그린다).
      const shown = await tab.evaluate(() => window.hasImage('hook-image'));
      console.log(shown ? 'hook-image shown' : 'hook-image missing');
    }
    const canvas = await tab.$('#c');
    for (let f = 0; f < total; f++) {
      await tab.evaluate((frame) => window.draw(frame), f);
      const png = await canvas.screenshot({ type: 'png' });
      if (!ffmpeg.stdin.write(png)) {
        await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
      }
    }
  } finally {
    await browser.close();
    ffmpeg.stdin.end();
  }
  await finished;
  console.log(`frames ${total} -> ${outFile}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
