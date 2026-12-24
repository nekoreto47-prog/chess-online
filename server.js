'use strict';
/* Сервер онлайна для «Чародейских шахмат». Без зависимостей: только Node.js 18+.
   Запуск: node server.js   (порт из PORT, по умолчанию 8080)
   Если рядом лежит index.html (сама игра), сервер отдаёт её на «/». WebSocket: путь /ws */
const http=require('http'),crypto=require('crypto'),fs=require('fs'),path=require('path');
const PORT=+process.env.PORT||8080,DATA=process.env.DATA||path.join(__dirname,'data.json');
const GUID='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/* ---------- минимальный WebSocket (RFC 6455) ---------- */
class Conn{
  constructor(s){this.s=s;this.buf=Buffer.alloc(0);this.frag=[];this.open=true;this.n=0;this.t0=Date.now();
    s.on('data',d=>{this.buf=Buffer.concat([this.buf,d]);try{this.parse()}catch(e){this.close()}});
    s.on('close',()=>{this.open=false;this.onclose&&this.onclose()});s.on('error',()=>{});s.setNoDelay(true)}
  parse(){for(;;){const b=this.buf;if(b.length<2)return;const fin=b[0]&128,op=b[0]&15,masked=b[1]&128;let len=b[1]&127,off=2;
    if(len===126){if(b.length<4)return;len=b.readUInt16BE(2);off=4}else if(len===127){if(b.length<10)return;len=Number(b.readBigUInt64BE(2));off=10}
    if(len>65536){this.close();return}let mask;if(masked){if(b.length<off+4)return;mask=b.slice(off,off+4);off+=4}
    if(b.length<off+len)return;const pl=Buffer.from(b.slice(off,off+len));if(masked)for(let i=0;i<pl.length;i++)pl[i]^=mask[i&3];this.buf=b.slice(off+len);
    if(op===8){this.close();return}if(op===9){this.raw(10,pl);continue}if(op===10)continue;
    this.frag.push(pl);if(fin){const m=Buffer.concat(this.frag).toString('utf8');this.frag=[];this.onmessage&&this.onmessage(m)}}}
  raw(op,pl){if(!this.open)return;let h;if(pl.length<126)h=Buffer.from([128|op,pl.length]);else if(pl.length<65536){h=Buffer.alloc(4);h[0]=128|op;h[1]=126;h.writeUInt16BE(pl.length,2)}else{h=Buffer.alloc(10);h[0]=128|op;h[1]=127;h.writeBigUInt64BE(BigInt(pl.length),2)}
    try{this.s.write(Buffer.concat([h,pl]))}catch(e){}}
  send(o){this.raw(1,Buffer.from(JSON.stringify(o)))}
  close(){if(!this.open)return;this.open=false;try{this.raw(8,Buffer.alloc(0));this.s.end()}catch(e){}}}

/* ---------- правила рейтинга (те же, что в клиенте) ---------- */
const LGS=[0,1000,1200,1400,1600,1800,2000],lgOf=r=>{let i=0;LGS.forEach((x,k)=>{if(r>=x)i=k});return i};
const SEAS_REW=[{coins:100},{coins:200,tickets:1},{coins:400,dust:20,tickets:2},{coins:700,dust:40,tickets:3},{coins:1100,dust:80,tickets:5},{coins:1600,dust:120,tickets:8},{coins:2500,dust:200,tickets:12}];
const eloE=(a,b)=>1/(1+Math.pow(10,(b-a)/400)),eloK=g=>g<10?48:g<30?32:g<100?24:16,eloNew=(r,ro,s,g)=>Math.max(100,Math.round(r+eloK(g)*(s-eloE(r,ro))));
const TCS={bullet:{t:60,inc:0},b3:{t:180,inc:2},b5:{t:300,inc:0},r10:{t:600,inc:0},r15:{t:900,inc:10}};
const nickBad=/хуй|хуе|пизд|ебл|ебан|сука|блят|fuck|shit|nigg|cunt/i;
const today=()=>new Date().toLocaleDateString('sv'),seasonKey=()=>today().slice(0,7),other=c=>c==='w'?'b':'w';

/* ---------- хранилище ---------- */
let DB={players:{}};try{DB=JSON.parse(fs.readFileSync(DATA,'utf8'))}catch(e){}
let saveT=0;const save=()=>{if(saveT)return;saveT=setTimeout(()=>{saveT=0;try{fs.writeFileSync(DATA+'.tmp',JSON.stringify(DB));fs.renameSync(DATA+'.tmp',DATA)}catch(e){console.error('save',e.message)}},2000)};
const nickIdx=new Map();for(const p of Object.values(DB.players))if(p.nick)nickIdx.set(p.nick.toLowerCase(),p.tok);
const idIdx=new Map();for(const p of Object.values(DB.players))idIdx.set(p.id,p.tok);
const rt=new Map(); // tok -> runtime {conn,cur,pend,queue}
const R=p=>{let r=rt.get(p.tok);if(!r)rt.set(p.tok,r={conn:null,cur:null,pend:[],last:null});return r};
function getPlayer(tok){let p=DB.players[tok];if(!p){let id;do{id=String(100000+crypto.randomInt(899999))}while(idIdx.has(id));
  p=DB.players[tok]={tok,id,nick:'',av:'owl',r:1000,pk:1000,g:0,w:0,l:0,d:0,st:0,bst:0,up:0,h:[1000],log:[],season:seasonKey(),sr:null,dayDate:today(),dayR:1000};idIdx.set(id,tok);save()}
  if(p.season!==seasonKey()){const i=lgOf(p.pk);p.sr={key:p.season,lg:i,rew:SEAS_REW[i]};p.season=seasonKey();p.r=Math.round((p.r+1000)/2);p.pk=p.r;p.h.push(p.r);save()}
  if(p.dayDate!==today()){p.dayDate=today();p.dayR=p.r;save()}return p}
const pub=p=>({id:p.id,nick:p.nick,av:p.av,r:p.r,g:p.g});
const prof=p=>({nick:p.nick,av:p.av,id:p.id,r:p.r,pk:p.pk,g:p.g,w:p.w,l:p.l,d:p.d,st:p.st,bst:p.bst,up:p.up,h:p.h,log:p.log,season:p.season,sr:p.sr});
function checkNick(n,self){n=String(n||'').trim();if(n.length<3)return'Минимум 3 символа';if(n.length>16)return'Максимум 16 символов';if(!/^[A-Za-zА-Яа-яЁё0-9_\- ]+$/.test(n))return'Только буквы, цифры, пробел, _ и -';
  if(nickBad.test(n))return'Этот ник нельзя использовать';const o=nickIdx.get(n.toLowerCase());if(o&&o!==self)return'Ник уже занят';return''}
const tx=(p,o)=>{const r=R(p);if(r.conn&&r.conn.open)r.conn.send(o)};

/* ---------- подбор ---------- */
const queues=new Map(),rooms=new Map(); // key -> [{p,since}]
const unq=p=>{for(const q of queues.values()){const i=q.findIndex(x=>x.p===p);if(i>=0)q.splice(i,1)}for(const[c,r]of rooms)if(r.p===p)rooms.delete(c)};
function declineRematch(p){const r=R(p),l=r.last;
  if(l&&l.over&&!l.rmDone){l.rmDone=1;const o=l.pl.w===p?l.pl.b:l.pl.w;tx(o,{t:'rematch',accept:false})}}
setInterval(()=>{const now=Date.now();
  for(const[key,q]of queues){q.sort((a,b)=>a.since-b.since);
    for(let i=0;i<q.length;i++){const a=q[i];let best=-1,bd=1e9;const ra=50+30*((now-a.since)/1000);
      for(let j=0;j<q.length;j++){if(j===i)continue;const b=q[j],d=Math.abs(a.p.r-b.p.r),rb=50+30*((now-b.since)/1000);if(d<=Math.max(ra,rb)&&d<bd){bd=d;best=j}}
      if(best>=0){const b=q[best];const[tc,mode]=key.split('|');q.splice(Math.max(i,best),1);q.splice(Math.min(i,best),1);newMatch(a.p,b.p,tc,mode,true);i=-1}}}
  for(const[c,r]of rooms)if(now-r.ts>10*60e3)rooms.delete(c)},1000);

/* ---------- партия ---------- */
let MID=0;const matches=new Set();
function newMatch(a,b,tc,mode,rated,swap,silent){const T=TCS[tc]||TCS.b5;let wa=Math.random()<.5;if(swap!==undefined)wa=swap;
  const m={id:'m'+(++MID)+'-'+Date.now().toString(36),tc,mode,rated,pl:{w:wa?a:b,b:wa?b:a},clk:{w:T.t,b:T.t},inc:T.inc,turn:'w',ts:0,ready:{w:0,b:0},started:0,moves:0,over:null,claims:{},offer:null,disc:{},waiters:[],rm:{}};
  matches.add(m);for(const c of['w','b']){const p=m.pl[c],r=R(p);if(r.cur&&!r.cur.over)forfeit(r.cur,p);r.cur=m;r.last=m;r.pend=[]}
  if(!silent)for(const c of['w','b']){const p=m.pl[c],o=m.pl[other(c)];tx(p,{t:'match',id:m.id,opp:{...pub(o),friend:rated?undefined:1},me:c,tc,mode,rated})}return m}
const colOf=(m,p)=>m.pl.w===p?'w':m.pl.b===p?'b':null;
function forfeit(m,p){if(m.over)return;const c=colOf(m,p);settle(m,m.moves<2?'a':other(c),'forfeit')}
function settle(m,win,why){if(m.over)return;m.over={win,why};matches.delete(m);
  for(const c of['w','b']){const p=m.pl[c];let out={old:p.r,nr:p.r,delta:0,rated:m.rated,prov:p.g<=10};
    if(win!=='a'&&m.rated){const o=m.pl[other(c)],s=win==='d'?.5:win===c?1:0,res=win==='d'?'d':win===c?'w':'l';
      out.nr=eloNew(p.r,o.r,s,p.g);out.delta=out.nr-p.r;out.prov=p.g<10}
    m.out=m.out||{};m.out[c]=out}
  // применяем после расчёта обоих (используем рейтинги до партии)
  for(const c of['w','b']){const p=m.pl[c],o=m.pl[other(c)],out=m.out[c];if(win==='a')continue;
    const res=win==='d'?'d':win===c?'w':'l';
    if(m.rated){p.g++;p[res]++;if(res==='w'){p.st++;p.bst=Math.max(p.bst,p.st);if(m.out[other(c)].old>=out.old+200)p.up++}else if(res==='l')p.st=0;
      p.r=out.nr;p.pk=Math.max(p.pk,p.r);p.h.push(p.r);if(p.h.length>40)p.h.shift()}
    p.log.unshift({ts:Date.now(),opp:{nick:o.nick,av:o.av,r:m.out[other(c)].old},res,delta:out.delta,tc:m.tc,mode:m.mode,pl:m.moves,rated:m.rated});p.log.length=Math.min(p.log.length,20)}
  save();m.waiters.splice(0).forEach(f=>f())}
function whenOver(m,ms=6000){return new Promise(res=>{if(m.over)return res();const t=setTimeout(()=>{if(!m.over){// закрываем по единственной заявке «я проиграл», иначе отмена
    const cl=m.claims;const loser=['w','b'].find(c=>cl[c]===other(c));settle(m,loser?other(loser):'a','timeout-claim')}res()},ms);m.waiters.push(()=>{clearTimeout(t);res()})})}
setInterval(()=>{const now=Date.now();for(const m of[...matches]){if(m.over)continue;
  if(m.started){const c=m.turn,left=m.clk[c]-(now-m.ts)/1000;if(left<=0){m.clk[c]=0;settle(m,other(c),'time');for(const x of['w','b'])tx(m.pl[x],{t:'timeout',loser:c})}}
  for(const c of['w','b']){const p=m.pl[c],r=R(p);if(!r.conn||!r.conn.open){m.disc[c]=m.disc[c]||now;if(now-m.disc[c]>60000){settle(m,m.moves<2?'a':other(c),'disconnect');tx(m.pl[other(c)],{t:m.moves<2?'abort':'resign'})}}else m.disc[c]=0}}},500);

function relay(m,to,o){const r=R(to),hold=['move','draw_offer'].includes(o.t);if(hold&&(!m.ready[colOf(m,to)]||!r.conn||!r.conn.open))r.pend.push(o);else if(r.conn&&r.conn.open)r.conn.send(o)}

/* ---------- обработка сообщений ---------- */
const board=(p,scope)=>{const all=Object.values(DB.players).filter(x=>x.nick);let rows=all;if(scope==='league')rows=all.filter(x=>lgOf(x.r)===lgOf(p.r));
  const f=x=>({id:x.id,nick:x.nick,av:x.av,r:x.r,g:x.g,d:x.r-x.dayR,me:x===p?1:0});let a=rows.map(f);
  if(!a.some(x=>x.me)&&p.nick)a.push(f(p));
  scope==='week'?a.sort((x,y)=>y.d-x.d||y.r-x.r):a.sort((x,y)=>y.r-x.r);a.forEach((x,i)=>{x.rank=i+1});const me=a.find(x=>x.me)||f(p),rank=me.rank||a.length;
  return{rows:a.slice(0,100),me,rank,total:a.length,pct:Math.max(1,Math.round(rank/Math.max(1,a.length)*100))}};
function handle(p,c,m){const t=m.t,r=R(p),rpc=d=>c.send({t:'res',id:m.id,data:d});
  if(t==='nick'){const why=checkNick(m.nick,p.tok);return rpc({ok:!why,reason:why})}
  if(t==='board')return rpc(board(p,m.scope));
  if(t==='profile'){const why=checkNick(m.nick,p.tok);
    if(why)c.send({t:'error',msg:why});else{if(p.nick)nickIdx.delete(p.nick.toLowerCase());p.nick=String(m.nick).trim();nickIdx.set(p.nick.toLowerCase(),p.tok)}
    if(typeof m.av==='string'&&/^[a-z0-9_]{2,16}$/.test(m.av))p.av=m.av;save();return c.send({t:'profile',...prof(p)})}
  if(t==='claim'){p.sr=null;save();return}
  if(t==='find'){if(!p.nick)return c.send({t:'error',msg:'Сначала создай ник'});if(!TCS[m.tc])return;unq(p);declineRematch(p);
    const k=m.tc+'|'+(m.mode==='classic'?'classic':'magic');if(!queues.has(k))queues.set(k,[]);queues.get(k).push({p,since:Date.now()});return}
  if(t==='cancel'){unq(p);return}
  if(t==='leave'){declineRematch(p);return}
  if(t==='room'){if(!p.nick)return c.send({t:'error',msg:'Сначала создай ник'});unq(p);declineRematch(p);const code=String(m.code||'').toUpperCase();if(!/^[A-Z0-9]{4}$/.test(code)||rooms.has(code))return c.send({t:'error',msg:'Код занят, создай другой'});
    rooms.set(code,{p,tc:TCS[m.tc]?m.tc:'b5',mode:m.mode==='classic'?'classic':'magic',ts:Date.now()});return}
  if(t==='join'){if(!p.nick)return c.send({t:'error',msg:'Сначала создай ник'});const code=String(m.code||'').toUpperCase(),rm=rooms.get(code);
    if(!rm)return c.send({t:'error',msg:'Комната не найдена'});if(rm.p===p)return c.send({t:'error',msg:'Это твоя комната'});rooms.delete(code);unq(p);declineRematch(p);newMatch(rm.p,p,rm.tc,rm.mode,false);return}
  if(t==='finish'){const g=r.last;if(!g)return rpc({old:p.r,nr:p.r,delta:0,rated:false,prov:false,profile:prof(p)});
    return whenOver(g).then(()=>{const c2=colOf(g,p),o=g.out&&g.out[c2]||{old:p.r,nr:p.r,delta:0,rated:false,prov:false};rpc({...o,profile:prof(p)})})}
  const g=r.cur;if(!g||g.over&&!['rematch','end','chat'].includes(t)){return}
  const col=colOf(g,p),opp=g.pl[other(col)];
  if(t==='ready'){g.ready[col]=1;if(!g.started&&g.ready.w&&g.ready.b){g.started=1;g.ts=Date.now()}const q=r.pend.splice(0);q.forEach(x=>c.send(x));return}
  if(t==='move'){if(g.over||g.turn!==col)return;const now=Date.now();
    if(!g.started){g.started=1;g.ts=now}
    g.clk[col]-=(now-g.ts)/1000;if(g.clk[col]<=0){g.clk[col]=0;settle(g,other(col),'time');for(const x of['w','b'])tx(g.pl[x],{t:'timeout',loser:col});return}
    g.clk[col]+=g.inc;g.ts=now;g.turn=other(col);g.moves++;g.offer=null;
    const ok=v=>typeof v==='number'||typeof v==='string'||(Array.isArray(v)&&v.length<=3);if(!ok(m.from)||!ok(m.to))return;const mv={t:'move',from:m.from,to:m.to,k:m.k,ab:m.ab,promo:m.promo};return relay(g,opp,mv)}
  if(t==='resign'){settle(g,other(col),'resign');return relay(g,opp,{t:'resign'})}
  if(t==='draw_offer'){if(g.over)return;g.offer=col;return relay(g,opp,{t:'draw_offer'})}
  if(t==='draw_reply'){if(g.offer!==other(col))return;const acc=!!m.accept;g.offer=null;if(acc)settle(g,'d','agreed');return relay(g,opp,{t:'draw',accept:acc})}
  if(t==='chat'){const s=String(m.x||'').slice(0,40);if(!s)return;return relay(g,opp,{t:'chat',x:s})}
  if(t==='end'){const res=m.res;if(g.over)return;
    if(res==='a'){if(g.moves<2){settle(g,'a','abort');relay(g,opp,{t:'abort'})}return}
    const win=res==='w'?col:res==='l'?other(col):res==='d'?'d':null;if(!win)return;g.claims[col]=win;
    const oc=g.claims[other(col)];
    if(oc){settle(g,oc===win?win:'a','claims')}else if(win===other(col)){/* сам признал поражение: ждём 2 сек подтверждения, потом закрываем */setTimeout(()=>{if(!g.over)settle(g,win,'self-loss')},2000)}
    else setTimeout(()=>{if(!g.over)settle(g,'a','unconfirmed')},20000);return}
  if(t==='rematch'){const l=r.last;if(!l||!l.over||l.rmDone)return;const o=l.pl[other(colOf(l,p))];l.rm[colOf(l,p)]=1;
    if(l.rm.w&&l.rm.b){l.rmDone=1;for(const x of['w','b'])tx(l.pl[x],{t:'rematch',accept:true});newMatch(l.pl.w,l.pl.b,l.tc,l.mode,l.rated,false,true)/* цвета меняются местами */}else tx(o,{t:'rematch_offer'});return}}

/* ---------- HTTP + upgrade ---------- */
const GAME=['index.html','chess.html','../chess.html','../magic-chess.html'].map(f=>path.join(__dirname,f)).find(f=>fs.existsSync(f));
const srv=http.createServer((req,res)=>{const u=req.url.split('?')[0];
  if(u==='/mcping'){res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*'});return res.end(JSON.stringify({mc:1,online:[...rt.values()].filter(r=>r.conn&&r.conn.open).length}))}
   if(u==='/manifest.webmanifest'||u==='/sw.js'||/^\/icons\/[\w.-]+\.png$/.test(u)){
    const f=path.join(__dirname,u.slice(1));
    if(fs.existsSync(f)){const t=u.endsWith('.png')?'image/png':u.endsWith('.js')?'text/javascript; charset=utf-8':'application/manifest+json; charset=utf-8';
      res.writeHead(200,{'content-type':t,'cache-control':u==='/sw.js'?'no-cache':'public, max-age=86400'});return fs.createReadStream(f).pipe(res)}}
                                        if((u==='/'||u==='/index.html')&&GAME){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return fs.createReadStream(GAME).pipe(res)}
  res.writeHead(404);res.end('Чародейские шахматы: сервер онлайна работает. Игра: положи index.html рядом с server.js')});
srv.on('upgrade',(req,socket)=>{const url=new URL(req.url,'http://x');if(url.pathname!=='/ws'||!req.headers['sec-websocket-key']){socket.destroy();return}
  const tok=(url.searchParams.get('token')||'').slice(0,64);if(tok.length<16){socket.destroy();return}
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+crypto.createHash('sha1').update(req.headers['sec-websocket-key']+GUID).digest('base64')+'\r\n\r\n');
  const c=new Conn(socket),p=getPlayer(tok),r=R(p);if(r.conn&&r.conn.open&&r.conn!==c)r.conn.close();r.conn=c;
  c.send({t:'profile',...prof(p)});c.send({t:'status',...stat()});
  if(r.cur&&!r.cur.over)r.cur.ready[colOf(r.cur,p)]=0; /* клиент восстановит партию из сохранения и пришлёт 'ready', тогда получит накопленные ходы */
  c.onmessage=s=>{if(++c.n>40&&Date.now()-c.t0<1000){c.close();return}if(Date.now()-c.t0>1000){c.t0=Date.now();c.n=0}let m;try{m=JSON.parse(s)}catch(e){return}if(!m||typeof m.t!=='string')return;try{handle(p,c,m)}catch(e){console.error(e)}};
  c.onclose=()=>{if(r.conn===c){r.conn=null;unq(p)}}});
const stat=()=>({online:[...rt.values()].filter(r=>r.conn&&r.conn.open).length,playing:matches.size*2});
setInterval(()=>{const s=stat();for(const r of rt.values())if(r.conn&&r.conn.open)r.conn.send({t:'status',...s})},5000);
srv.listen(PORT,()=>console.log('Чародейские шахматы: сервер на порту '+PORT+(GAME?', игра: '+path.basename(GAME):'')));
