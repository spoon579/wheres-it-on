'use strict';
/* Shared by the phone app (/index.html) and the TV app (/tv/index.html).
   It lives under /tv/ because that path is open to TVs, which can't do the family login. */
/* ---------- your setup ---------- */
const HOME = 'AU';                       // no VPN needed for this country
const SHORT = {AU:'Australia', GB:'UK', US:'US'};
// Services are recognised by name, because TMDB/JustWatch lists variants ("with Ads").
const RULES = {
  prime:/^amazon prime video( (free )?with ads)?$/i, iview:/^abc iview$/i,
  disney:/^disney ?(plus|\+)( with ads)?$/i, sbs:/^sbs on ?demand$/i,
  youtube:/^youtube( premium| free)?$/i, iplayer:/^bbc iplayer$/i,
  netflix:/^netflix( kids| (standard|basic))?( with ads)?$/i, stan:/^stan\.?$/i,
  plex:/^redwood plex$/i, hbo:/^(hbo )?max$/i, apple:/^apple tv ?(\+|plus)?$/i };
// Services sold with and without ads, and how the ads version is named.
const ADS = {netflix:/with ads$/i, prime:/with ads$/i};
const USUAL = [HOME,'GB','US'];           // places always offered for a service
const PLEX = {provider_id:-1, provider_name:'Redwood Plex'};   // our own server, not something TMDB lists
const DEFAULTS = [
  ['plex','Redwood Plex','AU','have'],
  ['iview','ABC iview','AU','have'],['disney','Disney+','AU','have'],['prime','Prime Video','AU','have'],
  ['sbs','SBS On Demand','AU','have'],['youtube','YouTube Premium','AU','have'],
  ['apple','Apple TV','AU','want'],['hbo','HBO Max','AU','want'],['netflix','Netflix','AU','want'],['stan','Stan','AU','want'],
  ['iplayer','BBC iPlayer','GB','have'],['youtube','YouTube Premium','US','have'],
].map(([rule,name,country,status])=>({id:rule+'-'+country,rule,name,country,status}));
// Overseas countries listed under "Also streaming on", and whether to show everything there or only
// free services. Home is always listed in full.
const ALSO = [{c:'GB',mode:'all'},{c:'US',mode:'all'}];

/* ---------- storage ---------- */
const KEY='whereson';
const copy=x=>JSON.parse(JSON.stringify(x));
let S={services:copy(DEFAULTS),watchlist:[],recent:[],scope:'have',via:'any'};
try{ Object.assign(S,JSON.parse(localStorage.getItem(KEY)||'{}')); delete S.key; }catch(e){}
let saveFailed=false;
function store(){ try{ localStorage.setItem(KEY,JSON.stringify(S)); saveFailed=false; }catch(e){ saveFailed=true; } }
function save(){ track(); store(); if(Object.keys(S.dirty).length){ clearTimeout(pushTimer); pushTimer=setTimeout(sync,700); } }

/* ---------- syncing between a person's devices ----------
   Each service and saved title syncs separately. S.base is what was last known,
   S.dirty is what has changed here since, with the time it changed. */
let pushTimer, syncing=null, syncAgain=false, syncNote='', lastT=0;
const keyed=(sv,wl,al,rc=[])=>Object.fromEntries([...sv.map(s=>['s/'+s.id,s]),...wl.map(t=>[`w/${t.type}/${t.id}`,t]),...al.map(a=>['c/'+a.c,a]),...rc.map(t=>[`r/${t.type}/${t.id}`,t])]);
const asText=m=>Object.fromEntries(Object.entries(m).map(([k,v])=>[k,JSON.stringify(v)]));
const okService=s=>!!s&&/^[\w-]{1,40}$/.test(s.id)&&typeof s.name==='string'&&/^[A-Z]{2}$/.test(s.country)&&['have','want','off'].includes(s.status)&&(s.rule?Object.hasOwn(RULES,s.rule):Number.isInteger(s.provider))&&(s.ads===undefined||typeof s.ads==='boolean');
const okTitle=t=>!!t&&/^(movie|tv)$/.test(t.type)&&Number.isInteger(t.id)&&typeof t.title==='string';
const okCountry=a=>!!a&&/^[A-Z]{2}$/.test(a.c)&&a.c!==HOME&&['all','free'].includes(a.mode);
const okItem=(k,v)=>k[0]==='s'?okService(v):k[0]==='c'?okCountry(v):okTitle(v);
/* Titles whose page was opened, newest first, on any of the person's devices. */
const RECENT=42;
function viewed(t){
  const top=S.recent[0]; if(top&&top.type===t.type&&top.id===t.id) return;
  S.recent=[{...t,seen:Date.now()},...S.recent.filter(x=>!(x.type===t.type&&x.id===t.id))].slice(0,RECENT); save();
}
function clearButton(b){                 // the second press clears the list
  let sure=false; b.onclick=()=>{ if(!sure){ sure=true; b.textContent='Clear all of these? Press again'; return; } S.recent=[]; save(); route(); };
}
function track(first){
  const cur=keyed(S.services,S.watchlist,S.also,S.recent), t=first?1:(lastT=Math.max(Date.now(),lastT+1));
  for(const k in cur){ const j=JSON.stringify(cur[k]); if(j!==S.base[k]){ S.dirty[k]={t,v:copy(cur[k])}; S.base[k]=j; } }
  for(const k in S.base) if(!(k in cur)){ S.dirty[k]={t,v:null}; delete S.base[k]; }
}
/* Shows saved before 23 Dec 2026 could be stored with TMDB's label ("Scripted") instead of "tv",
   which the server refuses. Put those right, and drop the refused changes so they're sent again. */
function repair(){
  const seen=new Set(), bad=k=>/^w\//.test(k)&&!/^w\/(movie|tv)\//.test(k);
  S.watchlist=S.watchlist.map(t=>/^(movie|tv)$/.test(t.type)?t:{...t,type:'tv'}).filter(t=>{ const k=t.type+t.id; return !seen.has(k)&&seen.add(k); });
  for(const m of [S.base,S.dirty]) for(const k in m||{}) if(bad(k)) delete m[k];
  if(S.base&&S.dirty){ track(); store(); }
}
if(!S.also){                             // new setting: start from the defaults, without sending them as changes
  S.also=copy(ALSO); if(S.base) Object.assign(S.base,asText(keyed([],[],ALSO)));
}
repair();
if(!S.base||!S.dirty){                   // first run: offer what's here, but let already-synced data win
  S.base=asText(keyed(DEFAULTS,[],ALSO)); S.dirty={};
  S.watchlist.forEach((t,i)=>{ t.added=t.added||Date.now()-i; });
  track(true); store();
}
function adopt(items){                   // the server's copy, plus anything not sent yet
  const m=keyed(copy(DEFAULTS),[],copy(ALSO)), over=(k,v)=>{ if(v===null) delete m[k]; else if(okItem(k,v)) m[k]=v; };
  for(const k in items) over(k,items[k]);
  for(const k in S.dirty) over(k,copy(S.dirty[k].v));
  const was=JSON.stringify([S.services,S.watchlist,S.also]), wasRecent=JSON.stringify(S.recent);
  S.services=Object.keys(m).filter(k=>k[0]==='s').map(k=>m[k]);
  S.watchlist=Object.keys(m).filter(k=>k[0]==='w').map(k=>m[k]).sort((a,b)=>(b.added||0)-(a.added||0));
  S.also=Object.keys(m).filter(k=>k[0]==='c').map(k=>m[k]);
  S.recent=Object.keys(m).filter(k=>k[0]==='r').map(k=>m[k]).sort((a,b)=>(b.seen||0)-(a.seen||0)).slice(0,RECENT);
  S.base=asText(keyed(S.services,S.watchlist,S.also,S.recent));
  return was!==JSON.stringify([S.services,S.watchlist,S.also])?'all':wasRecent!==JSON.stringify(S.recent)?'recent':'';
}
async function sync(quiet){
  if(window.TV&&!TV.token) return;       // a TV that isn't connected yet
  if(syncing){ syncAgain=true; return syncing; }
  clearTimeout(pushTimer);
  return syncing=(async()=>{
    const every=copy(S.dirty), fine=([k,c])=>c.v===null||okItem(k,c.v);
    const sent=Object.fromEntries(Object.entries(every).filter(fine)), stuck=Object.keys(every).length-Object.keys(sent).length;   // one bad item mustn't hold up the rest
    const body=JSON.stringify({user:S.user||'',recent:true,changes:sent});
    try{
      const r=await fetch(new URL('api/me/sync',location.origin+location.pathname),{method:'POST',body,redirect:'manual',keepalive:body.length<60000,headers:{'content-type':'application/json',...tvAuth()}});
      if(r.status===401&&window.TV) TV.lost();
      if(r.type==='opaqueredirect'){ syncNote='Your sign-in has expired. Reload the page to sync.'; if(!quiet&&document.visibilityState==='visible') signIn(); return; }
      const d=await r.json().catch(()=>({}));
      if(!r.ok) throw Error(d.error||'Syncing failed ('+r.status+'). It will try again.');
      if(S.user&&S.user!==d.user) S.dirty={};   // someone else has signed in on this device
      else for(const k in sent) if(S.dirty[k]&&S.dirty[k].t===sent[k].t) delete S.dirty[k];
      S.user=d.user; syncNote=stuck?stuck+(stuck===1?' item':' items')+" can't be synced from this device. Everything else is up to date.":'';
      const changed=adopt(d.items); store(); if(changed==='all'){ feed=null; refresh(); } else if(changed&&document.querySelector('[data-recent]')) refresh();   // a new recent title matters only on that screen
    }catch(e){ syncNote=e instanceof TypeError?"Can't connect. Changes are kept here and will sync later.":e.message; }
    finally{ syncing=null; showSync(); if(syncAgain){ syncAgain=false; sync(); } }
  })();
}
function showSync(){ const w=document.getElementById('unsynced'); if(w){ w.hidden=!syncNote; w.textContent=syncNote; }
  const el=document.getElementById('sync'); if(!el) return;
  el.className=syncNote?'warn':'soft'; el.textContent=syncNote||(S.user?'Synced as '+S.user+'. Your services and watchlist follow you to any device where you sign in.':'Syncing…'); }
function refresh(){                      // redraw with synced data, unless that would interrupt something
  const f=document.activeElement; if(f&&/^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)) return;
  if(document.querySelector('#ap input,#bk textarea')) return;
  const y=scrollY; route(); scrollTo(0,y);
}
document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible'||Object.keys(S.dirty).length) sync(); });
addEventListener('online',()=>sync());
// Pick up changes from other devices while this one stays open.
let lastLook=0;
const look=gap=>{ if(document.visibilityState==='visible'&&Date.now()-lastLook>gap){ lastLook=Date.now(); sync(true); } };
addEventListener('focus',()=>look(2000));
setInterval(()=>look(12000),3000);   // so at most about 15 seconds behind
const B={type:'movie',genre:'',sort:'popularity.desc',svc:''};   // browse filters
let query='';

/* ---------- helpers ---------- */
const $=(s,r=document)=>r.querySelector(s), app=$('#app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let regionNames; try{ regionNames=new Intl.DisplayNames(['en-AU'],{type:'region'}); }catch(e){}
const country=c=>SHORT[c]||(regionNames&&regionNames.of(c))||c;
const byHome=l=>[...l].sort((a,b)=>(b.c===HOME)-(a.c===HOME)||country(a.c).localeCompare(country(b.c)));
const byName=(a,b)=>a.name.localeCompare(b.name);
const img=(p,w=185)=>p?`<img class="poster" loading="lazy" alt="" src="https://image.tmdb.org/t/p/w${w}${esc(p)}">`:'<span class="poster"></span>';
// TMDB's own "type" on a show means Scripted, Miniseries and so on, so only trust ours
const slim=t=>({type:/^(movie|tv)$/.test(t.type)?t.type:t.media_type,id:t.id,title:t.title||t.name,year:String(t.year||t.release_date||t.first_air_date||'').slice(0,4),
  poster:t.poster||t.poster_path||'',vote:t.vote||(t.vote_count>=20?t.vote_average:0)});

/* A TV can't do the family login, so it sends a token it was given when it was connected.
   window.TV is set by the TV app only: {token, lost()}. */
const tvAuth=()=>window.TV?.token?{authorization:'Bearer '+TV.token}:{};

/* ---------- TMDB ---------- */
let active=0; const waiting=[];
const slot=()=>active<8?(active++,Promise.resolve()):new Promise(r=>waiting.push(r));
const free=()=>{ const n=waiting.shift(); n?n():active--; };
async function api(path,params={}){
  const u=new URL('api'+path,location.origin+location.pathname);
  for(const k in params) if(params[k]!=='') u.searchParams.set(k,params[k]);
  await slot();
  try{
    for(let i=0;;i++){
      let r;
      try{ r=await fetch(u,{redirect:'manual',headers:tvAuth()}); }catch(e){ throw Error("Couldn't connect. Check your internet connection, or your VPN if it's on, then try again."); }
      if(r.type==='opaqueredirect'){ signIn(); throw Error('Your sign-in has expired. Reload the page to sign in again.'); }
      if(r.status===429&&i<4){ await new Promise(f=>setTimeout(f,1000*(i+1))); continue; }
      if(r.status===401&&window.TV) TV.lost();
      if(!r.ok){ const j=await r.json().catch(()=>({})); throw Error(j.error||'Something went wrong ('+r.status+'). Try again shortly.'); }
      return await r.json();
    }
  }finally{ free(); }
}
function signIn(){                       // Cloudflare Access wants a login: reload once to get it
  try{ if(Date.now()-(+sessionStorage.whereson_login||0)<30000) return; sessionStorage.whereson_login=Date.now(); location.reload(); }catch(e){}
}
const memo=new Map();
function once(k,fn,mins=360){            // short-lived cache, failures are not kept
  const h=memo.get(k); if(h&&Date.now()-h.t<mins*6e4) return h.p;
  const p=fn(); memo.set(k,{t:Date.now(),p}); p.catch(()=>memo.delete(k)); return p;
}
/* What's on the family Plex server. It's slotted into TMDB's answer as a free service at home,
   so everything else treats it like any other. If it can't be loaded, the app carries on without it. */
let plexLib={at:0,movie:new Map(),tv:new Map()}, plexTry=0, plexWait=null;
function loadPlex(){
  if(plexWait&&Date.now()-plexTry<(plexLib.at?1800e3:60e3)) return plexWait;
  plexTry=Date.now();
  return plexWait=api('/plex').then(r=>{ const l={at:r.at,server:r.server,movie:new Map(),tv:new Map()}; r.titles.forEach(t=>l[t.type]?.set(t.id,t)); plexLib=l; }).catch(()=>{});
}
const withPlex=(o,type,id,season)=>{ const t=plexLib[type]?.get(+id);
  return !t||(season&&!t.seasons.includes(season))?o:{...o,[HOME]:{...o[HOME],free:[...(o[HOME]?.free||[]),PLEX]}}; };
const offers=async t=>{ const [o]=await Promise.all([once(`p/${t.type}/${t.id}`,()=>api(`/${t.type}/${t.id}/watch/providers`).then(r=>r.results||{})),adLists(),loadPlex()]); return withPlex(o,t.type,t.id); };
// To tell "not on the ads plan" from "this country has no ads plan", those countries' service lists are needed.
const adLists=()=>Promise.all([...new Set(inUse().filter(s=>ADS[s.rule]).map(s=>s.country))].map(c=>providerList(c).catch(()=>{})));
const lists={};                           // country -> its services, once loaded
const providerList=c=>once('l/'+c,async()=>{
  const [m,t]=await Promise.all(['movie','tv'].map(x=>api('/watch/providers/'+x,{watch_region:c})));
  const all=new Map([...m.results,...t.results].map(p=>[p.provider_id,p.provider_name]));
  if(c===HOME) all.set(PLEX.provider_id,PLEX.provider_name);
  return lists[c]=[...all].map(([id,name])=>({id,name})).sort(byName);
});

/* ---------- matching ---------- */
const matches=(s,id,name)=>s.rule?RULES[s.rule].test(name.trim()):s.provider===id;
const included=o=>[...(o?.flatrate||[]),...(o?.free||[]),...(o?.ads||[])];   // never rent/buy
// Free to watch, with or without ads. "Netflix Standard with Ads" and the like still cost money.
const isFree=(o,name)=>[...(o?.free||[]),...(o?.ads||[])].some(p=>p.provider_name===name)&&(!/with ads$/i.test(name)||/\bfree\b/i.test(name));
/* "Paramount+ Amazon Channel" and the like are add-ons to that country's Prime Video or Apple TV. Overseas they're never
   listed. At home they're left out only if the same channel is there in its own right. */
const ADDON=/\b(amazon|apple tv(\+| plus)?) channel\b/i;
const brand=n=>n.toLowerCase().replace(ADDON,'').replace(/\bplus\b/g,'+').replace(/\b(with ads|basic|standard|essential|premium)\b/g,'').replace(/[^\p{L}\p{N}+]/gu,'');
const spareAddon=(n,c,names)=>ADDON.test(n)&&(c!==HOME||names.some(x=>!ADDON.test(x)&&brand(x)===brand(n)));
const rank=s=>(s.status==='have'?0:2)+(s.country===HOME?0:1);
/* S.services has one entry per service per place. On screen, a service is one group with
   one status, and its places are its entries. An entry left "off" while others are on
   (from before places existed) counts as a place that isn't selected. */
const gkey=s=>s.rule||'p'+s.provider, LEVEL={off:0,want:1,have:2};
function groups(){
  const m=new Map();
  for(const s of S.services){ const k=gkey(s); if(!m.has(k)) m.set(k,{key:k,name:s.name,rule:s.rule,provider:s.provider,status:'off',entries:[]});
    const g=m.get(k); g.entries.push(s); if(LEVEL[s.status]>LEVEL[g.status]) g.status=s.status; }
  for(const g of m.values()){ g.on=g.status==='off'?g.entries:g.entries.filter(s=>s.status!=='off'); g.ads=!!ADS[g.rule]&&g.on.some(s=>s.ads); }
  return [...m.values()].sort(byName);
}
const inUse=()=>groups().filter(g=>g.status!=='off').flatMap(g=>g.on.map(s=>({...s,status:g.status,ads:g.ads})));
function setGroup(g,status,ads){
  S.services=S.services.filter(s=>gkey(s)!==g.key||g.on.includes(s));
  g.on.forEach(s=>{ s.status=status; delete s.blocked; if(ads) s.ads=true; else delete s.ads; });
}
function addPlace(g,c){
  S.services=S.services.filter(s=>!(gkey(s)===g.key&&s.country===c));
  const s={id:g.key+'-'+c,...(g.rule?{rule:g.rule}:{provider:g.provider}),name:g.name,country:c,status:g.status}; if(g.ads) s.ads=true;
  S.services.push(s);
}
const order=(a,b)=>rank(a)-rank(b)||(b.rule==='plex')-(a.rule==='plex')||byName(a,b);
function live(){                          // what counts under the current filters
  return inUse().filter(s=>(s.status==='have'||S.scope==='all')&&(S.via==='any'||s.country===S.via)).sort(order);
}
const adsHere=s=>!!ADS[s.rule]&&(lists[s.country]||[]).some(p=>matches(s,p.id,p.name)&&ADS[s.rule].test(p.name.trim()));
// '' = not there, 'all' = on every plan, 'full' = only on plans without ads
function plan(o,s){
  const names=included(o[s.country]).filter(p=>matches(s,p.provider_id,p.provider_name)).map(p=>p.provider_name.trim());
  return !names.length?'':!adsHere(s)||names.some(n=>ADS[s.rule].test(n))?'all':'full';
}
// On YouTube's free, ad-supported shelf, which has nothing to do with Premium.
const gratis=(o,s)=>{ if(s.rule!=='youtube') return false; const n=included(o[s.country]).filter(p=>matches(s,p.provider_id,p.provider_name)); return n.length>0&&n.every(p=>/ free$/i.test(p.provider_name.trim())); };
const found=(o,list)=>list.map(s=>({...s,plan:plan(o,s),gratis:gratis(o,s)})).filter(s=>s.plan==='all'||(s.plan==='full'&&!(s.status==='have'&&s.ads)));
const label=s=>(s.gratis?s.name.replace(/ premium$/i,''):s.name)+(s.plan==='full'&&s.status==='want'?' (ad-free only)':'');
const cls=s=>(s.country===HOME?'c-home':'c-vpn')+(s.status==='have'?' have':'');
const tag=s=>`<span class="tag ${cls(s)}"><span>${esc(label(s))}</span>${s.country===HOME?'':`<span class="via">${esc(country(s.country))} VPN</span>`}</span>`;
const legend=()=>`<div class="key"><span><i class="f c-home"></i>No VPN</span><span><i class="f c-vpn"></i>Needs VPN</span>${S.scope==='all'?'<span><i class="c-home"></i>Outline: not subscribed</span>':''}</div>`;

/* Browse asks TMDB for each country separately, then merges the sorted lists. */
let feed=null;
function makeFeed(list){
  const {type,genre,sort}=B, date=type==='movie'?'primary_release_date':'first_air_date';
  const val=x=>sort.startsWith('pop')?x.popularity:sort.startsWith('vote')?x.vote_average:(x.release_date||x.first_air_date||'');
  const today=new Date().toLocaleDateString('en-CA'), seen=new Set();
  const srcs=[...new Set(list.map(s=>s.country))].map(c=>({c,buf:[],page:0,end:false}));
  // Plex titles are already here, so filter and sort them to match what TMDB would do.
  if(list.some(s=>s.rule==='plex')) srcs.push({plex:true,buf:[],end:false});
  const fromPlex=()=>[...plexLib[type].values()].filter(t=>(!genre||t.genres.includes(+genre))&&(sort.startsWith('vote')?t.votes>=20:sort.startsWith('date')?t.date&&t.date<=today:true))
    .map(t=>({id:t.id,title:t.title,release_date:t.date,poster_path:t.poster,popularity:t.popularity,vote_average:t.vote,vote_count:t.votes}))
    .sort((a,b)=>val(a)<val(b)?1:val(a)>val(b)?-1:0);
  const refill=async s=>{ if(s.plex&&!s.end){ s.end=true; await loadPlex(); s.buf=fromPlex(); }
    while(!s.buf.length&&!s.end){
      if(!s.ids){ const pl=await providerList(s.c); s.ids=pl.filter(p=>p.id>0&&list.some(x=>x.country===s.c&&matches(x,p.id,p.name)&&!(x.status==='have'&&x.ads&&adsHere(x)&&!ADS[x.rule].test(p.name.trim())))).map(p=>p.id); }
      if(!s.ids.length){ s.end=true; break; }
      const r=await api('/discover/'+type,{watch_region:s.c,with_watch_providers:s.ids.join('|'),with_watch_monetization_types:'flatrate|free|ads',
        with_genres:genre,sort_by:sort.startsWith('date')?date+'.desc':sort,page:++s.page,language:'en-AU',[date+'.lte']:today,'vote_count.gte':sort.startsWith('vote')?200:sort.startsWith('date')?5:''});
      s.buf=r.results; if(s.page>=Math.min(r.total_pages,500)) s.end=true; } };
  return { items:[], done:false, async more(n=20){
    const got=[];
    for(let tries=0;got.length<n&&tries<6;tries++){
      const batch=[];
      while(batch.length<n){ await Promise.all(srcs.map(refill));
        const s=srcs.filter(x=>x.buf.length).sort((a,b)=>{const p=val(a.buf[0]),q=val(b.buf[0]);return p<q?1:p>q?-1:0;})[0];
        if(!s){ this.done=true; break; }
        const x=s.buf.shift(); if(!seen.has(x.id)){ seen.add(x.id); batch.push(slim({...x,media_type:type})); } }
      // keep only titles really included with a service (TMDB can mix in rent/buy)
      const ok=await Promise.all(batch.map(async t=>found(await offers(t),list).length>0));
      got.push(...batch.filter((t,i)=>ok[i])); if(this.done) break;
    }
    this.items.push(...got); return got; } };
}
// Who made it: a movie's directors, or a show's creators (shows change director from one episode to the next).
const makers=(d,type)=>{ const seen=new Set(); return (type==='tv'?d.created_by||[]:(d.credits?.crew||[]).filter(c=>c.job==='Director')).filter(c=>c.id&&!seen.has(c.id)&&seen.add(c.id)); };
/* What someone has acted in, directed or created, best known first. Talk shows and brief TV appearances as themselves are
   left out; one-off guest roles, and films where they're themselves, go last.
   For people known as directors, what they directed comes before what they appeared in. */
function rolesOf(p){
  const seen=new Map(), directs=p.known_for_department==='Directing';
  for(const x of [...p.combined_credits?.cast||[],...(p.combined_credits?.crew||[]).filter(c=>/^(co-)?(director|creator)$/i.test(c.job||''))]){
    if(!/^(movie|tv)$/.test(x.media_type)||x.adult||(x.genre_ids||[]).some(g=>g===10767||g===10763)||/archive footage/i.test(x.character||'')) continue;
    const self=/^(self|himself|herself|themselves)\b/i.test((x.character||'').trim()), tv=x.media_type==='tv', eps=x.episode_count||0;
    if(self&&tv&&eps<6) continue;
    const k=x.media_type+x.id, minor=+(self||(tv&&eps<3&&!/creator/i.test(x.job||''))||(directs&&!x.job)), was=seen.get(k);
    if(!was||minor<was.minor) seen.set(k,{t:slim(x),minor,votes:x.vote_count||0});
  }
  return [...seen.values()].sort((a,b)=>a.minor-b.minor||b.votes-a.votes).map(x=>x.t);
}
const person=id=>once('pp/'+id,()=>api('/person/'+id,{language:'en-AU',append_to_response:'combined_credits'}));
// Checks them a batch at a time. each(found, checked, total, failed) can return false to stop.
async function onServices(ts,list,each){
  let failed=0;
  for(let i=0;i<ts.length;i+=28){
    const some=ts.slice(i,i+28), ok=await Promise.all(some.map(async t=>{ try{ return found(await offers(t),list).length>0; }catch(e){ failed++; return false; } }));
    if(each(some.filter((t,j)=>ok[j]),Math.min(i+28,ts.length),ts.length,failed)===false) return;
  }
  if(!ts.length) each([],0,0,0);
}
const subscribed=()=>inUse().filter(s=>s.status==='have').sort(order);
const roleNote=(name,shown,at,total,failed)=>at<total?`Checking… ${at} of ${total}`:failed?`${failed} title${failed===1?'':'s'} couldn't be checked. Try again shortly.`:shown?'':`Nothing with ${name} is on your services right now.`;
function ranges(ns){ const o=[]; ns.sort((a,b)=>a-b).forEach(n=>{ const l=o[o.length-1]; l&&l[1]===n-1?l[1]=n:o.push([n,n]); }); return o.map(([a,b])=>a===b?a:a+'–'+b).join(', '); }
// Which seasons each service has, in words: {serviceId: "Seasons 1–2 of 4"}. Empty if there's only one season, or it can't be checked.
async function seasonsOn(id,seasons,f){
  const ns=(seasons||[]).map(s=>s.season_number).filter(n=>n>0); if(ns.length<2) return {};
  const per=await Promise.all(ns.map(n=>once(`se/${id}/${n}`,()=>api(`/tv/${id}/season/${n}/watch/providers`)).then(r=>({n,f:found(withPlex(r.results||{},'tv',id,n),f)})).catch(()=>null)));
  if(per.includes(null)) return {};
  return Object.fromEntries(f.map(s=>{ const have=per.filter(p=>p.f.some(x=>x.id===s.id)).map(p=>p.n);
    return [s.id,!have.length?'':have.length===ns.length?'All seasons':'Season'+(have.length>1?'s ':' ')+ranges(have)+' of '+ns.length]; }));
}
