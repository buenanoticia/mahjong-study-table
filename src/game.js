'use strict';

const Majiang = require('@kobalab/majiang-core');
const { RULE, formalWaits, finalStanding } = require('./rules');
const Coach = require('./coach');

const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const direction = (from, to) => '_+=-'[(4 + from - to) % 4];
const emptyLegal = () => ({ discards: [], riichiDiscards: [], kans: [], calls: [], canTsumo: false, canRon: false, canDeclareTenpai: false });

function tilesOf(hand, separateDraw = true) {
  const list = [];
  if (!hand) return list;
  for (const s of ['m', 'p', 's', 'z']) {
    for (let n = 1; n < hand._bingpai[s].length; n++) {
      for (let k = 0; k < hand._bingpai[s][n]; k++) list.push(s + n);
    }
  }
  if (separateDraw && hand._zimo && hand._zimo.length === 2) {
    const index = list.indexOf(hand._zimo);
    if (index >= 0) list.splice(index, 1);
    list.push(hand._zimo);
  }
  return list;
}

function contextFor(player) {
  const board = player.model;
  return {
    seat: player._menfeng,
    roundWind: board.zhuangfeng,
    discards: board.he.map(he => he._pai.slice()),
    melds: board.shoupai.map(hand => hand._fulou.slice()),
    riichi: board.shoupai.map(hand => !!hand.lizhi),
    doraIndicators: board.shan.baopai.slice(),
    remaining: board.shan.paishu,
    points: board.player_id.map(id => board.defen[id]),
    turn: board.he[player._menfeng]._pai.length + 1,
    safeTiles: (player._safeTiles || [[], [], [], []]).map(tiles => tiles.slice()),
  };
}

function riichiDiscards(player) {
  if (player.shan.paishu === 0) return []; // The last river tile cannot declare riichi.
  const candidates = player.allow_lizhi(player.shoupai) || [];
  return candidates.filter(p => formalWaits(player.shoupai.clone().dapai(p)).length);
}

function callsFor(player, discard) {
  if (discard.l === player._menfeng) return [];
  const p = discard.p.slice(0, 2) + direction(discard.l, player._menfeng);
  return [
    ...(player.get_gang_mianzi(player.shoupai, p) || []).map(meld => ({ type: 'kan', label: '大明槓', meld })),
    ...(player.get_peng_mianzi(player.shoupai, p) || []).map(meld => ({ type: 'pon', label: 'ポン', meld })),
    ...(player.get_chi_mianzi(player.shoupai, p) || []).map(meld => ({ type: 'chi', label: 'チー', meld })),
  ];
}

/** Small adaptations required where the upstream defaults differ from Saikouisen. */
class SaikouisenGame extends Majiang.Game {
  allow_lizhi(p) {
    if (this._model.shan.paishu === 0) return false;
    const allowed = super.allow_lizhi(p);
    if (!allowed) return false;
    if (p) return formalWaits(this._model.shoupai[this._model.lunban].clone().dapai(p)).length > 0;
    return allowed.filter(tile => formalWaits(this._model.shoupai[this._model.lunban].clone().dapai(tile)).length);
  }

  pingju(name, shoupai = ['', '', '', '']) {
    if (!name) {
      shoupai = shoupai.slice();
      for (let seat = 0; seat < 4; seat++) {
        if (!formalWaits(this._model.shoupai[seat]).length) shoupai[seat] = '';
      }
    }
    return super.pingju(name, shoupai);
  }

  jieju() {
    const standings = finalStanding(this._model.defen);
    this._paipu.defen = this._model.defen.slice();
    this._paipu.rank = standings.ranks;
    this._paipu.point = standings.points.map(point => point.toFixed(1));
    this._paipu.uma = standings.uma;
    // Art.39.12: unclaimed riichi sticks stay on the table after the last draw.
    this._paipu.unclaimedRiichiSticks = this._model.lizhibang;
    this.call_players('jieju', [0, 1, 2, 3].map(() => ({ jieju: clone(this._paipu) })), 0);
    if (this._view) this._view.summary(this._paipu);
    if (this._handler) this._handler();
  }
}

// Synchronous message broadcast makes every saved pause an atomic game boundary.
// Advancement is asynchronous and only happens once ALL players have replied.
class ControlledGame extends SaikouisenGame {
  constructor(players, owner) {
    super(players, () => {}, clone(RULE), '麻雀の学習卓');
    this.owner = owner;
    this._model.player = ['あなた', 'AI 1', 'AI 2', 'AI 3'];
    this._dispatching = false;
    this._queued = false;
  }

  call_players(type, messages) {
    if (this.owner._destroyed) return;
    this._status = type;
    this._reply = [];
    this._dispatching = true;
    for (let seat = 0; seat < 4; seat++) {
      const id = this._model.player_id[seat];
      this._players[id].action(messages[seat], reply => this.reply(id, reply));
    }
    this._dispatching = false;
    this.owner._afterEvent(type);
    this._queueNext();
  }

  notify_players(type, messages) {
    if (this.owner._destroyed) return;
    for (let seat = 0; seat < 4; seat++) {
      this._players[this._model.player_id[seat]].action(messages[seat]);
    }
  }

  reply(id, reply) {
    this._reply[id] = reply || {};
    if (!this._dispatching) this._queueNext();
  }

  _queueNext() {
    if (this._queued || this.owner._destroyed || this._reply.filter(Boolean).length < 4) return;
    if (this._status === 'jieju') return;
    this._queued = true;
    this.owner._schedule(() => {
      this._queued = false;
      this.next();
    }, 0);
  }

  delay(callback) {
    this.owner._schedule(callback, this.owner.delay);
  }
}

class StudyPlayer extends Majiang.Player {
  constructor(owner, id) {
    super();
    this.owner = owner;
    this.playerId = id;
    this._safeTiles = [[], [], [], []];
  }

  action(message, callback) {
    if (message.qipai) this._safeTiles = [[], [], [], []];
    super.action(message, callback);
    if (message.dapai) {
      for (let seat = 0; seat < 4; seat++) {
        if (this.model.shoupai[seat].lizhi) {
          const tile = message.dapai.p.slice(0, 2);
          if (!this._safeTiles[seat].includes(tile)) this._safeTiles[seat].push(tile);
        }
      }
    }
  }

  action_kaiju() { this._callback({}); }

  action_qipai() {
    if (this.playerId === 0) {
      this.owner.review = null;
      this.owner.result = null;
      this.owner._pause('deal');
    } else this._callback({});
  }

  action_zimo(zimo, gangzimo) {
    if (zimo.l !== this._menfeng) return this._callback({});
    const legal = emptyLegal();
    legal.discards = this.get_dapai(this.shoupai) || [];
    legal.riichiDiscards = riichiDiscards(this);
    legal.kans = this.get_gang_mianzi(this.shoupai) || [];
    legal.canTsumo = this.allow_hule(this.shoupai, null, gangzimo);
    if (this.playerId === 0) return this.owner._pause('turn', legal);
    if (legal.canTsumo) return this._callback({ hule: '-' });
    const context = contextFor(this);
    // Do not add risk against an opponent's riichi just to gain an extra dora.
    if (legal.kans.length && !context.riichi.some((yes, seat) => yes && seat !== this._menfeng)) {
      const before = Majiang.Util.xiangting(this.shoupai);
      const meld = legal.kans.find(m => Majiang.Util.xiangting(this.shoupai.clone().gang(m)) <= before);
      if (meld) return this._callback({ gang: meld });
    }
    this._callback({ dapai: this._chooseDiscard(legal, context) });
  }

  _chooseDiscard(legal, context = contextFor(this)) {
    const ranked = this.owner.advisor.rankDiscards(this.shoupai, context, legal.discards);
    let tile = ranked[0]?.code;
    if (!legal.discards.includes(tile)) tile = legal.discards[0];
    const ready = legal.riichiDiscards?.includes(tile);
    // Basic AI: generally declare on a useful ready hand, but avoid late empty waits.
    if (ready && (ranked[0]?.ukeire || 0) > 0 && this.shan.paishu > 0) tile += '*';
    return tile;
  }

  _exhaustReply() {
    return this.shan.paishu === 0 && formalWaits(this.shoupai).length
      ? { daopai: this.shoupai.toString() } : {};
  }

  _needsDeclaration() {
    return this.shan.paishu === 0 && !this.shoupai.lizhi && formalWaits(this.shoupai).length > 0;
  }

  action_dapai(discard) {
    if (discard.l === this._menfeng) {
      if (this.playerId === 0) {
        this.owner.review = this.owner._nextReview;
        this.owner._nextReview = null;
        this.owner._pause('review');
      } else this._callback(this._exhaustReply());
      return;
    }
    const p = discard.p.slice(0, 2) + direction(discard.l, this._menfeng);
    const legal = emptyLegal();
    legal.calls = callsFor(this, discard);
    legal.canRon = this.allow_hule(this.shoupai, p);
    if (this.playerId === 0) {
      if (legal.calls.length || legal.canRon) {
        this.owner.call = { from: discard.l, tile: discard.p.slice(0, 2), isChankan: false };
        this.owner._pause('call', legal);
      } else if (this._needsDeclaration()) this.owner._pauseTenpai();
      else this._callback(this._exhaustReply());
      return;
    }
    if (legal.canRon) return this._callback({ hule: '-' });
    const context = contextFor(this);
    const choices = legal.calls.map(option => ({ ...option, advice: this.owner.advisor.adviseCall(this.shoupai, option.meld, context) }));
    const recommended = choices.filter(option => option.advice.recommended)
      .sort((a, b) => a.advice.afterShanten - b.advice.afterShanten);
    if (recommended.length) return this._callback({ fulou: recommended[0].meld });
    this._callback(this._exhaustReply());
  }

  action_fulou(fulou) {
    if (fulou.l !== this._menfeng || /^[mpsz]\d{4}/.test(fulou.m)) return this._callback({});
    const legal = emptyLegal();
    legal.discards = this.get_dapai(this.shoupai) || [];
    if (this.playerId === 0) this.owner._pause('turn', legal);
    else this._callback({ dapai: this._chooseDiscard(legal) });
  }

  action_gang(gang) {
    if (gang.l === this._menfeng || /^[mpsz]\d{4}$/.test(gang.m)) return this._callback({});
    const p = gang.m[0] + gang.m.slice(-1) + direction(gang.l, this._menfeng);
    if (this.allow_hule(this.shoupai, p, true)) {
      if (this.playerId === 0) {
        this.owner.call = { from: gang.l, tile: p.slice(0, 2), isChankan: true };
        this.owner._pause('call', { ...emptyLegal(), canRon: true });
      } else this._callback({ hule: '-' });
    } else this._callback({});
  }

  action_hule(hule) {
    if (this.playerId === 0) {
      this.owner.result = {
        type: 'win', winner: hule.l, loser: hule.baojia, tsumo: hule.baojia == null,
        fu: hule.fu || null, han: hule.fanshu || null, yakuman: hule.damanguan || 0,
        points: hule.defen, yaku: clone(hule.hupai), transfers: hule.fenpei.slice(),
        winningHand: hule.shoupai, uraIndicators: hule.fubaopai || [],
        dealerContinues: hule.l === 0,
      };
      this.owner._pause('result');
    } else this._callback({});
  }

  action_pingju(pingju) {
    if (this.playerId === 0) {
      this.owner.result = {
        type: 'draw', title: '流局', transfers: pingju.fenpei.slice(),
        tenpai: pingju.shoupai.map(Boolean), declaredHands: pingju.shoupai.slice(), dealerContinues: !!pingju.shoupai[0],
      };
      this.owner._pause('result');
    } else this._callback({});
  }

  action_jieju(paipu) {
    if (this.playerId === 0) {
      this.owner.final = {
        scores: paipu.defen.slice(), ranks: paipu.rank.slice(),
        points: paipu.point.map(Number), uma: paipu.uma.slice(),
        unclaimedRiichiSticks: paipu.unclaimedRiichiSticks || 0,
      };
      this.owner.phase = 'finished';
      this.owner.legal = emptyLegal();
    }
    this._callback({});
  }
}

// Snapshot serialization is deliberately explicit. Local save files include the
// hidden wall so a reload does not change future draws; advisers NEVER receive it.
function saveModel(model) {
  const data = clone(model);
  data.shoupai = model.shoupai.map(hand => hand.toString());
  return data;
}

function restoreModel(data, publicBoard = false) {
  let model = publicBoard ? new Majiang.Board() : {};
  Object.assign(model, clone(data));
  model.shoupai = data.shoupai.map(text => Majiang.Shoupai.fromString(text));
  model.he = data.he.map(item => Object.assign(new Majiang.He(), clone(item)));
  if (data.shan) {
    if (publicBoard) {
      // The public Shan class is intentionally not exported by the library.
      const sample = new Majiang.Board();
      sample.kaiju({ title: '', player: ['', '', '', ''], qijia: 0 });
      sample.qipai({ zhuangfeng: 0, jushu: 0, changbang: 0, lizhibang: 0,
        defen: [30000, 30000, 30000, 30000], baopai: 'z1', shoupai: ['', '', '', ''] });
      model.shan = Object.assign(sample.shan, clone(data.shan));
    } else {
      model.shan = Object.assign(Object.create(Majiang.Shan.prototype), clone(data.shan));
      model.shan._rule = clone(RULE);
    }
  }
  return model;
}

function validateSave(data) {
  const fail = () => { throw new Error('保存ファイルの内容が不正です。元の対局保存ファイルを選んでください。'); };
  let visited = 0;
  const inspect = (value, depth = 0) => {
    if (depth > 35 || ++visited > 300000) fail();
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'number') { if (!Number.isFinite(value)) fail(); return; }
    if (typeof value === 'string') { if (value.length > 100000) fail(); return; }
    if (typeof value !== 'object') fail();
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) fail();
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail();
      inspect(item, depth + 1);
    }
  };
  try { inspect(data); } catch (_) { fail(); }
  if (data?.format !== 'mahjong-coach-save' || data.version !== 1 || !data.engine || !Array.isArray(data.players) || data.players.length !== 4) fail();
  const phases = { deal: ['qipai'], turn: ['zimo', 'gangzimo', 'fulou'], review: ['dapai'],
    call: ['dapai', 'gang'], tenpai: ['dapai'], result: ['hule', 'pingju'], finished: ['jieju'] };
  if (!phases[data.session?.phase]?.includes(data.engine._status)) fail();
  if (data.session.phase !== 'finished' && data.session._pending !== true) fail();
  const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  const tile = text => typeof text === 'string' && /^(?:[mps][1-9]|z[1-7])$/.test(text);
  const vector = (array, length, check) => Array.isArray(array) && array.length === length && array.every(check);
  const validHand = text => {
    if (typeof text !== 'string' || text.length > 120 || !/^[mpsz1-9_,*+=-]*$/.test(text)) return false;
    try { return Majiang.Shoupai.fromString(text).toString() === text; } catch (_) { return false; }
  };
  const validateModel = (model, publicBoard) => {
    if (!model || !vector(model.shoupai, 4, validHand) || !vector(model.he, 4, he => he && Array.isArray(he._pai)
      && he._pai.length <= 70 && he._pai.every(p => typeof p === 'string' && /^(?:[mps][1-9]|z[1-7])_?\*?[+=-]?$/.test(p))
      && he._find && typeof he._find === 'object')) fail();
    if (!vector(model.defen, 4, p => integer(p, -10000000, 10000000) && p % 100 === 0)
      || !vector(model.player_id, 4, p => integer(p, 0, 3)) || new Set(model.player_id).size !== 4
      || !vector(model.player, 4, text => typeof text === 'string' && text.length <= 100)
      || !integer(model.qijia, 0, 3) || !integer(model.jushu, 0, 3) || !integer(model.zhuangfeng, 0, 2)
      || !integer(model.changbang, 0, 10000) || !integer(model.lizhibang, 0, 10000)
      || !integer(model.lunban, -1, 3) || !model.shan) fail();
    if (publicBoard) {
      if (!integer(model.shan.paishu, 0, 70) || !Array.isArray(model.shan.baopai)
        || model.shan.baopai.length < 1 || model.shan.baopai.length > 5 || !model.shan.baopai.every(tile)) fail();
    } else {
      const wall = model.shan._pai;
      if (!Array.isArray(wall) || wall.length < 14 || wall.length > 84 || !wall.every(tile)
        || !Array.isArray(model.shan._baopai) || !model.shan._baopai.every(tile)) fail();
      const counts = {};
      const add = p => { counts[p] = (counts[p] || 0) + 1; };
      wall.forEach(add);
      for (const text of model.shoupai) {
        const hand = Majiang.Shoupai.fromString(text);
        if (hand._bingpai._) fail();
        tilesOf(hand).forEach(add);
        for (const meld of hand._fulou) for (const n of meld.match(/\d/g)) add(meld[0] + n);
      }
      for (const he of model.he) for (const p of he._pai) if (!/[+=-]$/.test(p)) add(p.slice(0, 2));
      if (Object.keys(counts).length !== 34 || Object.values(counts).some(n => n !== 4)) fail();
      if (model.defen.reduce((a, b) => a + b, 0) + model.lizhibang * 1000 !== 120000) fail();
    }
  };
  validateModel(data.engine._model, false);
  for (let id = 0; id < 4; id++) {
    const player = data.players[id];
    if (player.id !== id || !integer(player.menfeng, 0, 3) || !integer(player.n_gang, 0, 4)
      || typeof player.neng_rong !== 'boolean' || typeof player.diyizimo !== 'boolean') fail();
    validateModel(player.model, true);
    if (player.model.player_id[player.menfeng] !== id) fail();
    if (player.safeTiles && !vector(player.safeTiles, 4, list => Array.isArray(list) && list.length <= 34 && list.every(tile))) fail();
  }
  if (!Array.isArray(data.engine._reply) || data.engine._reply.length > 4) fail();
  if (data.session.phase !== 'finished' && data.engine._reply[0]) fail();
  const legal = data.session.legal;
  if (!legal || !Array.isArray(legal.discards) || legal.discards.length > 14
    || !legal.discards.every(p => typeof p === 'string' && /^(?:[mps][1-9]|z[1-7])_?$/.test(p))
    || !Array.isArray(legal.riichiDiscards) || !legal.riichiDiscards.every(p => legal.discards.includes(p))
    || !Array.isArray(legal.kans) || legal.kans.length > 4 || !legal.kans.every(m => Majiang.Shoupai.valid_mianzi(m))
    || !Array.isArray(legal.calls) || legal.calls.length > 6 || !legal.calls.every(c => c && ['chi', 'pon', 'kan'].includes(c.type) && Majiang.Shoupai.valid_mianzi(c.meld))) fail();
  if (!data.engine._paipu || !Array.isArray(data.engine._paipu.log) || data.engine._paipu.log.length > 10000) fail();
  if (data.session.phase === 'review' && (!validHand(data.session.review?.before?.handString)
    || !Array.isArray(data.session.review.before.legalDiscards) || typeof data.session.review.chosenTile !== 'string')) fail();
  if (data.session.phase === 'call' && (!data.session.call || !integer(data.session.call.from, 0, 3) || !tile(data.session.call.tile))) fail();
  if (data.session.phase === 'result' && (!data.session.result || !vector(data.session.result.transfers, 4, n => integer(n, -10000000, 10000000)))) fail();
}

class MahjongGame {
  constructor({ onChange = () => {}, advisor = Coach, delay = 70 } = {}) {
    this.onChange = onChange;
    this.advisor = advisor;
    this.delay = delay;
    this.phase = 'idle';
    this.legal = emptyLegal();
    this.review = null;
    this.result = null;
    this.call = null;
    this.final = null;
    this.lastEvent = null;
    this.eventNumber = 0;
    this._timers = new Set();
    this._destroyed = false;
    this._players = [0, 1, 2, 3].map(id => new StudyPlayer(this, id));
    this._engine = new ControlledGame(this._players, this);
  }

  start({ dealer = 0 } = {}) {
    if (this.phase !== 'idle') throw new Error('対局はすでに開始しています。');
    if (![0, 1, 2, 3].includes(dealer)) throw new Error('親の指定が不正です。');
    this.phase = 'thinking';
    this._engine.kaiju(dealer);
    return this;
  }

  _schedule(callback, delay) {
    if (this._destroyed) return;
    const timer = setTimeout(() => {
      this._timers.delete(timer);
      if (this._destroyed) return;
      try { callback(); }
      catch (error) { this.phase = 'error'; this.error = String(error.message || error); this._emit(); }
    }, delay);
    this._timers.add(timer);
  }

  _pause(phase, legal = emptyLegal()) {
    this.phase = phase;
    this.legal = legal;
    this._pending = true;
  }

  _pauseTenpai() {
    this._pause('tenpai', { ...emptyLegal(), canDeclareTenpai: true });
  }

  _afterEvent(type) {
    this.eventNumber++;
    const player = this._players[0];
    if (type === 'qipai') this.lastEvent = { type: 'deal' };
    else if (type === 'dapai') {
      this.lastEvent = { type: 'discard', seat: player.model.lunban,
        tile: player.model.he[player.model.lunban]._pai.slice(-1)[0] };
    } else if (type === 'fulou' || type === 'gang') {
      this.lastEvent = { type: type === 'fulou' ? 'call' : 'kan', seat: player.model.lunban };
    } else if (type === 'zimo' || type === 'gangzimo') {
      this.lastEvent = { type: 'draw', seat: player.model.lunban, rinshan: type === 'gangzimo' };
    }
    this._emit();
  }

  _emit() {
    if (this._emitQueued || this._destroyed) return;
    this._emitQueued = true;
    queueMicrotask(() => {
      this._emitQueued = false;
      if (!this._destroyed) this.onChange(this.getState());
    });
  }

  _reply(reply = {}) {
    this._pending = false;
    this.phase = 'thinking';
    this.legal = emptyLegal();
    this._engine.reply(0, reply);
    this._emit();
  }

  action(command) {
    if (this._destroyed) throw new Error('この対局は終了しています。');
    const player = this._players[0];
    const { type } = command || {};
    if (!this._pending) throw new Error('現在は操作を受け付けていません。');
    if (type === 'continue' && ['deal', 'review', 'result'].includes(this.phase)) {
      if (this.phase === 'review') {
        if (player._needsDeclaration()) { this._pauseTenpai(); this._emit(); }
        else this._reply(player._exhaustReply());
      } else this._reply({});
      return;
    }
    if (this.phase === 'turn') {
      if (type === 'win' && this.legal.canTsumo) return this._reply({ hule: '-' });
      if (type === 'kan' && this.legal.kans.includes(command.meld)) return this._reply({ gang: command.meld });
      if (type === 'discard' || type === 'riichi') {
        let tile = command.tile;
        const candidates = type === 'riichi' ? this.legal.riichiDiscards : this.legal.discards;
        if (!candidates.includes(tile)) {
          tile = candidates.find(p => p.slice(0, 2) === String(command.tile).slice(0, 2));
        }
        if (!tile) throw new Error('その牌は今は切れません。');
        this._nextReview = {
          before: { handString: player.shoupai.toString(), context: contextFor(player), legalDiscards: this.legal.discards.slice() },
          chosenTile: tile, riichi: type === 'riichi',
          round: this._roundName(), turn: player.he._pai.length + 1,
        };
        return this._reply({ dapai: tile + (type === 'riichi' ? '*' : '') });
      }
    }
    if (this.phase === 'call') {
      if (type === 'win' && this.legal.canRon) return this._reply({ hule: '-' });
      if (type === 'call' && this.legal.calls.some(item => item.meld === command.meld)) return this._reply({ fulou: command.meld });
      if (type === 'pass') {
        if (player._needsDeclaration()) { this._pauseTenpai(); this._emit(); }
        else this._reply(player._exhaustReply());
        return;
      }
    }
    if (this.phase === 'tenpai') {
      if (type === 'tenpai') return this._reply({ daopai: player.shoupai.toString() });
      if (type === 'noten') return this._reply({});
    }
    throw new Error('この場面では選べない操作です。');
  }

  _roundName() {
    const model = this._players[0].model;
    return `${'東南西北'[model.zhuangfeng] || '南'}${(model.jushu || 0) + 1}局 ${model.changbang || 0}本場`;
  }

  getState() {
    const player = this._players[0], model = player.model;
    if (!model.shan) return { phase: this.phase, legal: clone(this.legal), players: [], error: this.error || null };
    const humanSeat = player._menfeng;
    const reveal = this.phase === 'result' || this.phase === 'finished';
    const players = model.player_id.map((id, seat) => {
      const hand = model.shoupai[seat];
      const shown = reveal ? this._engine.model.shoupai[seat] : id === 0 ? hand : null;
      return {
        id, seat, name: model.player[id], human: id === 0,
        score: model.defen[id] + (this.phase === 'result' ? this.result.transfers[seat] : 0),
        hand: shown ? tilesOf(shown) : null,
        handString: shown ? shown.toString() : null,
        handCount: hand._bingpai._ + tilesOf(hand).length,
        melds: hand._fulou.slice(), river: model.he[seat]._pai.slice(), riichi: !!hand.lizhi,
      };
    });
    return {
      phase: this.phase, eventNumber: this.eventNumber, players, humanSeat,
      roundWind: model.zhuangfeng, handNumber: model.jushu + 1, round: this._roundName(),
      honba: model.changbang, riichiSticks: this.phase === 'result' && this.result.type === 'win' ? 0 : model.lizhibang,
      remaining: model.shan.paishu, doraIndicators: model.shan.baopai.slice(),
      handString: player.shoupai.toString(), drawnTile: player.shoupai._zimo?.length === 2 ? player.shoupai._zimo : null,
      currentSeat: model.lunban, legal: clone(this.legal), context: contextFor(player),
      review: clone(this.review), call: clone(this.call), result: clone(this.result), final: clone(this.final),
      // Player updates its future pass-furiten flag during message delivery.
      // While the current ron offer is still pending the hand is not yet furiten.
      lastEvent: clone(this.lastEvent), furiten: !(this.phase === 'call' && this.legal.canRon) && !player._neng_rong,
      waits: formalWaits(player.shoupai), error: this.error || null,
    };
  }

  exportSave() {
    // Only stable user decision boundaries are restorable. UI should keep its last
    // saved boundary while AI animations are running.
    if (!this._pending && this.phase !== 'finished') return null;
    const excluded = new Set(['_players', '_callback', '_view', '_handler', '_stop', '_timeout_id', 'owner', '_dispatching', '_queued', '_model']);
    const engine = {};
    for (const [key, value] of Object.entries(this._engine)) {
      if (!excluded.has(key) && typeof value !== 'function') engine[key] = clone(value);
    }
    engine._model = saveModel(this._engine.model);
    return {
      format: 'mahjong-coach-save', version: 1, savedAt: new Date().toISOString(),
      engine,
      players: this._players.map(player => ({ model: saveModel(player.model),
        id: player._id, menfeng: player._menfeng, diyizimo: player._diyizimo,
        n_gang: player._n_gang, neng_rong: player._neng_rong, safeTiles: clone(player._safeTiles) })),
      session: clone({ phase: this.phase, legal: this.legal, review: this.review, result: this.result,
        call: this.call, final: this.final, lastEvent: this.lastEvent, eventNumber: this.eventNumber,
        _pending: this._pending, _nextReview: this._nextReview }),
    };
  }

  static fromSave(data, options = {}) {
    validateSave(data);
    const game = new MahjongGame(options);
    const allowedPhases = ['deal', 'turn', 'review', 'call', 'tenpai', 'result', 'finished'];
    if (!allowedPhases.includes(data.session?.phase)) throw new Error('保存された場面が不正です。');
    for (const [key, value] of Object.entries(data.engine)) {
      if (key.startsWith('_') && !['_players', '_callback', '_view', '_handler', '_stop', '_timeout_id', '_model', '_queued', '_dispatching'].includes(key)) game._engine[key] = clone(value);
    }
    game._engine._rule = clone(RULE);
    game._engine._model = restoreModel(data.engine._model);
    data.players.forEach((saved, index) => {
      const player = game._players[index];
      player._model = restoreModel(saved.model, true);
      player._id = saved.id; player._menfeng = saved.menfeng;
      player._diyizimo = saved.diyizimo; player._n_gang = saved.n_gang; player._neng_rong = saved.neng_rong;
      player._safeTiles = clone(saved.safeTiles || [[], [], [], []]);
      player._rule = clone(RULE);
    });
    for (const key of ['phase', 'legal', 'review', 'result', 'call', 'final', 'lastEvent', 'eventNumber', '_pending', '_nextReview']) {
      game[key] = clone(data.session[key]);
    }
    game._emit();
    return game;
  }

  exportPaipu() {
    // Full concealed hands are intentionally exported only after the hanchan.
    if (this.phase !== 'finished') throw new Error('全手牌入りの牌譜は半荘終了後に保存できます。');
    return { ...clone(this._engine._paipu), rule: clone(RULE) };
  }

  destroy() {
    this._destroyed = true;
    for (const timer of this._timers) clearTimeout(timer);
    this._timers.clear();
  }
}

module.exports = { MahjongGame, SaikouisenGame, contextFor, tilesOf };
