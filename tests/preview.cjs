const {JSDOM}=require("jsdom"), fs=require("fs"), assert=require("node:assert/strict");
// 合成两个组，故意让标题前缀与官方组名不同，防止按标题误归组。
function group(name, groupId, count) {
  return {name, groupId, totalReleases:count, items:Array.from({length:count},(_,i)=>({
    releaseId:groupId+i, title:"[Alias] Example "+i, episodeKey:String(count-i), size:1024,
    publishedAt:Date.now()-7*86400000, language:["EN"], subtitle:"INTERNAL", resolution:"1080p",
    magnet:"magnet:?xt=urn:btih:"+"0".repeat(40)
  }))};
}
const data={data:{groups:[group("ToonsHub","A",1),group("Kirara Fantasia","B",2)]}};
const rows=data.data.groups.flatMap(g=>g.items.map(r=>({...r,id:r.releaseId,fileSize:r.size,episode:Number(r.episodeKey),groupName:g.name,groupId:g.groupId,hasMagnetLink:true})));
const script=fs.readFileSync("AniBT.user.js","utf8");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const fixture='<main><div data-testid="anime-expansion-body"><a href="/anime/507527">详情</a><div class="grid"><div><div id="column"><div id="head">全部字幕组<span class="num">3</span></div><div class="overflow-y-auto">'+rows.map(r=>'<div data-testid="release-row" data-release-id="'+r.id+'"><a class="anibt-rr-title">'+r.title+'</a><button data-testid="release-copy-magnet" aria-label="磁力"></button></div>').join('')+'</div></div></div></div></div></main>';
async function test(mode){
 const dom=new JSDOM(fixture,{url:'https://anibt.net/',runScripts:'outside-only',pretendToBeVisual:true}), w=dom.window,d=w.document;
 try {
 const q=s=>d.querySelector(s), qa=s=>[...d.querySelectorAll(s)], btn=()=>qa('.anibt-preview-groups button'), group=()=>btn().find(b=>b.textContent.includes("Kirara Fantasia"));
 let requests=0, result=structuredClone(data);
 if(mode==='partial')result.data.groups[1].totalReleases=50;
 Object.assign(w,{GM_getValue:(k,v)=>v,GM_setValue(){},GM_registerMenuCommand(){},ResizeObserver:class{observe(){}disconnect(){}},fetch:async url=>{requests++;assert.equal(url,'https://anibt.net/api/anime/groups?bgmId=507527');return {ok:true,json:async()=>result}}});
 w.HTMLElement.prototype.scrollIntoView=()=>{};
 const props={releasesResult:{byEpisode:{1:[...rows]}},selectedGroupId:null,selectedGroupName:null};
 const publishedAt=Date.now()-60000; if(mode==='long')for(let i=0;i<64;i++)props.releasesResult.byEpisode[1].push({...rows[1],id:'extra'+i,publishedAt,language:['CHS']});
 if(mode!=='fallback'&&mode!=='partial')q('#column').__reactFiber$test={memoizedProps:props};
 if(mode==='native')q('.grid').insertAdjacentHTML('afterbegin','<div><button role="checkbox" aria-label="订阅"></button><button>全部字幕组</button></div>');
 w.eval(script);
 await sleep(390);
 if(mode==='native'){assert.equal(btn().length,0);assert.equal(requests,0);assert.equal(qa('.anibt-bulk-toolbar').length,1);return;}
 assert.equal(btn().length,3);assert.equal(requests,['partial','fallback'].includes(mode)?1:0);assert.equal(q('#head').classList.contains('anibt-preview-replaced'),true);
 assert.equal(group().querySelector('.num').textContent,mode==='long'?'66':mode==='partial'?'2/50':'2');
 if(mode==='long')assert.equal(group().querySelector('[data-chinese=true]').textContent,'64');
 group().click();
 const count=mode==='long'?66:2;
 assert.equal(qa('.anibt-preview-release').length,count);
 assert.equal(qa('.anibt-bulk-toolbar').length,1);
 assert.equal(q('.anibt-preview-release a').pathname,'/release/'+(mode==='long'?'extra0':rows[1].id));
 q('.anibt-bulk-toolbar-label button').click(); await sleep(10);
 assert.equal(q('.anibt-bulk-toolbar .num').textContent,'已选 '+count+' / '+count+' 条');
 assert.equal(qa('.anibt-preview-results button[aria-checked=true]').length,count);
 if(mode==='partial') assert.equal(q('.anibt-bulk-toolbar-label span').textContent,'全选已显示');
 let search=q('input');search.value='ToonsHub';search.dispatchEvent(new w.Event('input'));
 assert.match(q('.anibt-bulk-search-count').textContent,/匹配 0 条/);
 btn()[0].click();
 assert.equal(qa('.anibt-preview-release').length,0);assert.equal(qa('.overflow-y-auto.anibt-preview-replaced').length,0);
 assert.equal(qa('.anibt-bulk-check[aria-checked=true]').length,0);
 if(mode==='normal'){
 group().click();q('main a').href='/anime/617273'; await sleep(370);
 assert.equal(btn()[0].getAttribute('aria-pressed'),'true');
 group().click();q('.grid').insertAdjacentHTML('afterbegin','<div class="native"></div>');await sleep(370);
 assert.equal(btn().length,0);assert.equal(qa('.anibt-preview-replaced').length,0);
 }
 w.dispatchEvent(new w.Event('anibt-recent-updates:dispose'));assert.equal(qa('.anibt-bulk-ui,.anibt-preview-replaced').length,0);
 } finally {w.close()}
}
Promise.all(['normal','long','native','fallback','partial'].map(async mode=>{await test(mode);console.log('PASS',mode)})).catch(e=>{console.error(e);process.exitCode=1});
