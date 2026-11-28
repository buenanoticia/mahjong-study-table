'use strict';
const Majiang = require('@kobalab/majiang-core');
const { MahjongGame } = require('./game');
const Coach = require('./coach');
const Tiles = require('./tiles');
const {AIClient,normalizeRelayUrl,publicPreferences,createAnalysis,analysisPrompt}=require('./ai-client');
const {tileName,tileGlyph,normalizeTile,tilesFromHand,meldTiles,doraFromIndicator} = Tiles;
const KEY = 'mahjong-study-table-v1';
const WINDS = ['東','南','西','北'];
const $ = s => document.querySelector(s);
const escape = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const format = n => Number(n || 0).toLocaleString('ja-JP');
const shantenLabel = n => !Number.isFinite(n) ? '不明' : n < 0 ? '和了形' : n === 0 ? 'テンパイ' : `${n}シャンテン`;
let game, state, selected=null, declaringRiichi=false, hintOpen=false, toastTimer;
let sessionId=Date.now().toString(36), history=[], preferences=publicPreferences(), lastStateKey='', savedGame=null, cache=new Map();
let savingEnabled=true;
const aiClient=new AIClient();
let aiModels=[], aiConnectionBusy=false, aiConnectionMessage='', externalResult=null, externalSequence=0, externalStateKey='';

function showWarning(message){$('#save-warning').textContent=message;$('#save-warning').hidden=false;}
function toast(message){$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,3500);}
function validHistory(records){
  if(!Array.isArray(records)||records.length>400)throw new Error('復習データの形式が不正です');
  for(const h of records){
    if(!h||typeof h.id!=='string'||h.id.length>400||typeof h.hand!=='string'||h.hand.length>150||!Array.isArray(h.candidates)||h.candidates.length>3||typeof h.round!=='string'||typeof h.time!=='string')throw new Error('復習データの形式が不正です');
    for(const c of [...h.candidates,...(h.chosenCandidate?[h.chosenCandidate]:[])]){
      if(!c||normalizeTile(c.tile)==='_'||!Number.isInteger(c.shanten)||c.shanten<0||c.shanten>8||!Number.isInteger(c.ukeire)||c.ukeire<0||c.ukeire>136||!Number.isInteger(c.kinds)||c.kinds<0||c.kinds>34||!Array.isArray(c.acceptance)||!Array.isArray(c.reasons)||c.reasons.some(x=>typeof x!=='string'))throw new Error('復習候補の形式が不正です');
      for(const a of c.acceptance)if(normalizeTile(a.tile)==='_'||!Number.isInteger(a.count)||a.count<0||a.count>4)throw new Error('受け入れ枚数が不正です');
      if(c.risk?.reasons&&!Array.isArray(c.risk.reasons))throw new Error('守備情報の形式が不正です');
    }
    h.note=typeof h.note==='string'?h.note.slice(0,3000):'';
  }
  return records;
}
function readSaved(){
  try{const raw=localStorage.getItem(KEY);if(!raw)return;const data=JSON.parse(raw);if(data.version!==1)return;
    history=validHistory(data.history||[]);preferences=publicPreferences(data.preferences);savedGame=data.game;sessionId=data.sessionId||sessionId;
  }catch(e){showWarning('保存データを読み込めませんでした。新しい半荘で開始します。');}
}
function snapshotData(){
  const boundary=game?.exportSave();
  if(boundary)savedGame=boundary;
  return {version:1,exportedAt:new Date().toISOString(),sessionId,preferences:publicPreferences(preferences),history,game:savedGame};
}
function persist(){
  if(!game || !savingEnabled)return;
  try{localStorage.setItem(KEY,JSON.stringify(snapshotData()));$('#save-status').textContent='このブラウザーに自動保存済み';}
  catch(e){showWarning('ブラウザーへの自動保存ができません。「設定・保存」からJSONを書き出してください。');}
}
function publicAnalysis(hand,context,legal){
  const key=JSON.stringify([hand,context,legal]);if(cache.has(key))return cache.get(key);
  const result=Coach.rankDiscards(hand,context,legal);
  if(cache.size>70)cache.clear();cache.set(key,result);return result;
}
function onChange(next){
  const nextKey=aiDecisionKey(next);
  if(externalStateKey!==nextKey){invalidateExternal();externalStateKey=nextKey;}
  state=next;
  const key=`${state.phase}|${state.handString}`;
  if(key!==lastStateKey){selected=null;declaringRiichi=false;hintOpen=false;lastStateKey=key;}
  try{rememberReview();render();}catch(error){console.error(error);$('#coach').innerHTML=`<div class="error-box"><h2>表示を更新できませんでした</h2><p>${escape(error.message)}</p><p>保存データを書き出してから再読み込みしてください。</p></div>`;}
  queueMicrotask(persist);
}
function startNew(){
  invalidateExternal();
  if(game)game.destroy();savedGame=null;sessionId=Date.now().toString(36);cache.clear();lastStateKey='';
  game=new MahjongGame({onChange});game.start();persist();
}
function act(action){
  if(!game)return;try{game.action(action);}catch(error){console.error(error);toast(`操作を続けられませんでした：${error.message}`);}
}
function currentReview(){
  if(!state?.review)return null;
  const r=state.review,b=r.before||{};
  const hand=b.handString||r.handString;
  const context=b.context||r.context||state.context;
  const legal=b.legalDiscards||r.legalDiscards;
  if(!hand)return null;
  return {hand,context,legal,chosen:r.chosenTile||r.tile,riichi:r.riichi,candidates:publicAnalysis(hand,context,legal)};
}
function rememberReview(){
  if(state.phase!=='review')return;
  const r=currentReview();if(!r)return;
  const key=`${sessionId}:${state.roundWind}:${state.handNumber}:${state.honba}:${(state.players?.[state.humanSeat]?.river||[]).length}:${r.hand}:${r.chosen}`;
  if(history.some(h=>h.id===key))return;
  const top=r.candidates[0], chosen=r.candidates.find(c=>normalizeTile(c.tile)===normalizeTile(r.chosen));
  history.push({id:key,time:new Date().toISOString(),round:roundLabel(),hand:r.hand,context:r.context,chosen:r.chosen,riichi:r.riichi,candidates:r.candidates.slice(0,3),chosenCandidate:chosen,delta:chosen&&top?chosen.ukeire-top.ukeire:0,shantenLoss:chosen&&top?chosen.shanten-top.shanten:0,note:''});
  history=history.slice(-400);
}
function roundLabel(){return state.round||`${WINDS[state.roundWind]||'東'}${state.handNumber??1}局 ${state.honba||0}本場`;}
function tileHTML(code,{button=false,index=-1,selectedTile=false,drawn=false,small=false,dora=false,staticTile=false,last=false}={}){
  const p=normalizeTile(code),suit={m:'man',p:'pin',s:'sou',z:'honor'}[p?.[0]]||'';
  const tags=[suit,p,'tile',dora?'dora':'',selectedTile?'selected':'',drawn?'drawn':'',String(code).includes('*')?'riichi-tile':'',/[+=-]/.test(code)?'called':'',String(code).includes('_')&&!button?'tsumogiri':'',staticTile?'static':'',last?'last':''].filter(Boolean).join(' ');
  const isLegal=!button||legalTiles().some(x=>normalizeTile(x)===p);
  const label=`${tileName(p)}${drawn?'、ツモ牌':''}${dora?'、ドラ':''}${!isLegal?'、今は選択不可':''}`;
  return `<${button?'button':'span'} class="${tags}" ${button?`data-tile-index="${index}" aria-pressed="${selectedTile}" ${!isLegal?'disabled':''}`:''} title="${escape(label)}" aria-label="${escape(label)}"><span class="glyph" aria-hidden="true">${tileGlyph(p)}</span><span class="tile-name" aria-hidden="true">${escape(tileName(p))}</span></${button?'button':'span'}>`;
}
function compactHand(hand){return `<div class="snapshot">${tilesFromHand(hand).map(p=>tileHTML(p,{staticTile:true})).join('')}</div>`;}
function renderMeld(m){const tiles=meldTiles(m);return `<span class="meld" title="${escape(m)}">${tiles.map(p=>tileHTML(p,{staticTile:true})).join('')}</span>`;}
function legalTiles(){return declaringRiichi?(state?.legal?.riichiDiscards||[]):(state?.legal?.discards||[]);}
function handTiles(){
  if(!state?.handString)return [];
  const sh=Majiang.Shoupai.fromString(state.handString), arr=[];
  for(const s of ['m','p','s','z'])for(let n=1;n<sh._bingpai[s].length;n++)for(let k=0;k<sh._bingpai[s][n];k++)arr.push(s+n);
  const drawn=state.drawnTile||sh._zimo;
  if(drawn&&drawn.length===2){const at=arr.lastIndexOf(normalizeTile(drawn));if(at>=0){arr.splice(at,1);arr.push(normalizeTile(drawn));}}
  return arr;
}
function chosenDiscardCode(){
  const arr=handTiles(),p=arr[selected];if(!p)return null;
  const possible=legalTiles().filter(x=>normalizeTile(x)===p);
  if(selected===arr.length-1 && state.drawnTile){return possible.find(x=>x.includes('_'))||possible[0];}
  return possible.find(x=>!x.includes('_'))||possible[0];
}
function render(){
  if(!state)return;
  if(!state.players?.length){$('#coach').innerHTML='<div class="coach-card"><h2>牌を準備しています…</h2></div>';return;}
  $('#history-count').textContent=history.length;
  const phases={deal:'配牌の方針を確認',turn:'あなたの打牌',review:'一時停止 · 打牌の振り返り',call:'一時停止 · 鳴きの判断',result:'局の結果',finished:'半荘終了',thinking:'AIが対局中',tenpai:'テンパイの宣言'};
  $('#round-strip').innerHTML=`<div class="round-strip"><div class="round-name"><h2>${escape(roundLabel())}</h2><span class="tag">供託 ${state.riichiSticks||0}本</span></div><span class="phase-label"><span class="notice-dot"></span>${phases[state.phase]||escape(state.phase)}</span></div>`;
  const players=state.players||[];
  const seat=state.humanSeat??0;
  $('#opponents').innerHTML=[(seat+3)%4,(seat+2)%4,(seat+1)%4].map((s,i)=>renderPlayer(players[s],['上家','対家','下家'][i])).join('');
  const indicators=state.doraIndicators||[];
  $('#table-info').innerHTML=`<div class="dora-line"><div><div class="small muted">ドラ表示牌</div><div>${indicators.map(p=>tileHTML(p,{staticTile:true})).join(' ')}</div></div><span class="muted">／</span><div><div class="small muted">ドラ</div><div>${indicators.map(p=>tileHTML(doraFromIndicator(p),{staticTile:true,dora:true})).join(' ')}</div></div></div><div class="wall-info"><span class="small muted">残りの山</span> <strong>${state.remaining??'—'}</strong> <span class="small">枚</span><div class="small muted">赤なし · 30,000点持ち</div></div>`;
  renderHuman(players[seat]);renderActions();renderCoach();
}
function renderPlayer(p,relation){
  if(!p)return '';
  const river=p.river||[],melds=p.melds||[],count=p.handCount??13;
  return `<article class="player-card ${p.seat===0?'dealer':''} ${state.lastEvent?.seat===p.seat?'active':''}"><div class="player-header"><div class="player-name"><span class="wind">${WINDS[p.seat]}</span>${escape(relation)} <span class="muted">AI</span></div><div class="score">${format(p.score)}${p.riichi?' <span class="tag amber">立直</span>':''}</div></div><div class="concealed" aria-label="手牌${count}枚 非公開">${Array.from({length:Math.min(count,14)},()=>'<i class="tile-back" aria-hidden="true"></i>').join('')}<span> ${count}枚</span></div><div class="river">${river.length?river.map((t,i)=>tileHTML(t,{last:i===river.length-1&&state.lastEvent?.seat===p.seat})).join(''):'<span class="river-empty">まだ捨て牌なし</span>'}</div>${melds.length?`<div class="melds">${melds.map(renderMeld).join('')}</div>`:''}</article>`;
}
function renderHuman(p){
  if(!p)return;
  const tiles=handTiles(),isTurn=state.phase==='turn',doras=(state.doraIndicators||[]).map(doraFromIndicator);
  const shanten=state.handString?Coach.studyShanten(Majiang.Shoupai.fromString(state.handString)):null;
  $('#human').innerHTML=`<div class="human-header"><div><span class="wind">${WINDS[state.humanSeat]}</span><strong>あなた</strong> ${p.riichi?'<span class="tag amber">立直中</span>':''} <span class="muted small">${state.humanSeat===0?'親':'子'}</span></div><div><strong class="score">${format(p.score)}</strong> <span class="tag">${shantenLabel(shanten)}</span></div></div><div class="human-river" aria-label="あなたの河">${p.river?.length?p.river.map(t=>tileHTML(t)).join(''):'<span class="small muted">あなたの河</span>'}</div>${p.melds?.length?`<div class="melds">${p.melds.map(renderMeld).join('')}</div>`:''}<div class="hand" aria-label="あなたの手牌">${tiles.map((t,i)=>tileHTML(t,{button:isTurn,index:i,selectedTile:selected===i,drawn:i===tiles.length-1&&!!state.drawnTile,dora:doras.includes(t),staticTile:!isTurn})).join('')}</div><p class="hand-hint">${isTurn?(declaringRiichi?'リーチ後にテンパイする牌だけを選べます。':p.riichi?'立直中はツモ切りです。和了・合法な暗槓も選べます。':'牌を選んで「切る」を押します。選択後はEnterでも確定。'):state.phase==='review'?'打牌直前の手牌と推奨候補は、学習コーチで確認できます。':'白い牌の下に牌名を表示しています。'}</p>${isTurn?`<div class="controls"><button class="primary" data-ui="discard" ${selected===null?'disabled':''}>${selected!==null?`${escape(tileName(tiles[selected]))}を${declaringRiichi?'切って立直':'切る'}`:'牌を選んでください'}</button>${state.legal?.canTsumo?'<button class="warn" data-action="win">ツモ和了</button>':''}${state.legal?.riichiDiscards?.length?`<button class="${declaringRiichi?'warn':''}" data-ui="riichi">${declaringRiichi?'立直選択をやめる':'リーチを選ぶ'}</button>`:''}${(state.legal?.kans||[]).map(m=>`<button data-kan="${escape(m)}">${/[+=-]/.test(m)?'加槓':'暗槓'} ${escape(tileName(m[0]+m[1]))}</button>`).join('')}</div>`:''}`;
}
function renderActions(){
  let html='';
  if(state.phase==='thinking')html='<div class="status-banner">AIの手番です。あなたの番、鳴ける牌、和了の機会で自動的に止まります。</div>';
  if(state.phase==='review')html='<div class="status-banner"><strong>打牌後に一時停止しています。</strong>解説を確認して「対局を続ける」を押してください。 <button class="hint-toggle" data-ui="scroll-coach">解説を読む</button></div>';
  if(state.phase==='call')html='<div class="status-banner"><strong>他家の打牌への応答を待っています。</strong>学習コーチで鳴きの理由を確認し、鳴くか見送るか選びます。 <button class="hint-toggle" data-ui="scroll-coach">鳴きの判断へ</button></div>';
  $('#game-actions').innerHTML=html;
}
function renderCoach(){
  let html='';
  if(state.phase==='error'){ html=`<div class="error-box"><h2>対局を続けられませんでした</h2><p>${escape(state.error||'予期しないエラーです。')}</p><p>直前の操作待ちで保存しています。再読み込みで復元できます。</p><button data-ui="export">保存データを書き出す</button></div>`;
  } else if(state.phase==='deal'){
    const plan=Coach.startingPlan(state.handString,state.context);
    html=`<div class="coach-card intro"><div class="eyebrow">Opening plan</div><h2>この配牌から、どう進める？</h2><p><strong>${escape(plan.title)}</strong></p>${renderLines(plan.lines)}${plan.targets?.length?`<details><summary>役の候補：${plan.targets.map(x=>escape(typeof x==='string'?x:x.name||x.title)).join('・')}</summary>${plan.targets.map(x=>`<p class="small"><strong>${escape(x.name||x)}</strong> ${escape(x.reason||'')}</p>`).join('')}</details>`:''}<p class="coach-footnote">配牌時点の方針です。ツモ・河・点数状況に合わせて見直しましょう。</p><button class="primary fullwidth" data-action="continue">方針を確認して対局開始</button></div><div class="coach-card"><h3>まずは、自分で一打を選ぶ</h3><p class="small muted">打牌後に対局を止め、同じ手牌からのおすすめ上位3候補と比べます。鳴きの機会にも理由を表示します。</p></div>`;
  } else if(state.phase==='review'){
    const r=currentReview();
    html=`<div class="coach-card intro"><div class="eyebrow">Review your choice</div><h2>その一打を、振り返る。</h2><p>あなたの打牌：<strong>${escape(tileName(r.chosen))}</strong>${r.riichi?'（リーチ）':''}</p>${reviewComparison(r)}<details><summary>打牌直前の手牌</summary>${compactHand(r.hand)}</details><button class="primary fullwidth" data-action="continue">対局を続ける</button><p class="coach-footnote">${r.candidates.length===1?'立直中など、切れる牌が1種類の場面では、その合法な選択だけを表示します。':'以下は打牌前の情報だけで比較した候補です。'}</p><div class="candidate-grid">${r.candidates.slice(0,3).map((c,i)=>renderCandidate(c,i,r.chosen)).join('')}</div>${renderAllCandidates(r.candidates)}${analysisNote()}</div>${renderOpponentReads(r.context)}`;
  } else if(state.phase==='call')html=renderCalls();
  else if(state.phase==='result'||state.phase==='finished')html=renderResult();
  else if(state.phase==='tenpai')html=`<div class="coach-card intro"><div class="eyebrow">Exhaustive draw</div><h2>流局時のテンパイ宣言</h2><p>テンパイしています。テンパイを宣言すると手牌を開き、聴牌料と連荘判定に反映します。最高位戦ではリーチしていない手はノーテン宣言も選べます。</p><div class="controls"><button class="primary" data-action="tenpai">テンパイ宣言</button><button data-action="noten">ノーテン宣言</button></div></div>`;
  else {
    html=`<div class="coach-card intro"><div class="eyebrow">Your decision</div><h2>${state.phase==='turn'?'何を残し、何を切る？':'卓の流れを見てみよう'}</h2><p class="muted">${state.phase==='turn'?'シャンテン数だけでなく、次にうれしいツモと、他家に通りそうな牌を考えて選びましょう。':'他家の捨て牌・副露・リーチは、守備を考えるための公開情報です。'}</p><div class="waiting-art" aria-hidden="true">🀇 🀈 🀉</div>${state.phase==='turn'?`<button class="hint-toggle" data-ui="hint">${preferences.hint||hintOpen?'打牌前ヒントを閉じる':'考えに詰まったら、候補を見る'}</button>`:''}<p class="coach-footnote">おすすめはルールベースの比較です。最善手や放銃確率を保証するものではありません。</p></div>`;
    if(state.phase==='turn'&&(preferences.hint||hintOpen)){
      const cs=publicAnalysis(state.handString,state.context,legalTiles());
      html+=`<div class="coach-card"><h3>打牌前ヒント</h3>${cs.slice(0,3).map((c,i)=>renderCandidate(c,i)).join('')}${analysisNote()}</div>`;
    }
    html+=renderOpponentReads(state.context);
  }
  if(['deal','review','call'].includes(state.phase))html+=renderExternalCard();
  $('#coach').innerHTML=html;
}
function renderLines(lines){return `<ul>${(lines||[]).map(x=>`<li>${escape(typeof x==='string'?x:x.text||x.reason||JSON.stringify(x))}</li>`).join('')}</ul>`;}
function reviewComparison(r){
  const best=r.candidates[0],chosen=r.candidates.find(c=>normalizeTile(c.tile)===normalizeTile(r.chosen));if(!best||!chosen)return '';
  let line='',caution=false;
  if(normalizeTile(best.tile)===normalizeTile(r.chosen))line='今回の評価では第1候補と一致しました。理由を言葉にできるか確かめてみましょう。';
  else if(chosen.shanten>best.shanten){line=`第1候補より${chosen.shanten-best.shanten}シャンテン戻ります。守備のために戻したのか、牌効率で差がついたのかを確認しましょう。`;caution=true;}
  else if(chosen.shanten===best.shanten&&chosen.ukeire<best.ukeire){line=`選んだ牌の受け入れは${chosen.ukeire}枚、第1候補は${best.ukeire}枚。同じシャンテン数で${best.ukeire-chosen.ukeire}枚の差があります。安全度やドラを残す価値も合わせて比べましょう。`;caution=true;}
  else if(chosen.shanten<best.shanten)line='あなたの選択の方がシャンテン数は進んでいます。第1候補は守備などを重く見た評価です。速さと安全度を比較しましょう。';
  else line='受け入れだけでは順位が決まりません。安全度・ドラ・形の違いを比較してみましょう。';
  return `<div class="comparison ${caution?'caution':''}">${line}</div>`;
}
function renderCandidate(c,i,chosen){
  const isChosen=chosen&&normalizeTile(chosen)===normalizeTile(c.tile);
  const risk=c.risk||{};
  return `<article class="candidate ${i===0?'best':''}"><div class="candidate-head"><span class="candidate-rank">第${i+1}<br>候補</span>${tileHTML(c.tile,{staticTile:true})}<div><h3>${escape(tileName(c.tile))}切り ${isChosen?'<span class="tag">あなたの選択</span>':''}</h3><div class="metrics"><span>${shantenLabel(c.shanten)}</span><strong>${escape(c.ukeire)}枚 / ${escape(c.kinds)}種</strong></div><span class="risk ${escape(risk.level)}">${escape(risk.label||'危険度は推測')}</span></div></div>${renderLines(c.reasons)}<details><summary>受け入れ牌・安全度の根拠</summary><div class="acceptance">${(c.acceptance||[]).map(a=>`<span class="acceptance-item">${tileHTML(a.tile,{staticTile:true})}<span>${escape(a.count)}枚</span></span>`).join('')||'<span class="small muted">残り枚数のある受け入れなし</span>'}</div>${risk.reasons?.length?`<div class="small">${renderLines(risk.reasons)}</div>`:''}</details></article>`;
}
function renderAllCandidates(cs){return `<details><summary>すべての合法な打牌を比較（${cs.length}種）</summary><div class="table-scroll"><table class="all-candidates"><thead><tr><th>打牌</th><th>シャンテン</th><th>受け入れ</th><th>安全度の目安</th></tr></thead><tbody>${cs.map(c=>`<tr><td>${escape(tileName(c.tile))}</td><td>${shantenLabel(c.shanten)}</td><td>${escape(c.ukeire)}枚・${escape(c.kinds)}種</td><td>${escape(c.risk?.label)}</td></tr>`).join('')}</tbody></table></div></details>`;}
function analysisNote(){return '<p class="coach-footnote">受け入れ＝シャンテン数を減らす牌の未見枚数。自分の手牌と公開牌を4枚から引いた上限で、他家の手牌・王牌も含みます。山にある枚数や和了確率ではありません。</p>';}
function renderOpponentReads(context){
  const reads=Coach.opponentRead(context||{});if(!reads?.length)return '';
  return `<div class="coach-card"><h3>河と副露から考える</h3><div class="small">${reads.map(r=>{if(typeof r==='string')return `<p>${escape(r)}</p>`;return `<p><strong>${escape(r.name||WINDS[r.seat]+'家')}</strong> ${escape(r.summary||r.text||r.read||'')}</p>${r.reasons?renderLines(r.reasons):''}`;}).join('')}</div><p class="coach-footnote">他家の手牌は解析に使いません。スジ・壁・染め手の兆候は推測で、通る保証はありません。</p></div>`;
}
function callMeld(c){return typeof c==='string'?c:c.meld||c.m;}
function renderCalls(){
  const calls=state.legal?.calls||[], ev=state.call||{};
  let html=`<div class="coach-card intro"><div class="eyebrow">Call decision</div><h2>鳴く？ 門前を続ける？</h2><p>${ev.tile?`${escape(WINDS[ev.from])}家から${escape(tileName(ev.tile))}が${ev.isChankan?'加槓されました':'出ました'}。`:'他家の打牌に応答できます。'} 速さ・役・守備力を比べましょう。</p>`;
  if(state.legal?.canRon)html+='<div class="comparison"><strong>ロン和了できます。</strong><p>フリテンと役の条件を満たしています。</p><button class="primary fullwidth" data-action="win">ロン和了</button></div>';
  html+=calls.map(c=>{const m=callMeld(c),a=Coach.adviseCall(state.handString,m,state.context),kind=m.replace(/\D/g,'').length===4?'カン':/([0-9])\1\1/.test(m.replace(/[+=-]/g,''))?'ポン':'チー';return `<div class="call-option"><h3>${kind} <span class="tag ${a.recommended?'':'amber'}">${escape(a.verdict)}</span></h3>${renderMeld(m)}${renderLines(a.reasons)}<p class="small muted">${shantenLabel(a.beforeShanten)} → ${shantenLabel(a.afterShanten)}</p><button data-call="${escape(m)}" class="${a.recommended?'primary':''}">${kind}する</button></div>`;}).join('');
  html+=`<button class="fullwidth" data-action="pass">見送る（鳴かない）</button><p class="coach-footnote">${state.legal?.canRon?'ロンを見送ると同巡内フリテンに、リーチ中は以後その局でロンできなくなります。':'鳴くとリーチ・門前ツモの権利がなくなり、手牌の守備力も変わります。'}</p></div>`;
  return html;
}
function renderResult(){
  const finished=state.phase==='finished',r=state.result||{};
  let html=`<div class="coach-card intro"><div class="eyebrow">${finished?'Hanchan complete':'Hand result'}</div><h2>${finished?'半荘の振り返り':r.type==='draw'?'流局':'和了'}</h2>`;
  if(finished){
    const f=state.final;
    html+='<p>順位だけでなく、迷った一打を復習しましょう。</p>';
    if(f){
      const order=[0,1,2,3].sort((a,b)=>f.scores[b]-f.scores[a]);
      html+=`<table class="result-scores"><thead><tr><th>順位</th><th>対局者</th><th>点数</th><th>成績</th></tr></thead><tbody>${order.map(id=>`<tr><td>${f.ranks[id]}位</td><td>${id===0?'あなた':`AI ${id}`}</td><td>${format(f.scores[id])}</td><td>${f.points[id]>0?'+':''}${f.points[id].toFixed(1)}pt</td></tr>`).join('')}</tbody></table><p class="coach-footnote">30,000点からの得失点に順位点を加算。同点は順位点を分配します。${f.unclaimedRiichiSticks?`未獲得の供託${f.unclaimedRiichiSticks}本は卓に残っています。`:''}</p>`;
    }
  } else {
    html+=renderHandResult(r);
    html+=`<table class="result-scores"><thead><tr><th>対局者</th><th>持ち点</th><th>移動</th></tr></thead><tbody>${(state.players||[]).map(p=>{const delta=r.transfers?.[p.seat]||0;return `<tr><td>${WINDS[p.seat]}家 ${p.id===0?'あなた':escape(p.name||'AI')}</td><td>${format(p.score)}</td><td class="${delta>=0?'positive':'negative'}">${delta>0?'+':''}${format(delta)}</td></tr>`;}).join('')}</tbody></table><p class="small muted">${r.dealerContinues?'親が連荘します。':'親が移動します。'}</p><details><summary>全員の手牌を振り返る（局終了後）</summary>${state.players.map(p=>`<p class="small"><strong>${WINDS[p.seat]}家 ${p.id===0?'あなた':escape(p.name)}</strong>${p.riichi?'・立直':''}</p>${compactHand(p.handString||'')}${p.melds.map(renderMeld).join('')}`).join('')}</details>`;
  }
  html+=`<div class="controls"><button class="primary" ${finished?'data-ui="new"':'data-action="continue"'}>${finished?'新しい半荘':'次へ進む'}</button><button data-ui="history">打牌を復習</button>${finished?'<button data-ui="paipu">牌譜を保存</button>':''}</div></div>`;
  return html;
}
function renderHandResult(r){
  let html='';
  if(r.type==='win'){
    html+=`<p><strong>${r.winner===state.humanSeat?'あなた':`${WINDS[r.winner]}家AI`}</strong>の${r.tsumo?'ツモ':'ロン'}和了${r.loser!=null?`（${r.loser===state.humanSeat?'あなた':WINDS[r.loser]+'家'}の放銃）`:''}</p>`;
    html+=`<p>${(r.yaku||[]).map(y=>`${escape(y.name)} ${typeof y.fanshu==='number'?y.fanshu+'翻':'役満'}`).join('・')}</p><p><strong>${r.yakuman?`${r.yakuman}倍役満`:`${r.fu}符 ${r.han}翻`} · ${format(r.points)}点</strong></p>`;
    if(r.winningHand)html+=compactHand(r.winningHand)+Majiang.Shoupai.fromString(r.winningHand)._fulou.map(renderMeld).join('');
    if(r.uraIndicators?.length)html+=`<p class="small">裏ドラ表示牌 ${r.uraIndicators.map(p=>tileHTML(p,{staticTile:true})).join(' ')}</p>`;
  } else html+=`<p>山を引き終え、荒牌流局しました。</p><p class="small">${(r.tenpai||[]).map((yes,i)=>`${WINDS[i]}家：${yes?'テンパイ':'ノーテン'}`).join(' ／ ')}</p>`;
  return html;
}

function openModal(title,html){$('#modal-title').textContent=title;$('#modal-content').innerHTML=html;if(!$('#modal').open)$('#modal').showModal();}
function historyModal(){
  const count=history.length,loss=history.filter(h=>h.shantenLoss>0).length,maintained=history.filter(h=>h.shantenLoss<=0&&h.delta>=0).length;
  openModal('一打の復習ノート',`<p class="muted">直近400打をこのブラウザーに保存します。判断の理由をメモすると、次の対局につながります。</p><div class="stats-row"><div class="stat"><strong>${count}</strong><span>振り返った打牌</span></div><div class="stat"><strong>${maintained}</strong><span>第1候補以上の受け入れ</span></div><div class="stat"><strong>${loss}</strong><span>シャンテン数が戻る選択</span></div></div><p class="small muted">数字はおすすめとの比較で、正解率ではありません。守備のために受け入れを減らす判断もあります。</p>${count?history.slice().reverse().map((h,i)=>`<details class="history-item"><summary>${escape(h.round)} · ${escape(tileName(h.chosen))}切り ${h.shantenLoss>0?'<span class="tag amber">形を再確認</span>':''} <span class="small muted">${new Date(h.time).toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'})}</span></summary>${compactHand(h.hand)}<p class="small">あなたの選択：${escape(tileName(h.chosen))}${h.riichi?'（リーチ）':''}</p>${(h.candidates||[]).map((c,i)=>renderCandidate(c,i,h.chosen)).join('')}<label class="small" for="note-${i}">自分の判断メモ</label><textarea id="note-${i}" data-note="${escape(h.id)}" placeholder="何を優先した？ 次に同じ形ならどうする？">${escape(h.note)}</textarea></details>`).join(''):'<p>まだ打牌の記録がありません。対局で一打切ると、ここに記録されます。</p>'}`);
}
function guideModal(){
  openModal('使い方と、覚えたい考え方',`<p><strong>配牌の方針を読む → 自分で打牌 → 上位3候補と比較 → 対局を続ける。</strong>この繰り返しを基本にした学習用の対局アプリです。</p><dl class="theory-list"><dt>シャンテン数</dt><dd>テンパイまでに必要な手牌交換の最小回数です。0がテンパイ。通常手・七対子・国士無双を計算します。テンパイ形でも、役なし・フリテンならロンできません。</dd><dt>受け入れ枚数</dt><dd>シャンテン数が1つ進む牌の未見枚数です。手牌と河・副露・ドラ表示牌を数えて差し引きます。他家の手牌や王牌にある可能性もあるため、実際の山の枚数とは異なります。</dd><dt>同じシャンテン数での比較</dt><dd>受け入れの広さは速さの目安。ドラの保持、役の作りやすさ、両面への変化、守備のしやすさも考えます。このアプリは全ツモ順を読む期待値計算は行いません。</dd><dt>現物・スジ・壁</dt><dd>相手自身が捨てた牌は、その相手へのロンに対して安全です。スジは両面待ちの一部を否定するだけで、カンチャン・単騎・シャンポンは残ります。4枚見えの壁も、すべての待ちに安全という意味ではありません。</dd><dt>押し引き</dt><dd>リーチや高そうな副露があるときは、受け入れと危険度を合わせて比較します。遠い手は守備寄り、テンパイや打点のある手は押す余地があります。点数条件も自分で確認しましょう。</dd><dt>鳴きと役</dt><dd>鳴くと門前役を失います。役牌・タンヤオ・染め手など、上がれる役が残るかを確認しましょう。カンはドラを増やし、相手の打点も上げる可能性があります。</dd><dt>河の表示</dt><dd>灰色背景はツモ切り、斜めの橙枠はリーチ宣言牌、薄い牌は他家に鳴かれた牌です。牌の下に名前も表示します。</dd><dt>操作</dt><dd>手牌をクリックして選び、「切る」で確定します。手番中は左右矢印で選択、Enterで打牌。解説の一時停止中はSpaceでも続行できます。ロン・ツモは自分で宣言します。</dd><dt>AIと解析の範囲</dt><dd>対局AIはシャンテン・受け入れ・ドラ・公開情報の守備指標で選ぶルールベースAIです。人間向け解説も同じ種類の指標を使います。学習済みの強豪AIや、実測された放銃確率ではありません。</dd><dt>保存と復習</dt><dd>対局はブラウザー内に自動保存します。別端末へ移す場合は「設定・保存」からJSONを書き出して読み込んでください。復習履歴やメモは送信しません。外部AIへの解説依頼時だけ、自分の手牌・公開情報・内蔵計算結果を設定した中継サーバーとAI提供元へ送信します。</dd></dl>`);
}
function rulesModal(){
  const rows=[['対局','4人打ち・東南戦。人間1人＋AI3人'],['持ち点・順位点','30,000点持ち・30,000点返し。+30 / +10 / −10 / −30。オカなし'],['連荘・終了','親の和了・テンパイで連荘。南4局の連荘終了まで。トビ終了・西入・親のあがりやめなし'],['ドラ','赤なし。一発・裏ドラ・槓ドラ・槓裏あり'],['副露','喰いタン・後付けあり。現物・スジ喰い替えなし'],['和了','一翻縛り・フリテン判定あり。複数ロンは頭ハネ'],['点数','30符4翻・60符3翻は切り上げ満貫。数え役満なし。役満複合あり、パオなし'],['流局','途中流局・流し満貫なし。聴牌料3,000点'],['リーチ','ツモ番なしリーチ可。河底牌でのリーチ不可。リーチ後の暗槓は面子構成・待ちが変わらない場合'],['対局終了時','未獲得の供託は卓に残します。同点順位は順位点を分けます']];
  openModal('採用ルール',`<p><strong>通常の最高位戦ルールを基準にした非公式の学習アプリです。</strong>最高位戦Classicではありません。</p><table class="rules-table"><tbody>${rows.map(([a,b])=>`<tr><th>${a}</th><td>${b}</td></tr>`).join('')}</tbody></table><p class="small">実卓の発声・罰則・見せ牌・審判裁定などは対象外です。ゲーム上は合法な選択肢だけを表示します。</p><p class="small">確認：2026年11月28日。<a href="https://saikouisen.com/about/rules/" target="_blank" rel="noopener noreferrer">最高位戦公式ルール概要</a>・<a href="https://saikouisen.com/pdf/saikouisen_regulation.pdf" target="_blank" rel="noopener noreferrer">競技規定</a></p><p class="small muted">対局・役判定・点数計算：<a href="https://github.com/kobalab/majiang-core" target="_blank" rel="noopener noreferrer">@kobalab/majiang-core</a>（MIT）／ <a href="MAJIANG-LICENSE.txt" target="_blank">ライセンス</a></p>`);
}
function settingsModal(){openModal('設定・保存',`${renderAiSettings()}<div class="setting"><label><input type="checkbox" id="pre-hint" ${preferences.hint?'checked':''}>打牌前にもヒントを表示する</label><p>通常はまず自分で考え、打牌後に解説を読みます。オンにすると候補を常時確認できます。</p></div><div class="setting"><h3>対局と学習記録</h3><p>このブラウザーに自動保存します。端末変更時はJSONで移してください。直近400打の復習を保存します。</p><div class="controls"><button data-ui="export">保存データを書き出す</button><button data-ui="import">保存データを読み込む</button><button data-ui="paipu" ${state.phase!=='finished'?'disabled':''}>牌譜を書き出す（半荘終了後）</button></div></div><div class="setting"><h3>新しい半荘</h3><p>進行中の半荘を終了して新しく始めます。復習ノートは残ります。</p><button data-ui="new">新しい半荘を始める</button></div><p class="small muted">内蔵コーチは無料・通信なしで使えます。外部AIの補足解説だけは中継サーバーの設定とAPI利用料が必要です。対局AIと牌効率計算は内蔵のままです。</p>`);}
function aiDecisionKey(value=state){
  if(!value)return '';
  return `${sessionId}:${value.eventNumber??''}:${value.phase}:${value.handString||''}:${value.review?.chosenTile||''}:${value.call?.tile||''}`;
}
function invalidateExternal(){externalSequence++;aiClient.cancel();externalResult=null;}
function currentExternalAnalysis(){
  if(!state)return null;
  if(state.phase==='review'){
    const r=currentReview();
    if(!r)return null;
    const candidates=r.candidates.slice(0,3),chosen=r.candidates.find(c=>normalizeTile(c.tile)===normalizeTile(r.chosen));
    if(chosen&&!candidates.includes(chosen))candidates.push(chosen);
    return createAnalysis({kind:'review',handString:r.hand,context:r.context,chosenTile:r.chosen,candidates});
  }
  if(state.phase==='deal')return createAnalysis({kind:'deal',handString:state.handString,context:state.context,plan:Coach.startingPlan(state.handString,state.context)});
  if(state.phase==='call')return createAnalysis({kind:'call',handString:state.handString,context:state.context,offeredTile:state.call?.tile,fromSeat:state.call?.from,isChankan:state.call?.isChankan,callOptions:(state.legal?.calls||[]).map(c=>({meld:callMeld(c),label:typeof c==='string'?'副露':c.label,recommendation:Coach.adviseCall(state.handString,callMeld(c),state.context)}))});
  return null;
}
function renderExternalCard(){
  const ai=preferences.ai||{},chosen=!!ai.modelId;
  const ready=chosen&&aiClient.connected&&aiClient.baseUrl===ai.baseUrl;
  const result=externalResult?.key===aiDecisionKey()?externalResult:null;
  return `<section class="coach-card ai-explanation"><div class="eyebrow">Optional AI explanation</div><h3>外部AIの補足解説</h3><p class="small">解説モデル：<strong>${escape(chosen?ai.modelLabel||ai.modelId:'内蔵コーチ（無料・通信なし）')}</strong></p>${chosen?`<p class="coach-footnote">依頼ボタンを押すと、この局面の自分の手牌・全員の河と副露・点数・ドラ・内蔵計算結果を中継サーバーとAI提供元へ送信します。API利用料がかかる場合があります。</p><p class="small muted">送信先：${escape(ai.baseUrl||'未設定')}</p>`:'<p class="small muted">設定でOpenAI・Claude・Geminiなど、中継サーバーで利用可能な解説モデルを選べます。内蔵の計算と解説はいつでも使えます。</p>'}${chosen&&!ready?'<p class="alert small">外部AIは未接続です。設定でアクセストークンを入力して接続してください。トークンは再読み込みで消去されます。</p>':''}<div class="controls">${ready?`<button class="primary" data-ui="ai-explain" ${result?.status==='loading'?'disabled':''}>${result?.status==='done'?'同じ局面の解説を再依頼':'選択したモデルに解説を依頼'}</button>`:''}${result?.status==='loading'?'<button data-ui="ai-cancel">依頼を中止</button>':''}<button data-ui="settings">モデル設定</button><button data-ui="ai-copy">この局面の相談文をコピー</button></div>${result?.status==='loading'?'<p class="small" role="status">補足解説を依頼しています。待たずに対局を続けられます。</p>':''}${result?.status==='error'?`<p class="alert" role="status">${escape(result.error)}</p>`:''}${result?.status==='done'?`<div class="ai-response"><p class="small"><strong>${escape(result.modelLabel)}の回答</strong></p><div class="ai-response-text">${escape(result.text)}</div></div><p class="coach-footnote">外部AIの回答には誤りがあり得ます。シャンテン・受け入れの値は内蔵計算を基準に確認してください。回答はこの局面の表示中だけ保持し、保存JSONには含めません。</p>`:''}</section>`;
}
function renderAiSettings(){
  const ai=preferences.ai||{},sameEndpoint=aiClient.connected&&aiClient.baseUrl===ai.baseUrl;
  let options=aiModels.map(m=>`<option value="${escape(m.id)}" ${m.id===ai.modelId?'selected':''}>${escape(m.label)}（${escape(m.provider)}）</option>`).join('');
  if(ai.modelId&&!aiModels.some(m=>m.id===ai.modelId))options+=`<option value="${escape(ai.modelId)}" selected>${escape(ai.modelLabel||ai.modelId)}（保存済み・未接続）</option>`;
  return `<section class="setting ai-settings" id="ai-settings"><h3>AI解説モデル</h3><p>配牌・打牌・鳴きの<strong>補足解説</strong>に使うモデルを選びます。対戦相手3人とシャンテン・受け入れ計算は内蔵AIを使います。</p><label for="ai-model">利用する解説モデル</label><select id="ai-model"><option value="" ${!ai.modelId?'selected':''}>内蔵コーチ（無料・通信なし）</option>${options}</select><button data-ui="ai-save">モデル設定を保存</button><details ${sameEndpoint?'':'open'}><summary>外部AIの接続設定</summary><p>管理者が用意した中継サーバーのURLとアクセストークンを入力します。OpenAI等の<strong>APIキーはここへ入力しません</strong>。APIキーは中継サーバー側に設定します。</p><label for="ai-relay-url">中継サーバーURL</label><input id="ai-relay-url" type="url" value="${escape(ai.baseUrl||'')}" placeholder="https://your-relay.example.com" autocomplete="off" spellcheck="false"><label for="ai-access-token">アクセストークン（このタブのみ）</label><input id="ai-access-token" type="password" value="" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="中継サーバー用トークン"><div class="controls"><button data-ui="ai-connect" ${aiConnectionBusy?'disabled':''}>${aiConnectionBusy?'モデル一覧を取得中…':'接続してモデル一覧を取得'}</button><button data-ui="ai-disconnect">接続を解除</button></div><p id="ai-connection-status" class="small" role="status">${escape(aiConnectionMessage||(sameEndpoint?'このタブで接続済みです。':'外部AIは未接続です。'))}</p><p class="small muted">URLと選択モデルだけを保存します。トークンはこのタブのメモリ内だけに保持し、入力後に欄を消去します。再読み込み後は再入力が必要です。友人には公開PagesのURLと、利用を許可した中継サーバー設定を別々に案内してください。</p></details></section>`;
}
async function connectAi(){
  if(aiConnectionBusy)return;
  const urlField=$('#ai-relay-url'),tokenField=$('#ai-access-token');
  let url;
  try{
    const token=tokenField.value;tokenField.value='';
    url=normalizeRelayUrl(urlField.value);
    invalidateExternal();
    if(token.trim())aiClient.configure({baseUrl:url,token});
    else if(!aiClient.connected||aiClient.baseUrl!==url)throw new Error('中継サーバーのアクセストークンを入力してください。');
    const changed=preferences.ai.baseUrl!==url;
    preferences.ai={baseUrl:url,modelId:changed?'':preferences.ai.modelId,modelLabel:changed?'':preferences.ai.modelLabel};
    aiConnectionBusy=true;aiConnectionMessage='モデル一覧を取得しています。';settingsModal();
    const models=await aiClient.listModels();
    aiModels=models;
    aiConnectionMessage=models.length?`${models.length}件のモデルを取得しました。モデルを選び「モデル設定を保存」を押してください。`:'利用可能なモデルがありません。中継サーバーのAPIキーとモデル設定を確認してください。';
    persist();
  }catch(error){aiConnectionMessage=error.message;}
  finally{aiConnectionBusy=false;if($('#modal').open&&$('#ai-settings'))settingsModal();if(state)renderCoach();}
}
function saveAiSettings(){
  const id=$('#ai-model').value;
  if(id){const model=aiModels.find(m=>m.id===id);if(!model||!aiClient.connected){toast('先に中継サーバーへ接続し、モデル一覧を取得してください。');return;}preferences.ai={baseUrl:aiClient.baseUrl,modelId:model.id,modelLabel:model.label};}
  else preferences.ai={...preferences.ai,modelId:'',modelLabel:''};
  invalidateExternal();preferences=publicPreferences(preferences);persist();settingsModal();renderCoach();toast(id?'解説モデルを設定しました':'内蔵コーチを選びました');
}
function disconnectAi(){
  invalidateExternal();aiClient.clear();aiModels=[];aiConnectionBusy=false;aiConnectionMessage='接続を解除し、アクセストークンを消去しました。';
  preferences.ai={...preferences.ai,modelId:'',modelLabel:''};persist();settingsModal();renderCoach();
}
async function requestExternal(){
  let analysis;try{analysis=currentExternalAnalysis();}catch(error){toast(error.message);return;}
  if(!analysis)return;
  const key=aiDecisionKey(),modelId=preferences.ai?.modelId,sequence=++externalSequence;
  externalResult={key,status:'loading'};renderCoach();
  try{const result=await aiClient.explain(modelId,analysis);if(sequence!==externalSequence||key!==aiDecisionKey())return;externalResult={key,status:'done',...result};}
  catch(error){if(sequence!==externalSequence||key!==aiDecisionKey())return;externalResult={key,status:'error',error:error.message};}
  renderCoach();
}
async function copyExternalPrompt(){
  let text;try{const analysis=currentExternalAnalysis();if(!analysis)return;text=analysisPrompt(analysis);}catch(error){toast(error.message);return;}
  try{if(typeof navigator==='undefined'||!navigator.clipboard?.writeText)throw new Error('clipboard unavailable');await navigator.clipboard.writeText(text);toast('相談文をコピーしました。好きなAIサービスへ貼り付けて使えます。');}
  catch{openModal('この局面の相談文',`<p>下の文章を選択してコピーし、使いたいAIサービスへ貼り付けてください。自分の手牌・公開情報・内蔵計算結果だけを含みます。</p><textarea class="ai-prompt" readonly aria-label="AIに渡す相談文">${escape(text)}</textarea>`);}
}

function exportJSON(data,name){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`${name}-${new Date().toISOString().slice(0,10)}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('JSONを書き出しました');}
function newModal(){openModal('新しい半荘を始める',`<p>進行中の半荘を終了し、30,000点から新しく始めます。復習ノートは残ります。</p><div class="controls"><button class="primary" data-ui="confirm-new">新しい半荘を始める</button><button data-ui="close-modal">戻る</button></div>`);}
function dispatchUI(name){
  switch(name){
    case 'ai-connect':connectAi();break;
    case 'ai-save':saveAiSettings();break;
    case 'ai-disconnect':disconnectAi();break;
    case 'ai-explain':requestExternal();break;
    case 'ai-cancel':invalidateExternal();renderCoach();toast('解説の依頼を中止しました');break;
    case 'ai-copy':copyExternalPrompt();break;
    case 'scroll-coach':$('#coach').scrollIntoView({behavior:'smooth',block:'start'});break;
    case 'history':historyModal();break;case 'guide':guideModal();break;case 'rules':rulesModal();break;case 'settings':settingsModal();break;
    case 'close-modal':{const input=$('#ai-access-token');if(input)input.value='';$('#modal').close();break;}case 'new':newModal();break;
    case 'confirm-new':$('#modal').close();startNew();break;
    case 'discard':{const code=chosenDiscardCode();if(code)act({type:declaringRiichi?'riichi':'discard',tile:code});break;}
    case 'riichi':declaringRiichi=!declaringRiichi;selected=null;renderHuman(state.players[state.humanSeat]);renderCoach();break;
    case 'hint':if(preferences.hint){preferences.hint=false;hintOpen=false;}else hintOpen=!hintOpen;renderCoach();persist();break;
    case 'export':exportJSON(snapshotData(),'mahjong-study-save');break;
    case 'paipu':try{exportJSON(game.exportPaipu(),'mahjong-paipu');}catch(e){toast(e.message);}break;
    case 'import':$('#import-file').click();break;
  }
}
document.addEventListener('click',event=>{
  const el=event.target.closest('button');if(!el||el.disabled)return;
  if(el.dataset.ui)dispatchUI(el.dataset.ui);
  else if(el.dataset.tileIndex!==undefined){selected=Number(el.dataset.tileIndex);renderHuman(state.players[state.humanSeat]);}
  else if(el.dataset.action)act({type:el.dataset.action});
  else if(el.dataset.call)act({type:'call',meld:el.dataset.call});
  else if(el.dataset.kan){const m=el.dataset.kan;openModal('カンの判断',`<p>カンは嶺上牌を引ける一方、ドラを増やします。他家のリーチがあるときは、相手の打点が上がる危険も考えましょう。</p>${renderMeld(m)}<div class="controls"><button class="primary" data-confirm-kan="${escape(m)}">カンする</button><button data-ui="close-modal">やめる</button></div>`);}
  else if(el.dataset.confirmKan){$('#modal').close();act({type:'kan',meld:el.dataset.confirmKan});}
});
document.addEventListener('change',e=>{if(e.target.id==='ai-model'){invalidateExternal();renderCoach();}if(e.target.id==='pre-hint'){preferences.hint=e.target.checked;persist();renderCoach();}});
document.addEventListener('input',e=>{if(['ai-relay-url','ai-access-token'].includes(e.target.id)){invalidateExternal();aiClient.clear();aiConnectionMessage='接続設定を変更しました。モデル一覧を取得して接続してください。';const status=$('#ai-connection-status');if(status)status.textContent=aiConnectionMessage;}if(e.target.dataset.note){const h=history.find(x=>x.id===e.target.dataset.note);if(h){h.note=e.target.value.slice(0,3000);persist();}}});
document.addEventListener('keydown',event=>{
  if($('#modal').open||['INPUT','TEXTAREA','SELECT','BUTTON'].includes(event.target.tagName)||event.altKey||event.ctrlKey||event.metaKey)return;
  if(state?.phase==='turn'){
    const tiles=handTiles(),legal=tiles.map((p,i)=>legalTiles().some(x=>normalizeTile(x)===p)?i:-1).filter(i=>i>=0);
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();let i=legal.indexOf(selected);i=(i+(event.key==='ArrowRight'?1:-1)+legal.length)%legal.length;selected=legal[i];renderHuman(state.players[state.humanSeat]);}
    if(event.key==='Enter'&&selected!==null){event.preventDefault();dispatchUI('discard');}
  } else if(['review','deal','result'].includes(state?.phase)&&event.code==='Space'){event.preventDefault();act({type:'continue'});}
});
$('#import-file').addEventListener('change',async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  try{
    if(file.size>15*1024*1024)throw new Error('15MB以下の保存データを選んでください');
    const data=JSON.parse(await file.text());
    if(data.version!==1||!data.game||!Array.isArray(data.history)||data.history.length>400)throw new Error('このアプリの保存形式ではありません');
    data.history=validHistory(data.history);
    openModal('保存データを読み込む',`<p>${escape(file.name)}の対局と復習${data.history.length}打を読み込みます。現在の対局と復習ノートを置き換えます。</p><div class="controls"><button id="confirm-import" class="primary">読み込んで再開</button><button data-ui="close-modal">戻る</button></div>`);
    $('#confirm-import').onclick=()=>{
      try{const restored=MahjongGame.fromSave(data.game,{onChange:()=>{}});invalidateExternal();aiClient.clear();aiModels=[];aiConnectionMessage='';if(game)game.destroy();game=restored;history=data.history;savedGame=data.game;preferences=publicPreferences(data.preferences);sessionId=data.sessionId||Date.now().toString(36);lastStateKey='';cache.clear();game.onChange=onChange;attachRestore(game);$('#modal').close();toast('保存データを読み込みました');}catch(error){toast(`読み込めませんでした：${error.message}`);}
    };
  }catch(error){toast(`読み込めませんでした：${error.message}`);}
});
function attachRestore(restored){
  // The engine exposes setOnChange for snapshots restored without starting a new hand.
  if(restored.setOnChange)restored.setOnChange(onChange);
  else restored.onChange=onChange;
  state=restored.getState();onChange(state);
}
readSaved();
try{
  if(savedGame){game=MahjongGame.fromSave(savedGame,{onChange});onChange(game.getState());toast('保存していた半荘から再開しました');}
  else startNew();
}catch(error){console.error(error);showWarning('前回の対局を復元できなかったため、新しい半荘を開始しました。復習ノートは残しています。');startNew();}
window.addEventListener('beforeunload',()=>{aiClient.clear();persist();});
