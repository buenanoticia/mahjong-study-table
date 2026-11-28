'use strict';

const SUITS = ['m', 'p', 's', 'z'];
const NUMERALS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONORS = ['', '東', '南', '西', '北', '白', '發', '中'];
const ALL_TILES = SUITS.flatMap(s => Array.from({length: s === 'z' ? 7 : 9}, (_, i) => s + (i + 1)));

function normalizeTile(p) {
  if (typeof p !== 'string' || !/^[mps][0-9]|^z[1-7]/.test(p)) return '_';
  return p[0] + (p[1] === '0' ? '5' : p[1]);
}

function tileName(p) {
  const t = normalizeTile(p);
  if (t === '_') return '伏せ牌';
  const name = t[0] === 'z' ? HONORS[+t[1]] : NUMERALS[+t[1]] + {m: '萬', p: '筒', s: '索'}[t[0]];
  return p[1] === '0' ? '赤' + name : name;
}

function tileGlyph(p) {
  const t = normalizeTile(p);
  if (t === '_') return '\u{1f02b}';
  const n = +t[1];
  const cp = t[0] === 'z' ? [0, 0x1f000, 0x1f001, 0x1f002, 0x1f003, 0x1f006, 0x1f005, 0x1f004][n]
    : {m: 0x1f007, p: 0x1f019, s: 0x1f010}[t[0]] + n - 1;
  return String.fromCodePoint(cp) + '\ufe0e';
}

// Concealed tiles only; melds are returned separately by meldTiles.
function tilesFromHand(hand) {
  if (typeof hand === 'string') {
    const out = [];
    for (const group of hand.split(',')[0].match(/[mpsz]\d+/g) || []) {
      for (const n of group.slice(1)) out.push(group[0] + n);
    }
    return out;
  }
  const out = [];
  if (!hand || !hand._bingpai) return out;
  for (const s of SUITS) {
    for (let n = 1; n < hand._bingpai[s].length; n++) {
      const count = hand._bingpai[s][n];
      const red = n === 5 && s !== 'z' ? hand._bingpai[s][0] : 0;
      for (let i = 0; i < count; i++) out.push(s + (i < red ? 0 : n));
    }
  }
  return out;
}

function meldTiles(meld) {
  if (typeof meld !== 'string' || !/^[mpsz]/.test(meld)) return [];
  return (meld.match(/\d/g) || []).map(n => meld[0] + n);
}

function doraFromIndicator(p) {
  const t = normalizeTile(p);
  if (t === '_') return '_';
  const n = +t[1];
  if (t[0] !== 'z') return t[0] + (n % 9 + 1);
  return 'z' + (n <= 4 ? n % 4 + 1 : (n - 4) % 3 + 5);
}

function shantenLabel(n) {
  return n < 0 ? '和了形' : n === 0 ? 'テンパイ' : `${n}シャンテン`;
}

module.exports = {ALL_TILES, normalizeTile, tileName, tileGlyph, tilesFromHand, meldTiles, doraFromIndicator, shantenLabel};
