'use strict';

const Majiang = require('@kobalab/majiang-core');

// Normal Saikouisen rules, NOT Saikouisen Classic. Verified 2026-11-28.
// Source: https://saikouisen.com/about/rules/
// https://saikouisen.com/pdf/saikouisen_regulation.pdf (2024-12-05 text)
const RULE = Majiang.rule({
  '配給原点': 30000,
  '順位点': ['30.0', '10.0', '-10.0', '-30.0'],
  '連風牌は2符': true,
  '赤牌': { m: 0, p: 0, s: 0 },
  'クイタンあり': true,
  '喰い替え許可レベル': 0,
  '場数': 2,
  '途中流局あり': false,
  '流し満貫あり': false,
  'ノーテン宣言あり': true,
  'ノーテン罰あり': true,
  '最大同時和了数': 1,
  '連荘方式': 2,
  'トビ終了あり': false,
  'オーラス止めあり': false,
  '延長戦方式': 0,
  '一発あり': true,
  '裏ドラあり': true,
  'カンドラあり': true,
  'カン裏あり': true,
  'カンドラ後乗せ': false,
  'ツモ番なしリーチあり': true,
  'リーチ後暗槓許可レベル': 1,
  '役満の複合あり': true,
  'ダブル役満あり': false,
  '数え役満あり': false,
  '役満パオあり': false,
  '切り上げ満貫あり': true,
});

function formalWaits(hand) {
  if (Majiang.Util.xiangting(hand) !== 0) return [];
  // Art. 52.6: a fifth copy already used in our OWN hand/melds is not a wait.
  // Opponents' visible tiles do not invalidate formal tenpai.
  const owned = {};
  for (const suit of ['m', 'p', 's', 'z']) {
    for (let n = 1; n < hand._bingpai[suit].length; n++) {
      owned[suit + n] = hand._bingpai[suit][n];
    }
  }
  for (const meld of hand._fulou) {
    for (const n of meld.match(/\d/g) || []) {
      const p = meld[0] + (+n || 5);
      owned[p] = (owned[p] || 0) + 1;
    }
  }
  return (Majiang.Util.tingpai(hand) || []).filter(p => (owned[p] || 0) < 4);
}

function finalStanding(scores) {
  const order = [0, 1, 2, 3].sort((a, b) => scores[b] - scores[a]);
  const ranks = [], points = [], uma = [];
  for (let start = 0; start < 4;) {
    let end = start + 1;
    while (end < 4 && scores[order[end]] === scores[order[start]]) end++;
    const bonus = [30, 10, -10, -30].slice(start, end).reduce((a, b) => a + b, 0) / (end - start);
    for (let i = start; i < end; i++) {
      const id = order[i];
      ranks[id] = start + 1;
      uma[id] = bonus;
      points[id] = +((scores[id] - 30000) / 1000 + bonus).toFixed(3);
    }
    start = end;
  }
  return { order, ranks, points, uma };
}

module.exports = { RULE, formalWaits, finalStanding };
