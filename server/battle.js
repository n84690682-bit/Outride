// Trick Battle und Turniere: gemeinsamer Start, mehrere Runs, Rangliste, Sieger.
// Regeln, Startpunkte und Zeitlimits bauen auf den vorhandenen Wettbewerben des Spiels auf (base = id in COMPS).
export const MODES = {
  battle: {name: 'OUTRIDE TRICK BATTLE', base: 'highscore', start: 'park', time: 90, rounds: 2, maxRounds: 5, count: 1, board: 'run'},
  freestyle: {name: 'Freestyle Turnier', base: 'highscore', start: 'park', time: 75, rounds: 3, maxRounds: 5, count: 2, board: 'run'},
  bigair: {name: 'Big Air', base: 'bigair', start: 'XL', time: 180, attempts: 4, rounds: 1, maxRounds: 3, count: 1, board: 'bigair'},
  slope: {name: 'Slopestyle', base: 'slopestyle', start: 'park', time: 160, rounds: 2, maxRounds: 4, count: 1, board: 'slope'},
};
export const TIMING = {prep: 10000, between: 9000, grace: 12000};

export class Battle {
  constructor(lobby, modeId, rounds, now = () => Date.now()) {
    this.lobby = lobby; this.id = modeId; this.mode = MODES[modeId]; this.now = now;
    this.rounds = Math.min(this.mode.maxRounds, Math.max(1, Math.round(rounds) || this.mode.rounds)); this.count = Math.min(this.mode.count, this.rounds);
    this.round = 0; this.phase = 'prep'; this.players = new Map(); this.timers = []; this.dead = false;
    for (const p of lobby.players.values()) this.players.set(p.id, {id: p.id, uid: p.uid, name: p.name, runs: [], live: 0, done: false, out: false});
    this._arm(TIMING.prep);
  }
  _later(ms, fn) { const t = setTimeout(() => { if (!this.dead) fn(); }, ms); this.timers.push(t); }
  _arm(ms) {
    this.round++; this.startAt = this.now() + ms; this.endAt = this.startAt + this.mode.time * 1000;
    for (const q of this.players.values()) { q.done = q.out; q.live = 0; }
    this._later(ms, () => this._go());
  }
  _go() {
    this.phase = 'run';
    for (const q of this.players.values()) this.lobby.players.get(q.id)?.ref.resetRun();
    this.lobby.sync();
    const r = this.round; this._later(this.mode.time * 1000 + TIMING.grace, () => { if (this.phase === 'run' && this.round === r) this._endRound(); });
    this._check();
  }
  active(id) { const q = this.players.get(id); return this.phase === 'run' && q && !q.done && !q.out ? q : null; }
  score(id) { const ref = this.lobby.players.get(id)?.ref; return !ref ? 0 : this.mode.base === 'bigair' ? ref.bigair() : ref.total; }
  live(id) { const q = this.active(id); if (!q) return; const s = this.score(id); if (s !== q.live) { q.live = s; this.lobby.cast({t: 'score', id, live: s}); } }
  attempt(id, ok) { if (this.mode.attempts && this.active(id)) this.lobby.players.get(id)?.ref.attempt(ok, this.mode.attempts); }
  runDone(id, finishCombo = true) {
    const q = this.active(id), p = this.lobby.players.get(id); if (!q) return;
    if (p) { if (finishCombo) p.ref.finish(); q.live = this.score(id); q.flag = q.flag || p.ref.runStrikes >= 3; }
    q.done = true; q.runs.push(q.live); this.lobby.sync(); this._check();
  }
  skip(id) { const q = this.players.get(id); if (!q || q.out) return; q.out = true; q.done = true; this.lobby.sync(); this._check(); }
  leave(id) { this.skip(id); }
  _check() {
    const all = [...this.players.values()];
    if (all.every(q => q.out)) return this.stop();
    if (this.phase === 'run' && all.every(q => q.done)) this._endRound();
  }
  total(q) { return [...q.runs].sort((a, b) => b - a).slice(0, this.count).reduce((a, b) => a + b, 0); }
  ranking() {
    const l = [...this.players.values()].map(q => ({id: q.id, uid: q.uid, name: q.name, runs: q.runs, live: q.live, done: q.done, out: q.out, flag: !!q.flag, total: this.total(q)}));
    l.sort((a, b) => (a.flag - b.flag) || b.total - a.total || Math.max(0, ...b.runs) - Math.max(0, ...a.runs));
    let place = 0; l.forEach((q, i) => { if (!i || q.total !== l[i - 1].total || q.flag !== l[i - 1].flag) place = i + 1; q.place = place; });
    return l;
  }
  _endRound() {
    for (const q of this.players.values()) while (q.runs.length < this.round) { // Zeit abgelaufen, Lauf nicht gemeldet: Stand des Servers zählt
      if (!q.out) { this.lobby.players.get(q.id)?.ref.finish(); q.live = this.score(q.id); }
      q.runs.push(q.out ? 0 : q.live); q.done = true;
    }
    if (this.round >= this.rounds) return this._final();
    this.phase = 'between'; this._arm(TIMING.between); this.lobby.sync();
  }
  _final() {
    this.phase = 'final'; const rank = this.ranking(), people = new Set(rank.filter(q => !q.out || q.total > 0).map(q => q.uid));
    const st = this.lobby.hub.store;
    if (people.size >= 2) for (const q of rank) { // allein gefahrene Battles zählen nicht für die Rangliste
      const u = st.get(q.uid); if (!u || q.flag || (q.out && !q.total)) continue;
      u.stats.battles++; if (q.place === 1 && q.total > 0) u.stats.wins++;
      st.best(u, this.mode.board, Math.max(0, ...q.runs), this.mode.name);
    }
    st.save(); this.lobby.sync(); this._later(120000, () => this.stop());
  }
  stop() { if (this.dead) return; this.dead = true; this.timers.forEach(clearTimeout); if (this.lobby.battle === this) { this.lobby.battle = null; this.lobby.sync(); } }
  state() {
    return {id: this.id, name: this.mode.name, base: this.mode.base, start: this.mode.start, time: this.mode.time, attempts: this.mode.attempts || 0, count: this.count,
      round: this.round, rounds: this.rounds, phase: this.phase, startAt: this.startAt, endAt: this.endAt, rank: this.ranking().map(({uid, ...q}) => q)};
  }
}
