const test = require('node:test');
const assert = require('node:assert/strict');
const Majiang = require('@kobalab/majiang-core');
const { MahjongGame } = require('../src/game');
const Coach = require('../src/coach');
const { RULE } = require('../src/rules');

function seededWalls(game, seed) {
  let value = seed >>> 0;
  const random = () => { value ^= value << 13; value ^= value >>> 17; value ^= value << 5; return (value >>> 0) / 4294967296; };
  const qipai = game._engine.qipai;
  game._engine.qipai = function (wall) {
    if (!wall) {
      const original = Math.random;
      try { Math.random = random; wall = new Majiang.Shan(RULE); }
      finally { Math.random = original; }
    }
    return qipai.call(this, wall);
  };
}

function waitFor(game, predicate, timeout = 5000) {
  if (predicate(game.getState())) return Promise.resolve(game.getState());
  return new Promise((resolve, reject) => {
    const previous = game.onChange;
    const timer = setTimeout(() => { game.onChange = previous; reject(new Error('Timed out: ' + game.phase)); }, timeout);
    game.onChange = state => {
      previous(state);
      if (state.phase === 'error' || predicate(state)) {
        clearTimeout(timer); game.onChange = previous;
        if (state.phase === 'error') reject(new Error(state.error)); else resolve(state);
      }
    };
  });
}

test('deal pause, discard review and save boundary reveal no hidden opponent data', async () => {
  const game = new MahjongGame({ delay: 0 });
  seededWalls(game, 123);
  game.start();
  const deal = await waitFor(game, state => state.phase === 'deal');
  assert.equal(deal.players[0].hand.length, 13);
  assert.equal(deal.remaining, 70);
  for (const opponent of deal.players.filter(p => !p.human)) {
    assert.equal(opponent.hand, null); assert.equal(opponent.handString, null);
    assert.equal(opponent.handCount, 13);
  }
  assert.equal('wall' in deal.context, false);
  assert.equal('shoupai' in deal.context, false);
  game.action({ type: 'continue' });
  const turn = await waitFor(game, state => state.phase === 'turn');
  const tile = turn.legal.discards[0];
  game.action({ type: 'discard', tile });
  const review = await waitFor(game, state => state.phase === 'review');
  assert.equal(review.review.before.handString, turn.handString);
  assert.deepEqual(review.review.before.context, turn.context);
  assert.equal(review.players[review.humanSeat].river.at(-1), tile);
  const number = review.eventNumber;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(game.getState().eventNumber, number, 'AI must wait until review is resumed');
  assert.throws(() => game.action({ type: 'discard', tile }), /選べない/);
  const save = game.exportSave();
  assert.equal(save.format, 'mahjong-coach-save');
  for (const corrupt of [
    value => { value.engine._model.shan._pai[0] = 'm0'; },
    value => { value.players[0].menfeng = 9; },
    value => { value.session.phase = 'turn'; },
    value => { value.engine._model.defen[0] += 1000; },
    value => { value.session.legal.discards = ['<script>']; },
  ]) {
    const invalid = JSON.parse(JSON.stringify(save)); corrupt(invalid);
    assert.throws(() => MahjongGame.fromSave(invalid), /不正/);
  }
  assert.throws(() => MahjongGame.fromSave(JSON.parse('{"__proto__":{"polluted":true}}')), /不正/);
  const restored = MahjongGame.fromSave(JSON.parse(JSON.stringify(save)), { delay: 0 });
  assert.deepEqual(restored.getState(), review);
  game.destroy();
  restored.action({ type: 'continue' });
  const next = await waitFor(restored, state => ['turn', 'call', 'result'].includes(state.phase));
  assert.notEqual(next.eventNumber, number);
  restored.destroy();
});

test('three complete hanchans conserve points and survive repeated decision-boundary restoration', { timeout: 30000 }, async () => {
  let restores = 0, reviewed = 0, callPrompts = 0, kans = 0, wins = 0;
  for (const seed of [43, 7919, 20261128]) {
    await new Promise((resolve, reject) => {
      let game, boundaries = 0, previousRestoredEvent = -1, settledScores;
      const restoredPhases = new Set();
      const onChange = state => {
        try {
          if (state.phase === 'error') throw new Error(state.error);
          if (state.phase === 'thinking') { assert.equal(game.exportSave(), null); return; }
          if (state.phase === 'finished') {
            assert.equal(state.final.scores.reduce((a, b) => a + b, 0) + state.final.unclaimedRiichiSticks * 1000, 120000);
            assert.equal(game.exportPaipu().log.length >= 8, true);
            assert.equal(state.roundWind, 1);
            if (settledScores) assert.deepEqual(state.final.scores, settledScores, 'the final result must not apply transfers twice');
            const save = game.exportSave();
            const restored = MahjongGame.fromSave(save, { delay: 0 });
            assert.deepEqual(restored.getState(), state);
            restored.destroy();
            game.destroy(); resolve(); return;
          }
          assert.equal(state.players.reduce((a, p) => a + p.score, 0) + state.riichiSticks * 1000, 120000);
          // Restore exact decisions repeatedly, including drawn tile, furiten and
          // pending AI replies. New walls are seeded again after a restore.
          if ((++boundaries % 19 === 0 || !restoredPhases.has(state.phase)) && previousRestoredEvent !== state.eventNumber) {
            previousRestoredEvent = state.eventNumber;
            restoredPhases.add(state.phase);
            const save = game.exportSave(); game.destroy();
            game = MahjongGame.fromSave(save, { delay: 0, onChange });
            seededWalls(game, seed + boundaries);
            assert.deepEqual(game.getState(), state);
            restores++;
            return;
          }
          if (['deal', 'review', 'result'].includes(state.phase)) {
            if (state.phase === 'deal' && settledScores) {
              assert.deepEqual(state.players.slice().sort((a, b) => a.id - b.id).map(p => p.score), settledScores,
                'the next deal must apply the result exactly once');
            }
            if (state.phase === 'review') reviewed++;
            if (state.phase === 'result') {
              settledScores = state.players.slice().sort((a, b) => a.id - b.id).map(p => p.score);
              if (state.result.type === 'win') wins++;
            }
            game.action({ type: 'continue' });
          } else if (state.phase === 'tenpai') game.action({ type: 'tenpai' });
          else if (state.phase === 'call') {
            callPrompts++;
            const recommended = state.legal.calls.find(c => Coach.adviseCall(state.handString, c.meld, state.context).recommended);
            game.action({ type: state.legal.canRon ? 'win' : recommended ? 'call' : 'pass', meld: recommended?.meld });
          } else if (state.phase === 'turn') {
            if (state.legal.canTsumo) game.action({ type: 'win' });
            else if (state.legal.kans.length) { kans++; game.action({ type: 'kan', meld: state.legal.kans[0] }); }
            else {
              const candidate = Coach.rankDiscards(state.handString, state.context, state.legal.discards)[0];
              game.action({ type: state.legal.riichiDiscards.includes(candidate.code) ? 'riichi' : 'discard', tile: candidate.code });
            }
          } else throw new Error('Unexpected phase ' + state.phase);
        } catch (error) { game.destroy(); reject(error); }
      };
      game = new MahjongGame({ delay: 0, onChange });
      seededWalls(game, seed);
      game.start();
    });
  }
  assert.ok(restores > 10);
  assert.ok(reviewed > 100);
  assert.ok(callPrompts > 10);
  assert.ok(wins > 10);
});
