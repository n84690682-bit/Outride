// Schiedsrichter: rechnet die Punkte eines Spielers auf dem Server nach.
// Der Browser schickt keine Punkte, sondern was körperlich passiert ist (Flugzeit, Drehung, Grabs ...). Das wird mit der
// laufend übertragenen Bewegung und dem echten Gelände verglichen. Punkte und Kombos kommen aus dem Original-Trick-System
// des Spiels (describeAir, describeGrind, describeButter, Scoring), das gamecore.js aus index.html lädt.
import {STYLES} from './protocol.js';
const TAU = Math.PI * 2;
const wrap = a => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };
const num = (v, lo, hi, d = 0) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const TUCK = 1.32; // maximale Beschleunigung der Drehung durch Tuck/Grab

export class Referee {
  constructor(core, onScore, now = () => Date.now()) {
    this.core = core; this.onScore = onScore; this.now = now;
    const S = core.physics?.SPORT; this.spinMax = Math.max(S?.ski.spinMax || 13.5, S?.board.spinMax || 12.5) * TUCK; this.flipMax = Math.max(S?.ski.flipMax || 8, S?.board.flipMax || 7.6) * TUCK;
    this.strikes = 0; this.last = null; this.seg = null; this.prev = null; this.clock = null; this.lastButter = 0;
    this.resetRun();
  }
  resetRun() {
    this.sc = new this.core.tricks.Scoring(null); this.timer = 0; this.total = 0; this.bestCombo = 0; this.bestTrick = null; this.attempts = []; this.lastAir = null; this.runStrikes = 0;
    this.sc.on((type, d) => { if (type === 'bank') { this.total += d.points; this.bestCombo = Math.max(this.bestCombo, d.points); this.onScore?.(); } });
  }
  strike(why) { this.strikes++; this.runStrikes++; this.lastStrike = why; return null; }

  // ---------------------------------------------------------------- laufende Bewegung (ca. 20x pro Sekunde)
  snapshot(s) {
    if (![s.x, s.y, s.z].every(Number.isFinite) || Math.abs(s.x) > 5000 || Math.abs(s.z) > 5000) return false;
    const p = this.last, W = this.core.world;
    if (p) {
      let dt = (s.t - p.t) / 1000; if (dt < 0 || dt > 5) { this.last = s; this.seg = null; this.clock = null; return true; }
      // Uhr des Spielers muss gleich schnell laufen wie die des Servers (sonst Zeitlupen-Trick)
      const drift = this.now() - s.t; if (this.clock === null || drift < this.clock) this.clock = drift; else this.clock += dt * 2;
      if (drift < this.clock - 1500) this.strike('Uhr');
      const d = Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z), v = Math.max(Math.hypot(s.vx, s.vy, s.vz), Math.hypot(p.vx, p.vy, p.vz));
      if (s.tp === p.tp && s.mode !== 'lift' && p.mode !== 'lift' && !s.away && !p.away && (d > v * dt * 1.6 + 6 || v > 62)) this.strike('Position');
      if (s.tp !== p.tp) { this.seg = null; this.prev = null; }
      // Kombo-Uhr wie im Spiel, mit etwas Reserve für die Übertragung
      if (this.sc.combo.length) { if (s.mode === 'air' && !s.micro || s.mode === 'grind') this.timer = Math.max(this.timer, 1.2); this.timer -= dt; if (this.timer < -1) this.sc.bank(); }
      if (s.mode === 'crash' && p.mode !== 'crash') this.sc.fail();
    }
    const kind = s.mode === 'air' ? 'air' : s.mode === 'grind' ? 'grind' : null;
    if (this.seg && this.seg.kind !== kind) { this.seg.t1 = s.t; this.prev = this.seg; this.seg = null; }
    if (kind) {
      if (!this.seg) this.seg = {kind, t0: p && s.tp === p.tp ? p.t : s.t, t1: 0, n: 0, spin: 0, spinAbs: 0, flip: 0, flipAbs: 0, h: 0, dist: 0, gap: 0, grabs: new Set(), jib: null, press: false, path: s.style ? [s.style] : [], fromRail: p?.mode === 'grind'};
      const g = this.seg; g.n++;
      if (p && s.tp === p.tp) {
        g.gap = Math.max(g.gap, (s.t - p.t) / 1000);
        if (kind === 'air') { const dy = wrap(s.yaw - p.yaw); g.spin += dy; g.spinAbs += Math.abs(dy); if (p.mode === 'air') { const df = wrap(s.flip - p.flip); g.flip += df; g.flipAbs += Math.abs(df); } else { g.flip += wrap(s.flip); g.flipAbs += Math.abs(wrap(s.flip)); } }
        else g.dist += Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z);
      }
      if (s.grab) g.grabs.add(s.grab);
      if (s.press) g.press = true;
      if (kind === 'grind' && s.style && g.path[g.path.length - 1] !== s.style) g.path.push(s.style); // jede Drehung auf dem Rail muss in der Bewegung sichtbar sein
      if (kind === 'air' && W) { const h = W.height(s.x, s.z); if (Number.isFinite(h)) { g.h = Math.max(g.h, s.y - h); if (s.y < h - 4) this.strike('Gelände'); } }
      if (kind === 'grind' && !g.jib && this.core.park) g.jib = this.core.park.findJib(s.x, s.y, s.z)?.jib || null;
    }
    this.last = s; return true;
  }
  _segment(kind, t) { // passender Abschnitt: noch offen oder gerade beendet
    if (this.seg?.kind === kind) return {...this.seg, t1: t};
    if (this.prev?.kind === kind && t - this.prev.t1 < 700) return this.prev;
    return null;
  }

  // ---------------------------------------------------------------- Tricks
  trick(m) {
    const T = this.core.tricks, t = num(m.st, 0, 4294967295); let r = null;
    if (m.k === 'air') r = this._air(m, t, T); else if (m.k === 'grind') r = this._grind(m, t, T); else if (m.k === 'butter') r = this._butter(m, t, T);
    if (!r || !(r.points > 0)) return null;
    this.sc.addTrick(r); this.timer = 3.5;
    if (!this.bestTrick || r.points > this.bestTrick.points) this.bestTrick = r;
    if (r.kind === 'air') this.lastAir = r;
    this.onScore?.();
    return r;
  }
  _air(m, t, T) {
    const g = this._segment('air', t); if (!g) return this.strike('kein Flug');
    const dur = (g.t1 - g.t0) / 1000, slack = 0.3 + g.gap, air = num(m.airTime, 0, 20);
    if (air > dur + slack) return this.strike('Flugzeit');
    const spin = num(m.spin, -60, 60), flip = num(m.flip, -40, 40);
    if (Math.abs(spin) > this.spinMax * air + 0.5 || Math.abs(flip) > this.flipMax * air + 0.5) return this.strike('Drehrate');
    // ein Bild Unterschied am Absprung und bei der Landung ist normal, mehr nicht
    const tol = 1.5 + Math.min(0.9, g.gap * 9);
    if (Math.abs(spin) > g.spinAbs + tol || Math.abs(flip) > g.flipAbs + tol) return this.strike('Drehung');
    if (Math.abs(spin) > 2.5 && Math.sign(spin) !== Math.sign(g.spin) && Math.abs(g.spin) > 1) return this.strike('Drehrichtung');
    const grabs = []; let last = -1;
    for (const q of Array.isArray(m.grabs) ? m.grabs.slice(0, 12) : []) {
      if (!q || !T.GRABS[q.type]) continue;
      const a = num(q.start, 0, air), b = num(q.end ?? air, a, air); if (a < last - 0.01) continue; last = b;
      if (b - a > 0.25 && !g.grabs.has(q.type)) return this.strike('Grab');
      grabs.push({type: q.type, start: a, end: b});
    }
    const height = num(m.height, 0, this.core.world ? g.h + 1 + g.gap * 6 : 40);
    // Landequalität gegen Winkel und Aufprall prüfen (Grenzwerte aus _land im Spiel, grosszügigste Landehilfe)
    const flipErr = num(m.flipErr, 0, 180), align = num(m.align, 0, 180), vn = num(m.impact, 0, 60), k = 1 + 0.12 * 1.8;
    const pen = flipErr / (62 * k) + align / (66 * k) + Math.max(0, vn - 9) / 11;
    let q = ['PERFECT', 'GOOD', 'SKETCHY'].includes(m.quality) ? m.quality : 'SKETCHY';
    if (pen >= 1.35) return this.strike('Landung'); if (pen >= 0.72) q = 'SKETCHY'; else if (pen >= 0.32 && q === 'PERFECT') q = 'GOOD';
    return T.describeAir({spin, flip, grabs, airTime: air, height, quality: q, takeoffSwitch: !!m.sw, fromRail: !!m.fromRail && g.fromRail, side: !!m.side, pz: !!m.pz, shifty: num(m.shifty, 0, 1.4), ...this._words(m), plant: g.flipAbs > 1.8 ? num(m.plant, 0, Math.min(2.2, air)) : 0});
  }
  // nur für den Namen des Tricks, ohne Wirkung auf die Punkte
  _words(m) {
    const H = Array.isArray(m.hops) ? m.hops.slice(0, 12).map(h => ({n: Math.round(num(h?.n, 0, 2)), d: num(h?.d, -1, 1) < 0 ? -1 : 1, f: !!h?.f})) : null;
    return {sport: m.sport === 'board' ? 'board' : 'ski', stance: m.stance === 'goofy' ? 'goofy' : 'regular', pipe: !!m.pipe, alley: !!m.alley, ax: m.ax ? 1 : 0, landedSwitch: !!m.landedSwitch, flat: !!m.flat, nollie: !!m.nollie, rel: num(m.rel, -1, 1), hops: H};
  }
  _grind(m, t, T) {
    const g = this._segment('grind', t); if (!g) return this.strike('kein Grind');
    const dur = (g.t1 - g.t0) / 1000, time = num(m.time, 0, 30), length = num(m.length, 0, 60);
    if (time > dur + 0.3 + g.gap || length > g.dist + 3 + g.gap * 25) return this.strike('Grind-Länge');
    const jib = g.jib || (this.core.park ? null : {kind: 'box', style: 'flat', name: 'Rail'});
    if (!jib) return g.n <= 1 ? null : this.strike('Rail'); // sehr kurzer Kontakt: nicht werten, aber auch nicht bestrafen
    let path = Array.isArray(m.path) ? m.path.slice(0, 12) : g.path; if (!path.length || path.some(q => !STYLES.includes(q))) return this.strike('Rail-Stil');
    path = path.filter((q, i) => !i || q !== path[i - 1]); // ein Hüpfer oder ein 360 endet in derselben Haltung
    if (path.length > g.path.length + (g.gap > 0.12 || time < 0.3 ? 1 : 0) + 1) return this.strike('Rail-Drehung'); if (path.some(q => !g.path.includes(q)) && path.length > g.path.length) path = g.path;
    const press = g.press ? Math.sign(num(m.press, -1, 1)) : 0, seq = this._railSeq(m.seq, g, T, time);
    return T.describeGrind({jib: {kind: jib.kind, style: jib.style, name: jib.name, line: jib.line}, style: path[0], path, seq, press, time, length, clean: true, fromAir: !!m.fromAir, spinIn: num(m.spinIn, -12, 12), q: num(m.q, 0, 1)});
  }
  // Ablauf auf der Rail: nur was in der Bewegung zu sehen war (Haltungen, Grabs, Press) und zeitlich möglich ist
  _railSeq(list, g, T, time) {
    if (!Array.isArray(list) || !list.length || list.length > 40) return null;
    const out = []; let t0 = 0, hops = 0, turns = 0, last = null;
    for (const q of list) {
      const t = num(q?.t, 0, 30); if (t < t0 - 0.02 || t > time + 0.25) return null; t0 = t;
      if (q.k === 'style') { if (!STYLES.includes(q.s) || !g.path.includes(q.s) && g.gap < 0.12) return null; if (last !== null && last !== q.s) turns++; last = q.s; out.push({k: 'style', s: q.s, t}); }
      else if (q.k === 'hop') { hops++; out.push({k: 'hop', n: Math.round(num(q.n, 0, 2)), d: num(q.d, -1, 1) < 0 ? -1 : 1, ...(typeof q.f === 'boolean' ? {f: q.f} : {}), t}); }
      else if (q.k === 'grab') { if (!T.GRABS[q.g]) return null; if (g.grabs.has(q.g)) out.push({k: 'grab', g: q.g, t}); }
      else if (q.k === 'press') { if (g.press) out.push({k: 'press', d: num(q.d, -1, 1) < 0 ? -1 : 1, t}); }
      else return null;
    }
    if (!out.length || out[0].k !== 'style' || hops > time / 0.3 + 1 || turns > g.path.length + 1 + (g.gap > 0.12 ? 1 : 0)) return null; return out;
  }
  _butter(m, t, T) {
    const s = num(m.spin, -40, 40); if (this.last?.mode === 'crash') return null;
    if (this.lastButter && Math.abs(s) > 6 * Math.max(0, (t - this.lastButter) / 1000) + 1) return this.strike('Butter');
    this.lastButter = t; return T.describeButter({spin: s, nose: !!m.nose});
  }
  bank() { if (this.sc.combo.length && this.timer <= 0.7) this.sc.bank(); }
  lost() { this.sc.fail(); }
  finish() { this.sc.bank(); }
  // Big-Air-Versuch abgeschlossen: es zählt der letzte geprüfte Sprung
  attempt(ok, max) {
    if (this.attempts.length >= max) return;
    const a = ok ? this.lastAir : null; this.lastAir = null;
    this.attempts.push(a ? {name: a.name, points: a.points} : {name: 'Sturz / kein Trick', points: 0}); this.onScore?.();
  }
  bigair() { const by = new Map(); for (const a of this.attempts) by.set(a.name, Math.max(by.get(a.name) || 0, a.points)); return [...by.values()].sort((a, b) => b - a).slice(0, 2).reduce((a, b) => a + b, 0); }
}
