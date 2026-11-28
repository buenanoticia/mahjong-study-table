'use strict';

const Majiang = require('@kobalab/majiang-core');
const {ALL_TILES, normalizeTile, tileName, tilesFromHand, meldTiles, doraFromIndicator, shantenLabel} = require('./tiles');
const {formalWaits} = require('./rules');
const ASSUMPTION = '受け入れは自分の手牌・全員の河・副露・ドラ表示牌を引いた未見枚数です。他家の手牌や王牌にも含まれるため、実際の山の残り枚数ではありません。';
const METHOD = 'シャンテンと受け入れを計算し、ドラ・形・公開情報による守備評価を加えた簡易AIです。放銃率や最適な期待値を計算する学習済みAIではありません。';

function toHand(hand) { return typeof hand === 'string' ? Majiang.Shoupai.fromString(hand) : hand.clone(); }
function ownCounts(hand) {
  const counts = {};
  for (const p of tilesFromHand(hand).concat(hand._fulou.flatMap(meldTiles)).map(normalizeTile)) counts[p] = (counts[p] || 0) + 1;
  return counts;
}
function studyShanten(hand) {
  const raw = Majiang.Util.xiangting(hand);
  if (raw !== 0) return raw;
  if (!hand._zimo) return formalWaits(hand).length ? 0 : 1;
  // On a drawn/called hand, a legal discard must leave at least one valid wait.
  return (hand.get_dapai() || []).some(p => {
    const after = hand.clone().dapai(p);
    return Majiang.Util.xiangting(after) === 0 && formalWaits(after).length;
  }) ? 0 : 1;
}
function acceptanceTiles(hand) {
  const owned = ownCounts(hand), raw = Majiang.Util.xiangting(hand);
  if (raw === 0 && !formalWaits(hand).length) {
    // A fifth-copy-only wait is not formal tenpai. One replacement draw can
    // create a legal single wait; consider that replacement rather than a fifth tile.
    return ALL_TILES.filter(p => (owned[p] || 0) < 4 && studyShanten(hand.clone().zimo(p)) < 1);
  }
  return (raw === 0 ? formalWaits(hand) : Majiang.Util.tingpai(hand) || []).filter(p => (owned[p] || 0) < 4);
}
function normalizeContext(context = {}) {
  return {
    seat: context.seat ?? 0,
    roundWind: context.roundWind ?? 0,
    discards: Array.from({length: 4}, (_, i) => [...(context.discards?.[i] || [])]),
    melds: Array.from({length: 4}, (_, i) => [...(context.melds?.[i] || [])]),
    riichi: Array.from({length: 4}, (_, i) => Boolean(context.riichi?.[i] || context.discards?.[i]?.some(p => p.includes('*')))),
    doraIndicators: [...(context.doraIndicators || [])],
    remaining: context.remaining ?? 70,
    points: context.points || null,
    turn: context.turn ?? context.discards?.[context.seat ?? 0]?.length ?? 0,
    safeTiles: context.safeTiles || [[], [], [], []]
  };
}

// All input sources here are public. A called river tile is counted in its meld only.
function visibleCounts(hand, context = {}) {
  const h = toHand(hand), c = normalizeContext(context);
  const counts = Object.fromEntries(ALL_TILES.map(p => [p, 0]));
  const add = p => { const t = normalizeTile(p); if (t !== '_') counts[t]++; };
  tilesFromHand(h).forEach(add);
  for (const river of c.discards) for (const p of river) if (!/[+=-]$/.test(p)) add(p);
  c.melds[c.seat] = h._fulou.length ? h._fulou : c.melds[c.seat];
  for (const melds of c.melds) for (const m of melds) meldTiles(m).forEach(add);
  c.doraIndicators.forEach(add);
  return counts;
}

function valueHonors(c) { return new Set(['z5', 'z6', 'z7', 'z' + (c.seat + 1), 'z' + (c.roundWind + 1)]); }
function isTerminalHonor(p) { const t = normalizeTile(p); return t[0] === 'z' || t[1] === '1' || t[1] === '9'; }
function isTriplet(m) { const ps = meldTiles(m).map(normalizeTile); return ps.length >= 3 && ps.every(p => p === ps[0]); }

function opponentRead(context = {}) {
  const c = normalizeContext(context);
  return [0, 1, 2, 3].filter(i => i !== c.seat).map(seat => {
    const river = c.discards[seat], melds = c.melds[seat];
    const open = melds.filter(m => /[+=-]/.test(m));
    const suitMelds = open.filter(m => m[0] !== 'z');
    const suitSet = new Set(suitMelds.map(m => m[0]));
    const flushSuit = open.length >= 2 && suitMelds.length && suitSet.size === 1 ? suitMelds[0][0] : null;
    const values = new Set(['z5', 'z6', 'z7', 'z' + (seat + 1), 'z' + (c.roundWind + 1)]);
    const valueMelds = open.filter(m => isTriplet(m) && values.has(normalizeTile(m.slice(0, 2))));
    const threat = c.riichi[seat] ? 1 : open.length >= 3 ? 0.8 : open.length >= 2 && valueMelds.length ? 0.65 : open.length >= 2 ? 0.45 : river.length >= 13 ? 0.3 : open.length ? 0.2 : 0;
    const reasons = [];
    if (c.riichi[seat]) reasons.push('リーチ済み。テンパイが確定している相手として警戒します。');
    else if (open.length >= 3) reasons.push(`${open.length}副露で手が短くなっています。テンパイかどうかは不明ですが、早い和了を警戒します。`);
    else if (open.length) reasons.push(`${open.length}副露。手の進み具合を断定せず、晒した役と色を確認します。`);
    else reasons.push('門前の手牌は不明です。捨て牌だけで待ちやテンパイを断定できません。');
    if (valueMelds.length) reasons.push(`公開された${valueMelds.map(m => tileName(m.slice(0, 2))).join('・')}の刻子／槓子から役牌が確認できます。`);
    if (flushSuit) {
      const outside = river.filter(p => normalizeTile(p)[0] !== flushSuit && normalizeTile(p)[0] !== 'z').length;
      reasons.push(`副露の数牌が${{m: '萬子', p: '筒子', s: '索子'}[flushSuit]}に偏っています。染め手の可能性はありますが、確定ではありません${outside >= 4 ? '。他の色の捨て牌も多めです' : ''}。`);
    }
    const recentTedashi = river.slice(-5).filter(p => !p.includes('_')).length;
    if (river.length >= 8 && recentTedashi >= 3) reasons.push('直近の手出しが続いていますが、手出しだけから待ちは特定できません。');
    return {seat, threat, riichi: c.riichi[seat], openCount: open.length, flushSuit, reasons};
  });
}

// Scores are ordinal heuristic weights, never a probability.
function assessRisk(tile, context = {}, counts = {}) {
  const p = normalizeTile(tile), c = normalizeContext(context), reads = opponentRead(c);
  const details = reads.map(read => {
    const river = c.discards[read.seat].map(normalizeTile);
    const isSafe = river.includes(p) || (c.safeTiles[read.seat] || []).map(normalizeTile).includes(p);
    const who = ['東家', '南家', '西家', '北家'][read.seat];
    let weight = 0.58, basis = '無スジの数牌';
    if (isSafe) return {...read, value: 0, safe: true, reason: `${who}には現物（その相手へのロン放銃はありません）。`};
    if (p[0] === 'z') {
      const seen = counts[p] || 0;
      weight = seen >= 3 ? 0.16 : seen >= 2 ? 0.32 : 0.58;
      basis = `字牌は${seen}枚見え。${seen >= 3 ? 'シャンポン待ちは作れませんが、単騎・国士無双の危険は残ります' : '役牌の対子・単騎などを警戒します'}`;
    } else {
      const n = +p[1], s = p[0];
      const suji = n <= 3 ? river.includes(s + (n + 3)) : n >= 7 ? river.includes(s + (n - 3)) : river.includes(s + (n - 3)) && river.includes(s + (n + 3));
      const wall = n <= 3 ? counts[s + (n + 1)] >= 4 || counts[s + (n + 2)] >= 4
        : n >= 7 ? counts[s + (n - 1)] >= 4 || counts[s + (n - 2)] >= 4
          : (counts[s + (n - 1)] >= 4 || counts[s + (n - 2)] >= 4) && (counts[s + (n + 1)] >= 4 || counts[s + (n + 2)] >= 4);
      if (suji) { weight -= 0.17; basis = 'スジで両面待ちの一部を否定できますが、単騎・カンチャン・シャンポンなどは残ります'; }
      if (wall) { weight -= 0.14; basis += '。4枚見えの壁で一部の順子待ちも減りますが、安全の保証ではありません'; }
      if (n === 1 || n === 9) weight -= 0.06;
      if (read.flushSuit === s) { weight += 0.14; basis += '。副露の色と一致し、染め手なら注意が必要です'; }
      if (read.flushSuit && read.flushSuit !== s) { weight -= 0.08; basis += '。副露の色とは異なりますが、染め手と決めつけないでください'; }
    }
    if (c.doraIndicators.map(doraFromIndicator).includes(p)) { weight += 0.08; basis += '。ドラのため対子・単騎にも注意'; }
    return {...read, value: Math.max(0.05, Math.min(1, weight)), safe: false, reason: `${who}：${basis}。`};
  });
  const active = details.filter(x => x.threat >= 0.55);
  const relevant = active.length ? active : details.filter(x => x.threat > 0);
  const allSafe = active.length > 0 && active.every(x => x.safe);
  const score = relevant.length ? Math.max(...relevant.map(x => x.value * x.threat)) : 0;
  const level = allSafe ? 'safe' : !active.length ? 'unknown' : score < 0.3 ? 'low' : score < 0.54 ? 'medium' : 'high';
  const label = {safe: '警戒相手に現物', unknown: '安全度は未確定', low: '比較的低め（推定）', medium: '要注意（推定）', high: '警戒（推定）'}[level];
  const reasons = relevant.length ? relevant.sort((a, b) => b.threat - a.threat).map(x => x.reason)
    : ['現時点でリーチや強い副露警戒はありません。将来の安全を保証するものではありません。'];
  return {level, label, score, reasons, details};
}

function handValue(hand, c) {
  const h = toHand(hand), all = tilesFromHand(h).concat(h._fulou.flatMap(meldTiles)).map(normalizeTile);
  const doras = c.doraIndicators.map(doraFromIndicator);
  const doraCount = all.reduce((a, p) => a + doras.filter(d => d === p).length, 0);
  const honors = valueHonors(c), valueTriplets = [], valuePairs = [];
  for (const p of honors) {
    if (h._bingpai.z[+p[1]] >= 3 || h._fulou.some(m => isTriplet(m) && normalizeTile(m.slice(0, 2)) === p)) valueTriplets.push(p);
    else if (h._bingpai.z[+p[1]] === 2) valuePairs.push(p);
  }
  return {doraCount, valueTriplets, valuePairs, all};
}

function shapeValue(hand) {
  const h = hand;
  let value = 0;
  for (const s of ['m', 'p', 's']) {
    const ns = h._bingpai[s];
    for (let n = 2; n <= 7; n++) if (ns[n] && ns[n + 1]) value += 1.5;
    for (let n = 2; n <= 8; n++) if (ns[n]) value += 0.15;
  }
  return value;
}

function rankDiscards(hand, context = {}, legalDiscards) {
  const h = toHand(hand), c = normalizeContext(context);
  const legal = legalDiscards || h.get_dapai() || [];
  const choices = [...new Map(legal.map(code => [normalizeTile(code), code])).values()];
  const known = visibleCounts(h, c);
  const reads = opponentRead(c), strongThreat = reads.some(r => r.threat >= 0.55);
  const valueBefore = handValue(h, c);
  const candidates = choices.map(code => {
    const tile = normalizeTile(code), after = h.clone().dapai(code);
    const shanten = studyShanten(after);
    const invalidFifthCopy = Majiang.Util.xiangting(after) === 0 && shanten > 0;
    const structural = acceptanceTiles(after);
    const acceptance = structural.map(p => ({tile: p, count: Math.max(0, 4 - (known[p] || 0))})).filter(x => x.count > 0);
    const ukeire = acceptance.reduce((sum, x) => sum + x.count, 0);
    const risk = assessRisk(tile, c, known), value = handValue(after, c);
    const furiten = shanten === 0 && structural.some(p => p === tile || c.discards[c.seat].some(d => normalizeTile(d) === p));
    const defenseWeight = !strongThreat ? 0 : shanten >= 2 ? 2300 : shanten === 1 ? (value.doraCount + value.valueTriplets.length >= 3 ? 700 : 1300) : (ukeire >= 6 || value.doraCount >= 2 ? 370 : 700);
    const score = -shanten * 1000 + ukeire * 4 + value.doraCount * 18 + value.valuePairs.length * 3 + value.valueTriplets.length * 8 + shapeValue(after) - risk.score * defenseWeight - (furiten ? 18 : 0);
    return {tile, code, shanten, ukeire, kinds: acceptance.length, acceptance, risk, score, reasons: [], furiten, invalidFifthCopy, doraCount: value.doraCount, posture: strongThreat && defenseWeight >= 1300 ? '守備寄り' : strongThreat ? '手の価値と安全度を比較' : '牌効率優先'};
  });
  const minShanten = Math.min(...candidates.map(x => x.shanten));
  const maxUkeire = Math.max(...candidates.filter(x => x.shanten === minShanten).map(x => x.ukeire));
  for (const x of candidates) {
    x.reasons.push(`${shantenLabel(x.shanten)}。${x.shanten === minShanten ? '候補内で最も和了に近い形を維持します' : `最速の候補より${x.shanten - minShanten}シャンテン戻ります`}。`);
    if (x.invalidFifthCopy) x.reasons.push('見かけの待ちが自分の手牌・副露にある4枚を超える5枚目だけになるため、最高位戦の規定上はノーテンです。1シャンテン相当として扱います。');
    x.reasons.push(`${x.shanten === 0 ? '和了形になる待ち' : 'シャンテンが1つ進む受け入れ'}は${x.kinds}種・未見${x.ukeire}枚${x.shanten === minShanten && x.ukeire === maxUkeire ? 'で、同シャンテン候補の中で最大です' : 'です'}。${x.shanten === 0 ? '役・フリテンによってロンできない待ちも含みます。' : ''}`);
    if (valueBefore.doraCount > x.doraCount) x.reasons.push(`ドラを切る選択です。手を進める効果と打点低下を比較します（残るドラ${x.doraCount}枚）。`);
    else if (x.doraCount) x.reasons.push(`ドラ${x.doraCount}枚を残せます。ドラだけでは役にならないため、役作りも必要です。`);
    else if (x.tile[0] === 'z' && h._bingpai.z[+x.tile[1]] === 1) x.reasons.push(`${valueHonors(c).has(x.tile) ? '役牌' : '客風'}の孤立牌です。重なり待ちをやめ、ほかの形を残します。`);
    else x.reasons.push('受け入れが近い候補では、両面につながる形や役牌の対子を残すことを加味しています。');
    if (strongThreat) x.reasons.push(`${x.posture}。${x.risk.reasons[0]}`);
    else x.reasons.push(x.risk.reasons[0]);
    if (x.furiten) x.reasons.push('この待ちは自分の捨て牌を含むためフリテンです。どの待ち牌でもロンできず、ツモ和了を目指します。');
  }
  return candidates.sort((a, b) => b.score - a.score || a.tile.localeCompare(b.tile));
}

function startingPlan(hand, context = {}) {
  const h = toHand(hand), c = normalizeContext(context), v = handValue(h, c);
  const shanten = studyShanten(h), normal = Majiang.Util.xiangting_yiban(h);
  const invalidFifthCopy = Majiang.Util.xiangting(h) === 0 && shanten > 0;
  const pairs = Majiang.Util.xiangting_qidui(h), kokushi = Majiang.Util.xiangting_guoshi(h);
  const targets = [], lines = [];
  const baseTiles = tilesFromHand(h).map(normalizeTile);
  const terminals = v.all.filter(isTerminalHonor).length;
  const suitCounts = ['m', 'p', 's'].map(s => ({suit: s, count: v.all.filter(p => p[0] === s).length})).sort((a, b) => b.count - a.count);
  if (v.valueTriplets.length) targets.push({name: '役牌', reason: `${v.valueTriplets.map(tileName).join('・')}が刻子／槓子です。これを保てば和了時の役になります。`});
  if (v.valuePairs.length) targets.push({name: '役牌の重なり・ポン', reason: `${v.valuePairs.map(tileName).join('・')}の対子を活かせます。まだ役は完成していません。`});
  if (pairs <= normal && pairs <= 3) targets.push({name: '七対子', reason: `七対子は${shantenLabel(pairs)}。対子を残し、通常手${shantenLabel(normal)}とも比較します。鳴くと七対子には戻れません。`});
  if (kokushi <= normal && kokushi <= 4) targets.push({name: '国士無双', reason: `国士無双は${shantenLabel(kokushi)}。么九牌の種類を増やす方針が候補です。`});
  if (terminals <= 3 && !h._fulou.some(m => meldTiles(m).some(isTerminalHonor))) targets.push({name: 'タンヤオ', reason: `么九牌が${terminals}枚。2〜8中心に組めれば、鳴いても役を作れます。無理に速さを落とさないことが大切です。`});
  if (suitCounts[0].count >= 8 && suitCounts[1].count <= 3) targets.push({name: '混一色・清一色の可能性', reason: `${{m: '萬子', p: '筒子', s: '索子'}[suitCounts[0].suit]}が${suitCounts[0].count}枚。染める手も候補ですが、他の色を切って受け入れを狭める損失を比べます。`});
  if (h.menqian && !targets.some(t => t.name === '国士無双')) targets.push({name: '門前リーチ', reason: 'まず4面子1雀頭の形を整えます。両面を残し、テンパイ時にリーチ・ダマテンを比較します。'});
  if (!targets.length) targets.push({name: '役の確認', reason: '鳴いた手ではリーチを使えません。役牌・タンヤオ・染め手など、成立する役を確かめて進めます。'});
  // A clearly closer special hand should lead the plan instead of a lone
  // incidental honor pair in that same hand.
  const closerSpecial = kokushi < normal && kokushi <= 4 ? '国士無双' : pairs < normal && pairs <= 3 ? '七対子' : null;
  const specialIndex = targets.findIndex(t => t.name === closerSpecial);
  if (specialIndex > 0) targets.unshift(targets.splice(specialIndex, 1)[0]);
  lines.push(`現在は${shantenLabel(shanten)}です。${shanten >= 3 ? '完成面子だけでなく、両面につながる搭子と雀頭候補を確保しましょう。' : shanten >= 1 ? '使う形を絞り、シャンテンを進める受け入れを優先しましょう。' : '待ちの広さ、役、フリテンを確認しましょう。'}`);
  if (invalidFifthCopy) lines.push('自分の手牌・副露に4枚ある牌の5枚目だけを待つ形なので、規定上はノーテンです。1シャンテン相当として表示しています。');
  const doraNames = c.doraIndicators.map(doraFromIndicator).map(tileName);
  lines.push(`ドラは${doraNames.length ? doraNames.join('・') : '未表示'}。手牌・自分の副露に${v.doraCount}枚あります。${v.doraCount >= 2 ? '打点の材料があるので、手を早くまとめる価値があります。' : '無理なドラ待ちで形を崩さず、役と速さを比較します。'}`);
  const isolated = baseTiles.filter(p => baseTiles.filter(x => x === p).length === 1 && (p[0] === 'z' || !baseTiles.some(x => x[0] === p[0] && x !== p && Math.abs(+x[1] - +p[1]) <= 2)));
  if (isolated.length) lines.push(`孤立牌は${[...new Set(isolated)].map(tileName).join('・')}。ただし役牌・ドラ・将来の安全牌の価値も考え、機械的に切らないようにします。`);
  lines.push('方針は固定しません。ツモで形が変わったときや、他家がリーチ・副露したときに更新します。');
  return {title: targets[0].name + 'を軸に、速さと打点を比較', shanten, normalShanten: normal, invalidFifthCopy, sevenPairsShanten: Number.isFinite(pairs) ? pairs : null, kokushiShanten: Number.isFinite(kokushi) ? kokushi : null, lines, targets, posture: '配牌からの仮の方針', doraCount: v.doraCount, assumption: ASSUMPTION, method: METHOD};
}

function adviseCall(hand, meld, context = {}) {
  const h = toHand(hand), c = normalizeContext(context);
  const beforeShanten = studyShanten(h), after = h.clone();
  const digits = meld.match(/\d/g) || [], kan = digits.length === 4, closedKan = /^[mpsz]\d{4}$/.test(meld);
  const ownKan = Boolean(h._zimo) && kan;
  if (ownKan) after.gang(meld); else after.fulou(meld);
  let afterShanten;
  if (!kan) afterShanten = Math.min(...(after.get_dapai() || []).map(p => studyShanten(after.clone().dapai(p))));
  else afterShanten = studyShanten(after);
  const v = handValue(after, c), guaranteed = [], potential = [];
  if (v.valueTriplets.length) guaranteed.push('役牌');
  if (v.all.every(p => !isTerminalHonor(p))) potential.push('タンヤオ（今の形を保って和了する場合）');
  const suits = new Set(v.all.filter(p => p[0] !== 'z').map(p => p[0]));
  if (suits.size === 1) potential.push(v.all.some(p => p[0] === 'z') ? '混一色（今の色を保つ場合）' : '清一色（今の色を保つ場合）');
  const yakuPath = guaranteed.length > 0 || potential.length > 0;
  const threat = opponentRead(c).some(r => r.threat >= 0.55);
  const improves = afterShanten < beforeShanten;
  let recommended = !kan && improves && yakuPath && !(threat && afterShanten >= 2);
  if (!kan && guaranteed.length && !handValue(h, c).valueTriplets.length && afterShanten <= 1 && beforeShanten <= 1 && !threat) recommended = true;
  if (kan) recommended = closedKan && !threat && afterShanten <= beforeShanten && afterShanten <= 1;
  const reasons = [`${shantenLabel(beforeShanten)}から、${kan ? 'カン成立後・嶺上牌を引く前は' : '鳴いた後に適切な牌を切ると'}${shantenLabel(afterShanten)}。${improves ? '手を進められます。' : 'シャンテンが進む鳴きではありません。'}`];
  if (guaranteed.length) reasons.push(`役牌の刻子／槓子があり、これを保てば役を確保できます（${v.valueTriplets.map(tileName).join('・')}）。`);
  else if (potential.length) reasons.push(`役の候補は${potential.join('・')}。この方針を崩すと役なしになることがあります。`);
  else reasons.push('鳴いた後の確実な役を確認できません。ドラだけでは和了できず、役なしになる危険があります。');
  if (h.menqian && !closedKan) reasons.push('門前を崩すため、リーチ・門前ツモ・一発・裏ドラの機会を失います。七対子にも戻れません。');
  if (kan) reasons.push('カンでドラ表示が増え、嶺上牌を1枚引きます。他家（特にリーチ者）の打点も上がり得ます。加槓では槍槓にも注意します。');
  if (threat) reasons.push('リーチや進んだ副露の相手がいます。手牌が短くなると安全牌を選びにくくなるため、遅い手では見送りを優先します。');
  else reasons.push('現在の公開情報では強い他家警戒はありませんが、鳴くと手牌の選択肢と守備力は減ります。');
  return {verdict: recommended ? (kan ? 'カンを検討' : '鳴きを推奨') : '見送りを推奨', recommended, reasons, beforeShanten, afterShanten, guaranteedYaku: guaranteed, potentialYaku: potential, type: kan ? (closedKan ? '暗槓' : ownKan ? '加槓' : '大明槓') : isTriplet(meld) ? 'ポン' : 'チー', method: METHOD};
}

module.exports = {rankDiscards, startingPlan, adviseCall, opponentRead, assessRisk, visibleCounts, studyShanten, ASSUMPTION, METHOD};
