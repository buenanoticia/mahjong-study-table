'use strict';

// Exercise real view functions against the engine/coach data contract without
// a browser or layout mock. Browser layout and click flows are checked separately.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const sourcePath = path.resolve(__dirname, '../src/app.js');
const appRequire = createRequire(sourcePath);

function loadUI() {
  const elements = new Map();
  const element = name => {
    if (!elements.has(name)) elements.set(name, {
      innerHTML: '', textContent: '', open: false, hidden: false, listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      showModal() { this.open = true; }, close() { this.open = false; }, click() {}
    });
    return elements.get(name);
  };
  class InertGame {
    constructor({onChange} = {}) { this.onChange = onChange; }
    start() {} destroy() {} exportSave() { return null; }
  }
  const context = {
    require: name => name === './game' ? {MahjongGame: InertGame} : appRequire(name),
    document: {querySelector: element, addEventListener() {}, createElement() { return {click() {}}; }},
    window: {addEventListener() {}},
    localStorage: {getItem() { return null; }, setItem() {}},
    console, setTimeout() { return 1; }, clearTimeout() {}, queueMicrotask() {},
    URL, Blob, Date
  };
  const extra = `
globalThis.ui = {
  render, renderHuman, renderCoach, renderCalls, renderHandResult, renderResult,
  tileHTML, reviewComparison, chosenDiscardCode, renderCandidate, settingsModal,
  setState(value) { state=value; },
  setSelection(value,riichi=false) { selected=value; declaringRiichi=riichi; },
  setHint(value) { hintOpen=value; }
};`;
  vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8') + extra, context, {filename: sourcePath});
  return {ui: context.ui, element};
}

function baseState(overrides = {}) {
  return {
    phase: 'turn', roundWind: 0, handNumber: 1, honba: 0, riichiSticks: 0,
    humanSeat: 0, remaining: 60, doraIndicators: ['m9'],
    handString: 'm123456p123s56z11s9', drawnTile: 's9',
    context: {seat: 0, roundWind: 0, discards: [[], [], [], []], melds: [[], [], [], []], doraIndicators: ['m9']},
    legal: {discards: ['m1', 's9_'], riichiDiscards: ['s9_'], kans: [], calls: [], canTsumo: false, canRon: false},
    players: [0, 1, 2, 3].map(seat => ({id: seat, seat, name: seat ? 'AI ' + seat : 'あなた', human: seat === 0, river: [], melds: [], handCount: 13, score: 30000, riichi: false})),
    ...overrides
  };
}

test('view uses the engine one-based hand number and event seat', () => {
  const {ui, element} = loadUI();
  ui.setState(baseState({lastEvent: {type: 'discard', seat: 1, tile: 'p2_'}}));
  ui.render();
  assert.match(element('#round-strip').innerHTML, /東1局/);
  assert.ok(!element('#round-strip').innerHTML.includes('東2局'));
  assert.match(element('#opponents').innerHTML, /player-card[^\"]*active/);
});

test('riichi review renders its one legal option without invented alternatives', () => {
  const {ui, element} = loadUI();
  const state = baseState({phase: 'review'});
  state.review = {before: {handString: 'm123456p123s56z11s9*', context: state.context, legalDiscards: ['s9_']}, chosenTile: 's9_', riichi: false};
  ui.setState(state); ui.renderCoach();
  const html = element('#coach').innerHTML;
  assert.equal((html.match(/class="candidate-rank"/g) || []).length, 1);
  assert.ok(!html.includes('第2<br>') && !html.includes('第3<br>'));
  assert.match(html, /1種/);
});

test('hint during riichi selection contains only riichi-legal discards', () => {
  const {ui, element} = loadUI();
  ui.setState(baseState()); ui.setSelection(null, true); ui.setHint(true); ui.renderCoach();
  const html = element('#coach').innerHTML;
  assert.equal((html.match(/class="candidate-rank"/g) || []).length, 1);
  assert.match(html, /九索切り/);
});

test('river rendering preserves tsumogiri, riichi and called markers', () => {
  const {ui} = loadUI();
  ui.setState(baseState());
  const riverTile = ui.tileHTML('m4_*+');
  assert.match(riverTile, /riichi-tile/);
  assert.match(riverTile, /called/);
  assert.match(riverTile, /tsumogiri/);
  const normalTile = ui.tileHTML('m4');
  assert.ok(!normalTile.includes('tsumogiri'));
});

test('hand tile selection preserves hand-discard versus drawn-discard codes', () => {
  const {ui} = loadUI();
  ui.setState(baseState({handString: 'm123456p123s56z11m1', drawnTile: 'm1', legal: {discards: ['m1', 'm1_'], riichiDiscards: []}}));
  ui.setSelection(0); assert.equal(ui.chosenDiscardCode(), 'm1');
  ui.setSelection(13); assert.equal(ui.chosenDiscardCode(), 'm1_');
});

test('defensive candidate comparison does not compare differing shanten as equal', () => {
  const {ui} = loadUI();
  const html = ui.reviewComparison({chosen: 'm1', candidates: [{tile: 's1', shanten: 2, ukeire: 40}, {tile: 'm1', shanten: 1, ukeire: 10}]});
  assert.ok(!html.includes('同じシャンテン数'));
});

test('human status follows formal fifth-copy tenpai rule', () => {
  const {ui, element} = loadUI();
  const state = baseState({phase: 'deal', handString: 'z1,z111+,m123-,p123-,s123-', drawnTile: null});
  state.players[0].melds = ['z111+', 'm123-', 'p123-', 's123-'];
  ui.setState(state); ui.renderHuman(state.players[0]);
  assert.match(element('#human').innerHTML, /1シャンテン/);
  assert.ok(!element('#human').innerHTML.includes('>テンパイ<'));
});

test('winner, yaku and transfers follow the result contract', () => {
  const {ui} = loadUI();
  ui.setState(baseState());
  const html = ui.renderHandResult({type: 'win', winner: 0, loser: 1, tsumo: false, fu: 30, han: 4, yakuman: 0, points: 12000,
    yaku: [{name: '立直', fanshu: 1}, {name: 'ドラ', fanshu: 3}], transfers: [12000, -12000, 0, 0],
    winningHand: 'm123456p123s567z11', uraIndicators: ['p9'], dealerContinues: true});
  assert.match(html, /あなた/);
  assert.match(html, /ロン/);
  assert.match(html, /立直/);
  assert.match(html, /12,000/);
  assert.match(html, /裏ドラ/);
});

test('final ranking reads final.scores/ranks/points keyed by player id', () => {
  const {ui} = loadUI();
  const state = baseState({phase: 'finished', final: {scores: [45000, 35000, 25000, 15000], ranks: [1, 2, 3, 4], points: [45, 15, -15, -45], uma: [30, 10, -10, -30], unclaimedRiichiSticks: 0}});
  ui.setState(state);
  const html = ui.renderResult();
  assert.match(html, /45/);
  assert.match(html, /順位|位/);
});

test('imported candidate metrics render as text rather than markup', () => {
  const {ui} = loadUI();
  ui.setState(baseState());
  const injected = '<img src=x onerror=alert(1)>';
  const html = ui.renderCandidate({tile: 'm1', shanten: injected, ukeire: injected, kinds: injected, risk: {level: 'unknown', label: '未確定'}, reasons: [], acceptance: [{tile: 'm2', count: injected}]}, 0);
  assert.ok(!html.includes('<img'));
});
