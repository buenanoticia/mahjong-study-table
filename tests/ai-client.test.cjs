'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {AIClient,normalizeRelayUrl,publicPreferences,createAnalysis,analysisPrompt}=require('../src/ai-client');
const response=(value,status=200)=>({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(value)});
function analysis(kind='review'){
  return {kind,handString:'m123456p123s56z11s9',context:{seat:0,roundWind:0,discards:[['m2_'],[],[],[]],melds:[[],[],[],[]],riichi:[false,false,false,false],doraIndicators:['m9'],remaining:60,points:[30000,30000,30000,30000]},chosenTile:'s9_',candidates:[{tile:'s9',shanten:0,ukeire:8,kinds:2,acceptance:[{tile:'s4',count:4},{tile:'s7',count:4}],risk:{label:'未確定',reasons:['公開情報だけの推測']},reasons:['両面待ちを維持']} ]};
}
function configured(fetchImpl,options={}){const client=new AIClient({fetchImpl,...options});client.configure({baseUrl:'https://relay.example/api/',token:'relay-secret-marker'});return client;}

test('relay accepts HTTPS or loopback only and rejects URL credentials',()=>{
  assert.equal(normalizeRelayUrl('https://relay.example/api/'),'https://relay.example/api');
  assert.equal(normalizeRelayUrl('http://127.0.0.1:8787/'),'http://127.0.0.1:8787');
  for(const url of ['http://relay.example','https://user:password@relay.example','https://relay.example/?token=x','https://relay.example/#secret','javascript:alert(1)'])assert.throws(()=>normalizeRelayUrl(url));
});
test('preferences contain only nonsecret settings, including imported unknown fields',()=>{
  const value=publicPreferences({hint:true,apiKey:'provider-secret',ai:{baseUrl:'https://relay.example',modelId:'openai:gpt-example',modelLabel:'Example',token:'relay-secret',apiKey:'provider-secret',nested:{key:'secret'}}});
  assert.deepEqual(value,{hint:true,ai:{baseUrl:'https://relay.example',modelId:'openai:gpt-example',modelLabel:'Example'}});
  assert.ok(!JSON.stringify(value).includes('secret'));
});
test('payload is an explicit public-data allowlist, not a game snapshot',()=>{
  const value=analysis();value.wall=['hidden-wall-marker'];value.players=[{hand:'hidden-hand-marker'}];value.notes=['private-note-marker'];value.context.wall=['hidden-wall-marker'];value.context.shoupai=['hidden-hand-marker'];value.candidates[0].debug={secret:'debug-secret-marker'};value.candidates[0].risk.details=[{hand:'hidden-hand-marker'}];
  const result=createAnalysis(value),serialized=JSON.stringify(result);
  for(const marker of ['hidden-wall-marker','hidden-hand-marker','private-note-marker','debug-secret-marker'])assert.ok(!serialized.includes(marker));
  assert.equal(result.handString,value.handString);assert.equal(result.chosenTile,'s9_');assert.equal(result.candidates[0].ukeire,8);
  assert.deepEqual(Object.keys(result.context).sort(),['seat','roundWind','discards','melds','riichi','doraIndicators','remaining','points','safeTiles'].sort());
});
test('calls and initial plans retain structured rationale without unknown metadata',()=>{
  const call=analysis('call');call.callOptions=[{meld:'m123-',label:'チー',recommendation:{verdict:'見送り',recommended:false,beforeShanten:2,afterShanten:1,reasons:['役が不確実'],hidden:'secret'}}];
  assert.equal(createAnalysis(call).callOptions[0].recommendation.afterShanten,1);
  const deal=analysis('deal');deal.plan={title:'門前リーチ',lines:['ドラを活かす'],targets:[{name:'リーチ',reason:'門前を保つ',secret:'omitted'}],apiKey:'secret'};
  assert.ok(!JSON.stringify(createAnalysis(deal)).includes('secret'));
  assert.match(analysisPrompt(deal),/未見枚数の上限/);
});
test('no network request happens until an explicit model-list or explanation call',async()=>{
  let calls=0;const client=configured(async()=>{calls++;return response({models:[{id:'openai:test',label:'Test',provider:'openai',model:'test'}]});});
  assert.equal(calls,0);const models=await client.listModels();assert.equal(calls,1);assert.equal(models[0].id,'openai:test');
  assert.equal(JSON.stringify(client),'{}','private token fields must not serialize');client.clear();assert.equal(client.connected,false);
});
test('model list is authenticated, credentials omitted, redirects refused',async()=>{
  let seen;const client=configured(async(url,options)=>{seen={url,options};return response({models:[{id:'openai:test',label:'Test',provider:'openai',model:'test'},{id:'<img>',label:'invalid'}]});});
  assert.equal((await client.listModels()).length,1);assert.equal(seen.url,'https://relay.example/api/models');
  assert.equal(seen.options.headers.Authorization,'Bearer relay-secret-marker');assert.equal(seen.options.credentials,'omit');assert.equal(seen.options.redirect,'error');assert.equal(seen.options.cache,'no-store');assert.equal(seen.options.body,undefined);
});
test('explanation sends chosen model and precomputed analysis without the token in its body',async()=>{
  let seen;const client=configured(async(url,options)=>{seen={url,options};return response({text:'両面を残す理由です。',modelId:'openai:test',modelLabel:'Test model'});});
  const result=await client.explain('openai:test',analysis());
  const body=JSON.parse(seen.options.body);assert.equal(seen.url,'https://relay.example/api/explain');assert.equal(body.modelId,'openai:test');assert.equal(body.analysis.candidates[0].ukeire,8);assert.ok(!seen.options.body.includes('relay-secret-marker'));assert.equal(result.text,'両面を残す理由です。');
});
test('HTTP failure text never reflects upstream response body or credential',async()=>{
  const client=configured(async()=>response({error:'sk-provider-secret upstream'},401));
  await assert.rejects(client.explain('openai:test',analysis()),error=>/アクセストークン/.test(error.message)&&!error.message.includes('sk-provider-secret'));
});
test('canceled request ignores a late response even if transport does not honor abort',async()=>{
  let finish;const client=configured(()=>new Promise(resolve=>{finish=resolve;}));
  const promise=client.explain('openai:test',analysis());client.cancel();finish(response({text:'old result',modelId:'openai:test',modelLabel:'Test'}));
  await assert.rejects(promise,error=>error.name==='AbortError');
});
test('request timeout returns a useful error and allows the next request',async()=>{
  let first=true;const client=configured(async(url,options)=>{
    if(first){first=false;return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('interrupted'))));}
    return response({models:[]});
  },{timeoutMs:5});
  await assert.rejects(client.listModels(),error=>error.name==='TimeoutError');assert.deepEqual(await client.listModels(),[]);
});
test('mismatched-model or invalid responses are rejected instead of mislabeled',async()=>{
  const client=configured(async()=>response({text:'wrong model result',modelId:'other:model',modelLabel:'Other'}));
  await assert.rejects(client.explain('openai:test',analysis()),/応答形式/);
});

function loadApplication() {
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
  const appPath=path.resolve(__dirname,'../src/app.js'),appRequire=createRequire(appPath),elements=new Map();
  const element=name=>{if(!elements.has(name))elements.set(name,{innerHTML:'',textContent:'',value:'',open:false,hidden:false,addEventListener(){},showModal(){this.open=true;},close(){this.open=false;}});return elements.get(name);};
  let pendingResolve;
  class DeferredClient {
    constructor(){this.connected=true;this.baseUrl='https://relay.example';}
    cancel(){} clear(){this.connected=false;}
    explain(){return new Promise(resolve=>{pendingResolve=resolve;});}
  }
  class InertGame {constructor({onChange}={}){this.onChange=onChange;}start(){}destroy(){}exportSave(){return null;}}
  const context={require:name=>name==='./game'?{MahjongGame:InertGame}:name==='./ai-client'?{...appRequire(name),AIClient:DeferredClient}:appRequire(name),document:{querySelector:element,addEventListener(){}},window:{addEventListener(){}},localStorage:{getItem(){return null;},setItem(){}},console,setTimeout(){return 1;},clearTimeout(){},queueMicrotask(){},URL,Blob,Date};
  vm.runInNewContext(fs.readFileSync(appPath,'utf8')+`\nglobalThis.testApp={onChange,requestExternal,currentExternalAnalysis,snapshotData,renderAiSettings,getResult:()=>externalResult,setState:x=>state=x,setPreferences:x=>preferences=x};`,context,{filename:appPath});
  return {app:context.testApp,element,resolve:value=>pendingResolve(value)};
}
function appState(){
  const value=analysis();
  return {phase:'review',eventNumber:8,roundWind:0,handNumber:1,honba:0,riichiSticks:0,humanSeat:0,remaining:60,doraIndicators:['m9'],handString:'m123456p123s56z11',drawnTile:null,context:value.context,
    review:{before:{handString:value.handString,context:value.context,legalDiscards:['s9_','m1','m2','s5','z1']},chosenTile:'m1'},
    legal:{discards:[],riichiDiscards:[],kans:[],calls:[]},players:[0,1,2,3].map(seat=>({id:seat,seat,name:'Player',human:seat===0,river:seat===0?['m1']:[],melds:[],handCount:13,score:30000,riichi:false}))};
}
const configuredPreferences={hint:false,ai:{baseUrl:'https://relay.example',modelId:'openai:test',modelLabel:'Test'}};

test('app request uses the pre-discard hand and only three candidates plus the chosen move',()=>{
  const {app}=loadApplication();const value=appState();value.players[1].hand=['opponent-hidden-marker'];value.wall=['wall-hidden-marker'];
  app.setState(value);const result=app.currentExternalAnalysis();
  assert.equal(result.handString,value.review.before.handString);assert.ok(result.candidates.length<=4);assert.ok(result.candidates.some(c=>c.tile==='m1'));assert.ok(!JSON.stringify(result).includes('hidden-marker'));
});
test('changing the decision cancels display of a late external response',async()=>{
  const {app,element,resolve}=loadApplication();const value=appState();app.setState(value);app.setPreferences(configuredPreferences);
  const waiting=app.requestExternal();assert.equal(app.getResult().status,'loading');
  app.onChange({...value,eventNumber:9,phase:'turn'});
  resolve({text:'stale-result-marker',modelId:'openai:test',modelLabel:'Test'});await waiting;
  assert.equal(app.getResult(),null);assert.ok(!element('#coach').innerHTML.includes('stale-result-marker'));
});
test('external response is plain escaped text and is not included in exported saves',async()=>{
  const {app,element,resolve}=loadApplication();app.setState(appState());app.setPreferences({...configuredPreferences,providerKey:'secret-marker',ai:{...configuredPreferences.ai,token:'secret-marker'}});
  const waiting=app.requestExternal();resolve({text:'<img src=x onerror=alert(1)> response-marker',modelId:'openai:test',modelLabel:'Test'});await waiting;
  assert.ok(element('#coach').innerHTML.includes('&lt;img'));assert.ok(!element('#coach').innerHTML.includes('<img'));
  const serialized=JSON.stringify(app.snapshotData());assert.ok(!serialized.includes('response-marker'));assert.ok(!serialized.includes('secret-marker'));
  assert.ok(!app.renderAiSettings().includes('secret-marker'));
});

test('browser client public payload is accepted by the actual relay contract',async()=>{
  const {createHandler}=await import('../server/worker.mjs');
  const token='local-test-token-12345678901234567890';
  const handler=createHandler({fetchImpl:async()=>new Response(JSON.stringify({output:[{type:'message',content:[{type:'output_text',text:'両面を残す補足解説。'}]}]}),{status:200})});
  const env={ACCESS_TOKEN:token,ALLOWED_ORIGINS:'https://buenanoticia.github.io',OPENAI_API_KEY:'provider-test-key',AI_MODELS_JSON:JSON.stringify([{id:'openai:test',label:'Test',provider:'openai',model:'test'}])};
  const client=new AIClient({fetchImpl:(url,options)=>handler(new Request(url,{...options,headers:{...options.headers,Origin:'https://buenanoticia.github.io'}}),env)});
  client.configure({baseUrl:'https://relay.example',token});assert.equal((await client.listModels())[0].id,'openai:test');
  const {app}=loadApplication();app.setState(appState());const result=await client.explain('openai:test',app.currentExternalAnalysis());assert.equal(result.text,'両面を残す補足解説。');
  const call=analysis('call');call.offeredTile='s4';call.fromSeat=3;call.isChankan=false;call.callOptions=[{meld:'s4-56',label:'チー',recommendation:{verdict:'見送り',recommended:false,reasons:['役を確認'],beforeShanten:1,afterShanten:0}}];
  assert.equal((await client.explain('openai:test',call)).modelLabel,'Test');
});
