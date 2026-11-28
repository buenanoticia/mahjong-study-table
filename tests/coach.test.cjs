'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Majiang = require('@kobalab/majiang-core');
const Coach = require('../src/coach');
const Tiles = require('../src/tiles');

test('Unicode tile mapping and dora cycles', () => {
  assert.equal(Tiles.tileGlyph('m1').codePointAt(0), 0x1f007);
  assert.equal(Tiles.tileGlyph('s1').codePointAt(0), 0x1f010);
  assert.equal(Tiles.tileGlyph('p1').codePointAt(0), 0x1f019);
  assert.equal(Tiles.tileGlyph('z5').codePointAt(0), 0x1f006);
  assert.equal(Tiles.tileGlyph('z6').codePointAt(0), 0x1f005);
  assert.equal(Tiles.tileGlyph('z7').codePointAt(0), 0x1f004);
  assert.equal(Tiles.tileName('z7_*+'), '中');
  for (const [indicator, expected] of [['m9','m1'], ['s4','s5'], ['z4','z1'], ['z5','z6'], ['z6','z7'], ['z7','z5']]) {
    assert.equal(Tiles.doraFromIndicator(indicator), expected);
  }
});

test('two-sided wait exact shanten and unobserved counts', () => {
  const hand = Majiang.Shoupai.fromString('m123456p123s56z11s9');
  const initial = hand.toString();
  const candidates = Coach.rankDiscards(hand, {discards: [[], ['s4'], ['s7'], []], doraIndicators: ['s4']});
  assert.equal(candidates[0].tile, 's9');
  assert.equal(candidates[0].code, 's9_');
  assert.equal(candidates[0].shanten, 0);
  assert.deepEqual(candidates[0].acceptance, [{tile: 's4', count: 2}, {tile: 's7', count: 3}]);
  assert.equal(candidates[0].ukeire, 5);
  assert.equal(hand.toString(), initial, 'analysis cannot mutate the live hand');
});

test('called river is counted once and kan consumes four known copies', () => {
  const counts = Coach.visibleCounts('m123p123s123z11,m7777', {
    seat: 0,
    discards: [[], ['z5+'], ['m8'], []],
    melds: [['m7777'], [], ['z555-'], []],
    doraIndicators: ['s4']
  });
  assert.equal(counts.m7, 4);
  assert.equal(counts.z5, 3);
  assert.equal(counts.m8, 1);
  assert.equal(counts.s4, 1);
});

test('discarded tile remains known when counting the candidate wait', () => {
  const r = Coach.rankDiscards('m123456789p123s11', {discards: [[], ['s1'], [], []]});
  const x = r.find(x => x.tile === 's1');
  assert.equal(x.shanten, 0);
  assert.deepEqual(x.acceptance, [{tile: 's1', count: 1}]);
  assert.equal(x.furiten, true);
});

test('seven pairs and thirteen orphans are included in initial theory', () => {
  const seven = Coach.startingPlan('m1122p3344s5566z1');
  assert.equal(seven.shanten, 0);
  assert.equal(seven.sevenPairsShanten, 0);
  assert.ok(seven.targets.some(t => t.name === '七対子'));
  const orphans = Coach.startingPlan('m19p19s19z1234567');
  assert.equal(orphans.kokushiShanten, 0);
  assert.ok(orphans.targets.some(t => t.name === '国士無双'));
});

test('recommendations obey legal discards, including riichi tsumogiri', () => {
  const hand = Majiang.Shoupai.fromString('m123456p123s56z11s9*');
  const results = Coach.rankDiscards(hand, {}, ['s9_']);
  assert.equal(results.length, 1);
  assert.equal(results[0].code, 's9_');
  const called = Majiang.Shoupai.fromString('m125p123s123z11').fulou('m123-');
  const options = called.get_dapai();
  assert.ok(!options.includes('m3'));
  assert.ok(Coach.rankDiscards(called).every(x => options.includes(x.code)));
});

test('genbutsu is opponent-specific, suji is never labelled safe', () => {
  const context = {seat: 0, discards: [[], ['m1', 'm4*'], ['p2*'], []], riichi: [false, true, true, false]};
  const risk = Coach.assessRisk('m1', context, {});
  assert.notEqual(risk.level, 'safe');
  assert.equal(risk.details.find(x => x.seat === 1).safe, true);
  assert.equal(risk.details.find(x => x.seat === 2).safe, false);
  const suji = Coach.assessRisk('m7', context, {});
  assert.notEqual(suji.level, 'safe');
  assert.ok(suji.reasons.some(x => x.includes('スジ')));
});

test('public-only analysis ignores unknown hands and true wall data', () => {
  const hand = 'm24679p12368s257z1';
  const context = {seat: 0, discards: [[], ['p4*'], [], []], doraIndicators: ['s3']};
  const a = Coach.rankDiscards(hand, {...context, hands: ['secret one'], wall: ['m1']});
  const b = Coach.rankDiscards(hand, {...context, hands: ['different secret'], wall: ['z7', 'z7']});
  assert.deepEqual(a, b);
});

test('yakuhai call can advance a hand; no-yaku call is not recommended', () => {
  const called = Coach.adviseCall('m123456p246s22z55', 'z555+', {seat: 0});
  assert.equal(called.type, 'ポン');
  assert.ok(called.guaranteedYaku.includes('役牌'));
  assert.equal(called.recommended, true);
  const noYaku = Coach.adviseCall('m123p123s123z1122', 'z222+', {seat: 0, roundWind: 0});
  assert.equal(noYaku.recommended, false);
  assert.ok(noYaku.reasons.some(x => x.includes('役なし')));
});

test('kan advice warns about other players and distinguishes closed kan', () => {
  const kan = Coach.adviseCall('m111123p123s123z11', 'm1111', {discards: [[], ['p4*'], [], []]});
  assert.equal(kan.type, '暗槓');
  assert.equal(kan.recommended, false);
  assert.ok(kan.reasons.some(x => x.includes('ドラ表示')));
  assert.ok(!kan.reasons.some(x => x.includes('門前を崩す')));
});

test('rank all discards stays comfortably interactive', () => {
  const hands = ['m24679p12368s257z1', 'm1122334455667p1', 'm123456p123s56z11s9', 'm19p19s19z1234567m1'];
  const start = performance.now();
  for (let n = 0; n < 40; n++) Coach.rankDiscards(hands[n % hands.length], {discards: [[], ['p4*'], [], []]});
  const perHand = (performance.now() - start) / 40;
  assert.ok(perHand < 500, `${perHand.toFixed(1)} ms per hand should be under 500 ms`);
});

test('fifth-own-copy-only wait is not taught as formal tenpai', () => {
  const hand = 'z1,z111+,m123-,p123-,s123-';
  const plan = Coach.startingPlan(hand);
  assert.equal(plan.shanten, 1);
  assert.equal(plan.invalidFifthCopy, true);
  assert.ok(plan.lines.some(line => line.includes('規定上はノーテン')));
  const candidates = Coach.rankDiscards('z1z2,z111+,m123-,p123-,s123-');
  assert.equal(candidates[0].tile, 'z1');
  assert.equal(candidates[0].shanten, 0);
  const impossible = candidates.find(x => x.tile === 'z2');
  assert.equal(impossible.shanten, 1);
  assert.equal(impossible.invalidFifthCopy, true);
  assert.ok(!impossible.acceptance.some(x => x.tile === 'z1'));
});

test('waits exhausted in opponents public tiles are still formal tenpai', () => {
  const context = {discards: [[], ['s4', 's4'], ['s4', 's4', 's7', 's7'], ['s7', 's7']]};
  const candidate = Coach.rankDiscards('m123456p123s56z11s9', context).find(x => x.tile === 's9');
  assert.equal(candidate.shanten, 0);
  assert.equal(candidate.ukeire, 0);
  assert.equal(candidate.invalidFifthCopy, false);
});
