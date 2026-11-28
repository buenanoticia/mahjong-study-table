'use strict';

// Independent regression fixtures for the normal Saikouisen rules.
// Rule source: https://saikouisen.com/pdf/saikouisen_regulation.pdf
// The 44th official answer sheet confirms double-wind pairs = 2 fu;
// the 38th official answer sheet confirms equal-score uma sharing.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('@kobalab/majiang-core');
const { RULE, formalWaits, finalStanding } = require('../src/rules');
const { SaikouisenGame, MahjongGame, tilesOf } = require('../src/game');

const hand = text => M.Shoupai.fromString(text);
function score(text, ron, extra = {}) {
  return M.Util.hule(hand(text), ron, {
    rule: RULE, zhuangfeng: 0, menfeng: 2,
    hupai: {}, baopai: [], jicun: { changbang: 0, lizhibang: 0 },
    ...extra,
  });
}

test('all tiles in the 136-tile wall are ordinary tiles, with four of each', () => {
  const wall = new M.Shan(RULE)._pai;
  assert.equal(wall.length, 136);
  assert.equal(wall.some(p => /0/.test(p)), false);
  const counts = Object.groupBy(wall, p => p);
  assert.equal(Object.keys(counts).length, 34);
  assert.ok(Object.values(counts).every(copies => copies.length === 4));
});

test('double-wind pair adds 2 fu: closed dealer riichi is 40 fu / 2000', () => {
  const result = score('m111567p56s234z11', 'p4+', {
    menfeng: 0, hupai: { lizhi: 1 },
  });
  assert.equal(result.fu, 40);
  assert.equal(result.fanshu, 1);
  assert.equal(result.defen, 2000);
});

test('30 fu 4 han and 60 fu 3 han both round up to mangan', () => {
  const a = score('m234567p234s56z22', 's4-', {
    hupai: { lizhi: 1 }, baopai: ['m1', 's3'],
  });
  const b = score('p111s46z11,m2222,z555+', 's5-', { baopai: ['z4'] });
  assert.deepEqual([a.fu, a.fanshu, a.defen], [30, 4, 8000]);
  assert.deepEqual([b.fu, b.fanshu, b.defen], [60, 3, 8000]);
});

test('13+ ordinary han is sanbaiman, not counted yakuman', () => {
  const result = score('m1122334455667', 'm7+', { baopai: ['m1', 'm1', 'm1'] });
  assert.ok(result.fanshu >= 13);
  assert.equal(result.defen, 24000);
  assert.equal(result.damanguan, undefined);
});

test('kokushi thirteen-sided wait is a single yakuman', () => {
  const result = score('m19p19s19z1234567', 'z1+');
  assert.equal(result.damanguan, 1);
  assert.equal(result.defen, 32000);
});

test('different yakuman combine: daisangen plus all honors is 64000', () => {
  const result = score('z1112255566677', 'z7+');
  assert.equal(result.damanguan, 2);
  assert.equal(result.defen, 64000);
});

test('called daisangen and daiminkan do not create responsibility payment', () => {
  const result = score('z22,z555+,z666+,z777+,m1111-', null);
  assert.deepEqual(result.fenpei, [-16000, -8000, 32000, -8000]);
});

test('a complete no-yaku hand cannot ron, regardless of potential dora', () => {
  const h = hand('m123456p789s55z44');
  assert.equal(M.Game.allow_hule(RULE, h, 'z4+', 0, 2, false, true), false);
  assert.equal(score(h.toString(), 'z4+', { baopai: ['z3', 'z3'] }).hupai, undefined);
});

test('furiten blocks even a valid riichi ron but does not block tsumo', () => {
  const h = hand('m234567p234s56z22');
  assert.equal(M.Game.allow_hule(RULE, h, 's4+', 0, 2, true, false), false);
  assert.equal(M.Game.allow_hule(RULE, h.clone().zimo('s4'), null, 0, 2, true, false), true);
});

test('fifth own copy cannot form formal tenpai, including own called melds', () => {
  const h = hand('z1,z111+,m123-,p123-,s123-');
  assert.equal(M.Util.xiangting(h), 0);
  assert.deepEqual(formalWaits(h), []);
  assert.deepEqual(formalWaits(hand('z2,z111+,m123-,p123-,s123-')), ['z2']);
});

test('formal tenpai does not require a yaku or an unseen copy', () => {
  assert.deepEqual(formalWaits(hand('m123456p789s55z44')), ['s5', 'z4']);
});

test('strict riichi kan rejects decomposition loss even if waits are unchanged', () => {
  const ambiguous = hand('m222333444p789z1*').zimo('m2');
  assert.deepEqual(M.Game.get_gang_mianzi(RULE, ambiguous, null, 20, 0), []);
  const unambiguous = hand('m111p234567s78z22*').zimo('m1');
  assert.deepEqual(M.Game.get_gang_mianzi(RULE, unambiguous, null, 20, 0), ['m1111']);
});

test('no kan with an empty live wall or four kans already completed', () => {
  const h = hand('m111p234567s78z22').zimo('m1');
  assert.deepEqual(M.Game.get_gang_mianzi(RULE, h, null, 0, 0), []);
  assert.deepEqual(M.Game.get_gang_mianzi(RULE, h, null, 20, 4), []);
});

test('chi is limited to the upper player and forbidden on the last discard', () => {
  const h = hand('m123p123s123z1122');
  assert.ok(M.Game.get_chi_mianzi(RULE, h, 'm4-', 10).includes('m234-'));
  assert.deepEqual(M.Game.get_chi_mianzi(RULE, h, 'm4+', 10), []);
  assert.deepEqual(M.Game.get_chi_mianzi(RULE, h, 'm4-', 0), []);
});

test('suji kuikae after 23 chi on 4 forbids discarding 1', () => {
  const h = hand('m123p123s123z1122').fulou('m234-');
  assert.equal(M.Game.get_dapai(RULE, h).includes('m1'), false);
  assert.ok(M.Game.get_dapai(RULE, h).includes('p1'));
});

test('negative score and fewer than four wall tiles do not forbid riichi', () => {
  const h = hand('m234567p234s56z22').zimo('z7');
  assert.equal(M.Game.allow_lizhi(RULE, h, 'z7_', 1, -1000), true);
});

test('no abortive draw for nine terminals', () => {
  const h = hand('m19p19s19z1234567').zimo('m1');
  assert.equal(M.Game.allow_pingju(RULE, h, true), false);
});

test('ties share the occupied uma positions and are displayed at equal rank', () => {
  const a = finalStanding([40000, 40000, 20000, 20000]);
  assert.deepEqual(a.ranks, [1, 1, 3, 3]);
  assert.deepEqual(a.uma, [20, 20, -20, -20]);
  assert.deepEqual(a.points, [30, 30, -30, -30]);
  assert.deepEqual(finalStanding([35000, 35000, 35000, 15000]).uma, [10, 10, 10, -30]);
  assert.deepEqual(finalStanding([30000, 30000, 30000, 30000]).points, [0, 0, 0, 0]);
});

test('unclaimed final riichi sticks are not silently given to the winner', () => {
  const result = finalStanding([40000, 40000, 20000, 19000]);
  assert.deepEqual(result.points, [30, 30, -20, -41]);
  assert.equal(result.points.reduce((a, b) => a + b, 0), -1);
});

function ruleGame() {
  const game = new SaikouisenGame([{}, {}, {}, {}], null, RULE);
  // Execute rule transitions immediately without running a match or UI timers.
  game.delay = fn => fn();
  game.call_players = (type, messages) => { game.lastBroadcast = { type, messages }; };
  game._paipu = { log: [[]] };
  game.model.shan = { paishu: 20 };
  game.model.lunban = 0;
  return game;
}

test('wait display is empty while a drawn tile still needs to be discarded', () => {
  const h = hand('m234567p234s56z22').zimo('z7');
  assert.doesNotThrow(() => formalWaits(h));
  assert.deepEqual(formalWaits(h), []);
});

test('game riichi override permits no-draw riichi but rejects the last discard', () => {
  const game = ruleGame();
  game.model.shoupai = [hand('m234567p234s56z22').zimo('z7')];
  game.model.shan.paishu = 1;
  assert.equal(game.allow_lizhi('z7_'), true);
  game.model.shan.paishu = 0;
  assert.equal(game.allow_lizhi('z7_'), false);
});

test('a sole fifth-copy wait behind an ankan cannot be declared riichi', () => {
  const game = ruleGame();
  game.model.shoupai = [hand('m123p35s123z11,p4444').zimo('z7')];
  assert.equal(game.allow_lizhi('z7_'), false);
  assert.deepEqual(game.allow_lizhi(), []);
});

test('simultaneous ron awards the player closest after the discarder only', () => {
  const game = ruleGame();
  game._status = 'dapai';
  game._dapai = 's4';
  game._hule = [];
  game._neng_rong = [true, true, true, true];
  game._reply = [{}, { hule: '-' }, { hule: '-' }, {}];
  game.model.shoupai = [
    hand('m123456p789s55z44'),
    hand('m234567p234s56z22*'),
    hand('m678p678s56z33344'),
    hand('m147p258s369z1234'),
  ];
  let winners;
  game.hule = () => { winners = [...game._hule]; };
  game.reply_dapai();
  assert.deepEqual(winners, [1]);
});

test('exhaustive draw treats sole fifth own copy as noten for payments', () => {
  const game = ruleGame();
  game.model.shoupai = [
    hand('z1,z111+,m123-,p123-,s123-'),
    hand('m123456p789s55z44'),
    hand('m147p258s369z1234'),
    hand('m147p258s369z1234'),
  ];
  game.pingju('', game.model.shoupai.map(h => h.toString()));
  const result = game.lastBroadcast.messages[0].pingju;
  assert.deepEqual(result.fenpei, [-1000, 3000, -1000, -1000]);
  assert.equal(result.shoupai[0], '');
  assert.notEqual(game._lianzhuang, true);
});

test('South 4 dealer continues even when leading, then hanchan ends on rotation', () => {
  const game = ruleGame();
  game.model.zhuangfeng = 1;
  game.model.jushu = 3;
  game._max_jushu = 7;
  game.model.defen = [60000, 30000, 20000, 10000];
  game._lianzhuang = true;
  let next;
  game.qipai = () => { next = 'deal'; };
  game.jieju = () => { next = 'end'; };
  game.last();
  assert.equal(next, 'deal');
  assert.equal(game.model.zhuangfeng, 1);
  assert.equal(game.model.jushu, 3);
  game._lianzhuang = false;
  game.last();
  assert.equal(next, 'end');
});

test('a negative score does not terminate an earlier hand', () => {
  const game = ruleGame();
  game._max_jushu = 7;
  game.model.defen = [-1000, 61000, 30000, 30000];
  game._lianzhuang = false;
  let next;
  game.qipai = () => { next = 'deal'; };
  game.jieju = () => { next = 'end'; };
  game.last();
  assert.equal(next, 'deal');
  assert.equal(game.model.jushu, 1);
});

test('actual end transition preserves unclaimed sticks and shared scores', () => {
  const game = ruleGame();
  game.model.defen = [40000, 40000, 20000, 19000];
  game.model.lizhibang = 1;
  game.jieju();
  assert.deepEqual(game.model.defen, [40000, 40000, 20000, 19000]);
  const final = game.lastBroadcast.messages[0].jieju;
  assert.equal(final.unclaimedRiichiSticks, 1);
  assert.deepEqual(final.rank, [1, 1, 3, 4]);
  assert.deepEqual(final.point, ['30.0', '30.0', '-20.0', '-41.0']);
});

function waitState(game, predicate) {
  const initial = game.getState();
  if (predicate(initial)) return Promise.resolve(initial);
  return new Promise((resolve, reject) => {
    const previous = game.onChange;
    const timer = setTimeout(() => {
      game.onChange = previous;
      reject(new Error(`Expected decision did not arrive (${game.phase})`));
    }, 5000);
    game.onChange = state => {
      previous(state);
      if (state.phase === 'error' || predicate(state)) {
        clearTimeout(timer);
        game.onChange = previous;
        if (state.phase === 'error') reject(new Error(state.error));
        else resolve(state);
      }
    };
  });
}

function furitenFixture() {
  const game = new MahjongGame({ delay: 0, advisor: {
    // The three test opponents always discard their draw; none starts tenpai.
    rankDiscards: (_hand, _context, legal) => [{ code: legal.find(p => p.endsWith('_')) || legal[0], ukeire: 0 }],
    adviseCall: () => ({ recommended: false }),
  } });
  const original = game._engine.qipai;
  game._engine.qipai = function () {
    const openingHands = [
      'm234567p234s56z22',
      'm147p258s369z1346',
      'm258p369s147z1247',
      'm369p147s258z3567',
    ];
    const firstDraws = ['z7', 's4', 's7', 'z6', 'z5'];
    const sequence = openingHands.flatMap(text => tilesOf(hand(text))).concat(firstDraws);
    const wall = new M.Shan(RULE);
    const remaining = wall._pai.slice();
    for (const tile of sequence) {
      const index = remaining.indexOf(tile);
      assert.notEqual(index, -1, 'fixture must contain at most four of every tile');
      remaining.splice(index, 1);
    }
    wall._pai = remaining.concat(sequence.toReversed());
    wall._baopai = [wall._pai[4]];
    wall._fubaopai = [wall._pai[9]];
    return original.call(this, wall);
  };
  return game;
}

for (const declareRiichi of [false, true]) {
  test(`${declareRiichi ? 'riichi' : 'temporary'} missed-ron furiten follows the complete human action path`, async t => {
    const game = furitenFixture();
    t.after(() => game.destroy());
    game.start();
    await waitState(game, s => s.phase === 'deal');
    game.action({ type: 'continue' });
    await waitState(game, s => s.phase === 'turn');
    game.action({ type: declareRiichi ? 'riichi' : 'discard', tile: 'z7_' });
    await waitState(game, s => s.phase === 'review');
    game.action({ type: 'continue' });
    const offered = await waitState(game, s => s.phase === 'call');
    assert.equal(offered.call.tile, 's4');
    assert.equal(offered.legal.canRon, true);
    assert.equal(offered.furiten, false, 'a currently legal ron is not a missed ron yet');
    game.action({ type: 'pass' });
    const next = await waitState(game, s => s.phase === 'turn' || s.phase === 'call');
    assert.equal(next.phase, 'turn', 'the other wait s7 must not offer another ron in this cycle');
    assert.equal(next.drawnTile, 'z5');
    assert.equal(next.furiten, true, 'temporary furiten ends on discard, not on the draw');
    game.action({ type: 'discard', tile: 'z5_' });
    const reviewed = await waitState(game, s => s.phase === 'review');
    assert.equal(reviewed.furiten, declareRiichi, 'only missed ron after riichi remains permanent');
    if (declareRiichi) {
      assert.ok(reviewed.context.safeTiles[0].includes('s4'));
      assert.ok(reviewed.context.safeTiles[0].includes('s7'));
      assert.ok(reviewed.context.safeTiles[0].includes('z6'));
    }
    const restored = MahjongGame.fromSave(game.exportSave(), { delay: 0 });
    t.after(() => restored.destroy());
    assert.equal(restored.getState().furiten, declareRiichi);
    assert.deepEqual(restored.getState().context.safeTiles, reviewed.context.safeTiles);
  });
}
