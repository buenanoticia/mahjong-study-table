'use strict';

// Only the relay access token lives here. Provider API keys belong on the relay.
// No class instance, token, or provider response is stored in a game/save file.
const TILE = /^(?:[mps][1-9]|z[1-7])_?\*?[+=-]?$/;
const HAND = /^(?:[mpsz0-9,*+=-])*$/;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
const capText = (value, max=1200) => typeof value === 'string' ? value.slice(0,max) : '';
const lines = (value,max=12) => Array.isArray(value) ? value.slice(0,max).filter(x=>typeof x==='string').map(x=>capText(x)) : [];
const num = (value,min,max,fallback=0) => Number.isFinite(value)&&value>=min&&value<=max ? value : fallback;
const tiles = value => Array.isArray(value) ? value.slice(0,40).filter(p=>typeof p==='string'&&TILE.test(p)) : [];
const melds = value => Array.isArray(value) ? value.slice(0,4).filter(p=>typeof p==='string'&&/^[mpsz][1-9+=-]{3,7}$/.test(p)) : [];

function normalizeRelayUrl(value) {
  if(typeof value!=='string'||!value.trim())return '';
  let url;try{url=new URL(value.trim());}catch{throw new Error('中継サーバーのURLを確認してください。');}
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if(url.protocol!=='https:'&&!(local&&url.protocol==='http:'))throw new Error('中継サーバーにはHTTPSのURLを指定してください。ローカル開発はlocalhostを利用できます。');
  if(url.username||url.password||url.search||url.hash)throw new Error('URLに認証情報・クエリー・フラグメントを含めないでください。');
  return url.href.replace(/\/+$/,'');
}
function publicPreferences(value={}) {
  if(!value||typeof value!=='object')value={};
  let baseUrl='';try{baseUrl=normalizeRelayUrl(value.ai?.baseUrl||'');}catch{}
  const modelId=typeof value.ai?.modelId==='string'&&MODEL.test(value.ai.modelId)?value.ai.modelId:'';
  return {hint:!!value.hint,ai:{baseUrl,modelId,modelLabel:modelId?capText(value.ai?.modelLabel,100):''}};
}
function publicContext(value={}) {
  if(!value||typeof value!=='object')value={};
  return {
    seat:num(value.seat,0,3), roundWind:num(value.roundWind,0,3),
    discards:Array.from({length:4},(_,i)=>tiles(value.discards?.[i])),
    melds:Array.from({length:4},(_,i)=>melds(value.melds?.[i])),
    riichi:Array.from({length:4},(_,i)=>!!value.riichi?.[i]),
    doraIndicators:tiles(value.doraIndicators).slice(0,5),
    remaining:num(value.remaining,0,70),
    points:Array.from({length:4},(_,i)=>num(value.points?.[i],-1000000,1000000,30000)),
    safeTiles:Array.from({length:4},(_,i)=>tiles(value.safeTiles?.[i])),
  };
}
function candidate(value={}) {
  return {tile:TILE.test(value.tile||'')?value.tile:'',shanten:num(value.shanten,0,8),ukeire:num(value.ukeire,0,136),kinds:num(value.kinds,0,34),
    acceptance:Array.isArray(value.acceptance)?value.acceptance.slice(0,34).filter(x=>TILE.test(x?.tile||'')).map(x=>({tile:x.tile,count:num(x.count,0,4)})):[],
    risk:{label:capText(value.risk?.label,100),reasons:lines(value.risk?.reasons)},reasons:lines(value.reasons)};
}
function recommendation(value={}) {
  return {verdict:capText(value.verdict,100),recommended:!!value.recommended,reasons:lines(value.reasons),beforeShanten:num(value.beforeShanten,-1,8),afterShanten:num(value.afterShanten,-1,8)};
}
function createAnalysis(input={}) {
  if(!['deal','review','call'].includes(input.kind))throw new Error('この場面では外部AI解説を依頼できません。');
  if(typeof input.handString!=='string'||!input.handString||input.handString.length>150||!HAND.test(input.handString))throw new Error('解説する手牌が不正です。');
  const result={kind:input.kind,handString:input.handString,context:publicContext(input.context)};
  if(input.chosenTile&&TILE.test(input.chosenTile))result.chosenTile=input.chosenTile;
  if(input.kind==='call'){
    if(input.offeredTile&&TILE.test(input.offeredTile))result.offeredTile=input.offeredTile;
    if(Number.isInteger(input.fromSeat)&&input.fromSeat>=0&&input.fromSeat<=3)result.fromSeat=input.fromSeat;
    result.isChankan=!!input.isChankan;
  }
  if(Array.isArray(input.candidates))result.candidates=input.candidates.slice(0,14).map(candidate).filter(c=>c.tile);
  if(input.plan)result.plan={title:capText(input.plan.title,200),lines:lines(input.plan.lines),targets:Array.isArray(input.plan.targets)?input.plan.targets.slice(0,8).map(t=>({name:capText(t.name,100),reason:capText(t.reason)})):[]};
  if(Array.isArray(input.callOptions))result.callOptions=input.callOptions.slice(0,8).filter(x=>melds([x?.meld]).length).map(x=>({meld:x.meld,label:capText(x.label,100),recommendation:recommendation(x.recommendation)}));
  return result;
}
function analysisPrompt(input){
  const analysis=createAnalysis(input);
  return 'あなたは最高位戦の通常ルールを学ぶ人向けの麻雀コーチです。以下の局面について、配牌の方針／打牌候補／鳴きの判断を日本語で簡潔に説明してください。候補のシャンテン数と受け入れ枚数は内蔵エンジンの計算値なので改変しないでください。受け入れは未見枚数の上限で、山の実数ではありません。他家の手牌は不明です。確定情報と推測を区別し、公開情報だけで守備も考えてください。意見が内蔵順位と違う場合は理由を示し、計算値を変更せずに説明してください。\n\n'+JSON.stringify(analysis,null,2);
}

class AIClient {
  #token=''; #baseUrl=''; #fetch; #controller=null; #timeout;
  constructor({fetchImpl,timeoutMs=45000}={}) {this.#fetch=fetchImpl||((...args)=>fetch(...args));this.#timeout=timeoutMs;}
  get baseUrl(){return this.#baseUrl;}
  get connected(){return !!(this.#baseUrl&&this.#token);}
  configure({baseUrl,token}) {
    const url=normalizeRelayUrl(baseUrl);
    if(!url)throw new Error('中継サーバーのURLを入力してください。');
    if(typeof token!=='string'||!token.trim()||token.length>2048)throw new Error('中継サーバーのアクセストークンを入力してください。');
    this.cancel();this.#baseUrl=url;this.#token=token.trim();
  }
  clear(){this.cancel();this.#token='';this.#baseUrl='';}
  cancel(){if(this.#controller)this.#controller.abort();this.#controller=null;}
  async #request(path,body){
    if(!this.connected)throw new Error('設定で中継サーバーに接続してください。再読み込み後はアクセストークンの再入力が必要です。');
    this.cancel();const controller=new AbortController();this.#controller=controller;
    let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;controller.abort();},this.#timeout);
    try{
      const response=await this.#fetch(this.#baseUrl+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+this.#token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:controller.signal,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
      if(controller.signal.aborted)throw new Error('aborted');
      if(!response.ok){const errors={401:'アクセストークンが正しくありません。設定から接続し直してください。',403:'このサイトからの接続が許可されていません。中継サーバーの許可URLを確認してください。',413:'解説データが大きすぎます。',429:'利用回数の上限です。しばらくしてから再依頼してください。',502:'外部AIが応答できませんでした。モデル・API設定を確認してください。',504:'外部AIの応答が時間内に届きませんでした。'};throw new Error(errors[response.status]||'中継サーバーに接続できませんでした。設定と稼働状況を確認してください。');}
      const raw=await response.text();if(raw.length>100000)throw new Error('応答が長すぎます。');
      let data;try{data=JSON.parse(raw);}catch{throw new Error('中継サーバーの応答形式が不正です。');}
      if(controller.signal.aborted)throw new Error('aborted');
      return data;
    }catch(error){
      if(controller.signal.aborted){const failure=new Error(timedOut?'応答を待つ時間が長いため中止しました。内蔵解説で対局を続けられます。':'解説の依頼を中止しました。');failure.name=timedOut?'TimeoutError':'AbortError';throw failure;}
      if(error instanceof TypeError)throw new Error('通信できませんでした。中継サーバーのURL・HTTPS・接続許可を確認してください。');
      throw error;
    }finally{clearTimeout(timer);if(this.#controller===controller)this.#controller=null;}
  }
  async listModels(){
    const data=await this.#request('/models');
    if(!Array.isArray(data.models))throw new Error('モデル一覧の応答形式が不正です。');
    return data.models.slice(0,100).filter(m=>m&&MODEL.test(m.id||'')&&typeof m.label==='string').map(m=>({id:m.id,label:capText(m.label,100),provider:capText(m.provider,40),model:capText(m.model,160)}));
  }
  async explain(modelId,input){
    if(typeof modelId!=='string'||!MODEL.test(modelId))throw new Error('利用する解説モデルを選んでください。');
    const analysis=createAnalysis(input);
    const data=await this.#request('/explain',{modelId,analysis});
    if(typeof data.text!=='string'||!data.text.trim()||data.text.length>30000||data.modelId!==modelId)throw new Error('解説の応答形式が不正です。');
    return {text:data.text,modelId,modelLabel:capText(data.modelLabel,100)||modelId};
  }
}
module.exports={AIClient,normalizeRelayUrl,publicPreferences,publicContext,createAnalysis,analysisPrompt};
