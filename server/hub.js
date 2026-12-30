// Lobbys, Spieler, Freunde: alles, was über die Verbindung kommt, läuft hier durch und wird geprüft.
import crypto from 'node:crypto';
import {cleanName} from './store.js';
import {SNAP, decode} from './protocol.js';
import {Referee} from './referee.js';
import {Battle, MODES} from './battle.js';

const HARD_MAX = 16;                 // technisch vorbereitet; im Menü sind 2 bis 8 wählbar
export const DEFAULT_MAX = 8;
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // ohne I, L, O, 0, 1: gut vorzulesen
const str = (s, n) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n) : '';
const pick = (v, list, d) => list.includes(v) ? v : d;
const word = v => typeof v === 'string' && /^[a-z0-9_]{1,40}$/i.test(v) ? v : 'none';
const SLOTS = ['jacket', 'hoodie', 'pants', 'gloves', 'boots', 'head', 'goggles', 'mask', 'backpack'];

export function cleanLook(l) {
  l = l && typeof l === 'object' ? l : {}; const c = l.c && typeof l.c === 'object' ? l.c : {}, o = l.o && typeof l.o === 'object' ? l.o : {};
  const int = (v, n) => Number.isInteger(v) && v >= 0 && v < n ? v : 0;
  return {m: pick(l.m, ['orig', 'tint', 'edit'], 'orig'), sport: pick(l.sport, ['ski', 'board'], 'ski'), stance: pick(l.stance, ['regular', 'goofy'], 'regular'), poles: l.poles !== false,
    c: {body: word(c.body), height: Number.isFinite(c.height) ? Math.min(1.08, Math.max(0.92, c.height)) : 1, skin: int(c.skin, 12), face: int(c.face, 8), hair: word(c.hair), hairColor: int(c.hairColor, 16), beard: word(c.beard)},
    o: Object.fromEntries(SLOTS.map(s => [s, word(o[s])])), skin: word(l.skin), g: word(l.g)};
}

class Lobby {
  constructor(hub, code, opt) {
    this.hub = hub; this.code = code; this.name = opt.name; this.max = opt.max; this.public = opt.public; this.open = true;
    this.env = {weather: word(opt.env?.weather), time: word(opt.env?.time)}; this.players = new Map(); this.host = 0; this.battle = null; this.banned = new Set();
  }
  add(client, look) {
    // Rückkehr nach Verbindungsabbruch: gleicher Platz, gleiche Punkte
    for (const p of this.players.values()) if (p.sid === client.sid) { clearTimeout(p.goneT); p.client = client; p.gone = false; if (look) p.look = cleanLook(look); client.lobby = this; client.player = p; this.sync(); return p; }
    let id = 1; while (this.players.has(id)) id++;
    const p = {id, uid: client.user.id, sid: client.sid, client, look: cleanLook(look), status: 'menu', gone: false, name: this.uniqueName(client.user), joined: Date.now(), shown: 0};
    p.ref = new Referee(this.hub.core, () => this.battle?.live(p.id));
    this.players.set(id, p); client.lobby = this; client.player = p; if (!this.host) this.host = id;
    this.sync(); this.hub.presence(client.user); return p;
  }
  uniqueName(u) { let n = 1; for (const p of this.players.values()) if (p.uid === u.id) n++; return n > 1 ? `${u.name} (${n})` : u.name; }
  remove(p, why) {
    if (!this.players.delete(p.id)) return;
    clearTimeout(p.goneT); const c = p.client; if (c.player === p) { c.lobby = null; c.player = null; if (why) c.json({t: 'left', why}); }
    if (this.battle) { if (this.battle.phase === 'final') { /* Ergebnis bleibt stehen */ } else this.battle.leave(p.id); }
    if (!this.players.size) { this.battle?.stop(); this.hub.lobbies.delete(this.code); }
    else { if (this.host === p.id) this.host = [...this.players.values()].sort((a, b) => a.gone - b.gone || a.joined - b.joined)[0].id; this.sync(); }
    const u = this.hub.store.get(p.uid); if (u) this.hub.presence(u);
  }
  gone(p) { p.gone = true; p.goneT = setTimeout(() => this.remove(p), this.hub.graceMs); p.goneT.unref?.(); this.sync(); }
  cast(o, except) { for (const p of this.players.values()) if (!p.gone && p !== except) p.client.json(o); }
  relay(from, snap) {
    const b = Buffer.allocUnsafe(2 + SNAP); b[0] = 1; b[1] = from.id; snap.copy(b, 2, 0, SNAP);
    for (const p of this.players.values()) if (p !== from && !p.gone) p.client.binary(b);
  }
  // Änderungen bündeln: mehrere Ereignisse im selben Moment ergeben eine Nachricht
  sync() { if (this._s) return; this._s = true; setImmediate(() => { this._s = false; if (!this.players.size) return; const st = this.state(); for (const p of this.players.values()) if (!p.gone) p.client.json({t: 'lobby', you: p.id, ...st}); }); }
  state() {
    return {now: Date.now(), code: this.code, name: this.name, max: this.max, open: this.open, public: this.public, host: this.host, env: this.env, battle: this.battle?.state() || null,
      players: [...this.players.values()].map(p => ({id: p.id, uid: p.uid, name: p.name, look: p.look, status: p.status, gone: p.gone}))};
  }
}

export class Hub {
  constructor(core, store, {graceMs = 25000, info = {}, key = ''} = {}) { this.key = key || crypto.randomBytes(24).toString('hex'); this.saver = setInterval(() => this.backups(), 5000); this.saver.unref?.(); this.core = core; this.store = store; this.graceMs = graceMs; this.info = info; this.lobbies = new Map(); this.clients = new Set(); this.fresh = new Map(); }
  code() { for (;;) { let c = ''; for (let i = 0; i < 5; i++) c += ABC[crypto.randomInt(ABC.length)]; if (!this.lobbies.has(c)) return c; } }
  // geänderte Profile an den Browser des Spielers schicken
  backups() { for (const c of this.clients) if (c.user) { const d = this.store.pack(c.user, this.key); if (d !== c.saved) { c.saved = d; c.json({t: 'save', d}); } } }
  online(uid) { for (const c of this.clients) if (c.user?.id === uid) return c; return null; }

  connect(conn, local) {
    const c = {conn, local, user: null, sid: '', lobby: null, player: null, budget: 150, t: Date.now(), json: o => conn.json(o), binary: b => conn.binary(b)};
    this.clients.add(c);
    conn.on('message', (d, bin) => {
      const now = Date.now(); c.budget = Math.min(150, c.budget + (now - c.t) * 0.09); c.t = now; // dauerhaft höchstens 90 Nachrichten/s
      if (--c.budget < 0) { if (c.budget < -400) conn.close(1008); return; }
      if (bin) return this.snap(c, d);
      let m; try { m = JSON.parse(d.toString('utf8')); } catch (e) { return conn.close(1007); }
      if (!m || typeof m.t !== 'string' || !Object.hasOwn(HANDLERS, m.t)) return;
      if (!c.user && m.t !== 'hello' && m.t !== 'ping') return;
      try { HANDLERS[m.t].call(this, c, m); } catch (e) { console.error('Fehler bei', m.t, e); }
    });
    conn.on('close', () => { this.clients.delete(c); if (c.player && c.player.client === c) c.lobby.gone(c.player); if (c.user) { c.user.seen = now(); this.presence(c.user); } });
    return c;
  }
  snap(c, d) {
    const p = c.player; if (!p || d.length !== SNAP + 1 || d[0] !== 1) return;
    const s = decode(d, 1); if (!p.ref.snapshot(s)) return;
    c.lobby.relay(p, d.subarray(1));
  }
  err(c, code, msg) { c.json({t: 'err', code, msg}); }
  leave(c, why) { if (c.player) c.lobby.remove(c.player, why); }
  enter(c, lobby, look) { if (c.lobby === lobby) return; this.leave(c); lobby.add(c, look); }
  tryJoin(c, lobby, look) {
    if (!lobby) return this.err(c, 'join', 'Diese Lobby gibt es nicht (mehr). Prüfe den Code.');
    if (c.lobby === lobby) return lobby.sync();
    const back = [...lobby.players.values()].some(p => p.sid === c.sid);
    if (!back) {
      if (lobby.banned.has(c.user.id)) return this.err(c, 'join', 'Der Lobby-Leiter hat dich aus dieser Lobby entfernt.');
      if (!lobby.open) return this.err(c, 'join', 'Diese Lobby nimmt gerade keine neuen Spieler auf.');
      if (lobby.players.size >= lobby.max) return this.err(c, 'join', `Diese Lobby ist voll (${lobby.max} Spieler).`);
    }
    this.enter(c, lobby, look);
  }
  friendList(u) {
    const f = id => { const v = this.store.get(id); if (!v) return null; const o = this.online(id); return {id, name: v.name, online: !!o, lobby: o?.lobby ? {name: o.lobby.name, n: o.lobby.players.size, max: o.lobby.max, open: o.lobby.open} : null}; };
    return {t: 'friends', friends: u.friends.map(f).filter(Boolean), reqs: u.reqs.map(f).filter(Boolean)};
  }
  pushFriends(u) { for (const c of this.clients) if (c.user?.id === u.id) c.json(this.friendList(u)); }
  presence(u) { for (const id of u.friends) { const v = this.store.get(id); if (v) this.pushFriends(v); } }
  welcome(c, token) {
    const u = c.user;
    c.json({t: 'welcome', uid: u.id, token, name: u.name, now: Date.now(), stats: u.stats, modes: Object.fromEntries(Object.entries(MODES).map(([k, m]) => [k, {name: m.name, time: m.time, rounds: m.rounds, maxRounds: m.maxRounds, count: m.count, attempts: m.attempts || 0}])), lan: c.local ? this.info.lan : null, pub: c.local ? this.info.pub : null});
    c.json(this.friendList(u)); this.presence(u);
  }
}
const now = () => Date.now();
const host = c => c.player && c.lobby.host === c.player.id;

const HANDLERS = {
  ping(c, m) { c.json({t: 'pong', c: m.c, s: Date.now()}); },
  hello(c, m) {
    if (c.user) return;
    c.sid = typeof m.sid === 'string' && /^[a-z0-9]{8,40}$/i.test(m.sid) ? m.sid : crypto.randomBytes(8).toString('hex');
    let u = m.uid ? this.store.auth(m.uid, m.token) : null, token;
    if (!u && m.uid && m.save) u = this.store.unpack(m.save, this.key, String(m.uid), m.token);
    if (!u && m.restore) return this.err(c, 'key', 'Zu diesem Profil-Code gibt es auf diesem Server kein Profil.');
    if (!u) {
      const name = cleanName(m.name); if (!name) return this.err(c, 'name', 'Bitte wähle einen Namen mit 2 bis 16 Zeichen (Buchstaben, Zahlen, Leerzeichen, _ . -).');
      const ip = c.conn.ip, f = (this.fresh.get(ip) || []).filter(t => Date.now() - t < 3600e3); if (f.length >= 60) return this.err(c, 'name', 'Zu viele neue Profile in kurzer Zeit. Bitte später nochmal versuchen.');
      const r = this.store.create(name); if (!r) return this.err(c, 'name', `„${name}“ ist schon vergeben. Bitte wähle einen anderen Namen.`);
      f.push(Date.now()); this.fresh.set(ip, f); u = r.user; token = r.token;
    }
    for (const o of this.clients) if (o !== c && o.user?.id === u.id && o.sid === c.sid) { if (o.player) { o.player.client = c; o.player.gone = true; o.player = null; o.lobby = null; } o.json({t: 'replaced'}); o.conn.close(4001); }
    c.user = u; u.seen = Date.now(); this.welcome(c, token);
    if (m.code) { const l = this.lobbies.get(String(m.code)); if (l && [...l.players.values()].some(p => p.sid === c.sid)) l.add(c, m.look); else c.json({t: 'left', why: 'Die Lobby wurde inzwischen beendet.'}); }
  },
  rename(c, m) {
    const n = cleanName(m.name); if (!n) return this.err(c, 'name', 'Bitte wähle einen Namen mit 2 bis 16 Zeichen (Buchstaben, Zahlen, Leerzeichen, _ . -).');
    if (c.lobby?.battle && c.lobby.battle.phase !== 'final') return this.err(c, 'name', 'Während eines Battles kannst du deinen Namen nicht ändern.');
    if (!this.store.rename(c.user, n)) return this.err(c, 'name', `„${n}“ ist schon vergeben. Bitte wähle einen anderen Namen.`);
    for (const o of this.clients) if (o.user === c.user) { o.json({t: 'named', name: n}); if (o.player) { o.player.name = ''; o.player.name = o.lobby.uniqueName({...c.user, id: null}); const twin = [...o.lobby.players.values()].filter(p => p.uid === c.user.id && p.id < o.player.id).length; if (twin) o.player.name = `${n} (${twin + 1})`; o.lobby.sync(); } }
    this.presence(c.user);
  },
  create(c, m) {
    if (this.lobbies.size >= 500) return this.err(c, 'join', 'Der Server ist voll. Bitte später nochmal versuchen.');
    const l = new Lobby(this, this.code(), {name: str(m.name, 24) || `Lobby von ${c.user.name}`.slice(0, 24), max: Math.min(DEFAULT_MAX, HARD_MAX, Math.max(2, Math.round(+m.max) || DEFAULT_MAX)), public: !!m.public, env: m.env});
    this.leave(c); this.lobbies.set(l.code, l); l.add(c, m.look);
  },
  join(c, m) { this.tryJoin(c, this.lobbies.get(str(m.code, 12).toUpperCase()), m.look); },
  quick(c, m) {
    const l = [...this.lobbies.values()].filter(q => q.public && q.open && q.players.size < q.max && !q.banned.has(c.user.id)).sort((a, b) => b.players.size - a.players.size)[0];
    if (l) this.tryJoin(c, l, m.look); else HANDLERS.create.call(this, c, {public: true, look: m.look, env: m.env, name: 'Arven Park Session'});
  },
  leave(c) { this.leave(c, ''); c.json({t: 'left', why: ''}); },
  kick(c, m) { if (!host(c)) return; const p = c.lobby.players.get(m.id); if (!p || p === c.player) return; c.lobby.banned.add(p.uid === c.user.id ? '' : p.uid); c.lobby.remove(p, 'Du wurdest vom Lobby-Leiter entfernt.'); },
  close(c) { if (!host(c)) return; const l = c.lobby; l.battle?.stop(); for (const p of [...l.players.values()]) l.remove(p, p === c.player ? '' : 'Der Lobby-Leiter hat die Lobby geschlossen.'); c.json({t: 'left', why: ''}); },
  settings(c, m) {
    if (!host(c)) return; const l = c.lobby;
    if (typeof m.open === 'boolean') l.open = m.open; if (typeof m.public === 'boolean') l.public = m.public;
    if (m.max !== undefined) l.max = Math.max(l.players.size, Math.min(DEFAULT_MAX, Math.max(2, Math.round(+m.max) || l.max)));
    if (str(m.name, 24)) l.name = str(m.name, 24); if (m.env) l.env = {weather: word(m.env.weather), time: word(m.env.time)}; l.sync();
  },
  look(c, m) { if (c.player) { c.player.look = cleanLook(m.look); c.lobby.sync(); } },
  status(c, m) { if (c.player) { const s = pick(m.s, ['ride', 'menu', 'pause'], 'menu'); if (s !== c.player.status) { c.player.status = s; c.lobby.sync(); } } },
  // ---- Tricks
  trick(c, m) {
    const p = c.player; if (!p) return; const r = p.ref.trick(m);
    if (!r) { if (p.ref.lastStrike) { c.json({t: 'void', why: p.ref.lastStrike}); p.ref.lastStrike = null; } return; }
    c.lobby.cast({t: 'trick', id: p.id, name: r.name, pts: r.points, q: r.quality, k: r.kind});
    if (p.ref.strikes < 3 && this.store.best(c.user, 'trick', r.points, r.name)) c.json({t: 'pb', name: r.name, pts: r.points});
  },
  bank(c) { c.player?.ref.bank(); },
  lost(c) { c.player?.ref.lost(); },
  crash(c) { if (c.player) c.lobby.cast({t: 'crash', id: c.player.id}, c.player); },
  // ---- Battles und Turniere
  battle(c, m) {
    if (!host(c)) return this.err(c, 'battle', 'Nur der Lobby-Leiter kann ein Battle starten.');
    if (!Object.hasOwn(MODES, m.mode)) return; const l = c.lobby;
    if (l.battle) { if (l.battle.phase !== 'final') return; l.battle.stop(); }
    l.battle = new Battle(l, m.mode, m.rounds); l.sync();
  },
  battleStop(c) { if (host(c)) c.lobby.battle?.stop(); },
  skip(c) { c.lobby?.battle?.skip(c.player.id); },
  attempt(c, m) { c.lobby?.battle?.attempt(c.player.id, !!m.ok); },
  runDone(c) { c.lobby?.battle?.runDone(c.player.id); },
  // ---- Freunde
  friends(c) { c.json(this.friendList(c.user)); },
  fsearch(c, m) {
    const u = c.user;
    c.json({t: 'found', q: str(m.q, 32), list: this.store.search(str(m.q, 32)).filter(v => v.id !== u.id).map(v => ({id: v.id, name: v.name, online: !!this.online(v.id), rel: u.friends.includes(v.id) ? 'friend' : v.reqs.includes(u.id) ? 'sent' : u.reqs.includes(v.id) ? 'in' : ''}))});
  },
  freq(c, m) {
    const v = this.store.get(m.id); if (!v) return; const r = this.store.request(c.user, v);
    c.json({t: 'info', msg: r === 'friends' ? `Du und ${v.name} seid jetzt befreundet.` : r === 'sent' ? `Anfrage an ${v.name} gesendet.` : r === 'full' ? `${v.name} hat zu viele offene Anfragen.` : `Ihr seid schon befreundet.`});
    this.pushFriends(v); this.pushFriends(c.user);
    if (r === 'sent') this.online(v.id)?.json({t: 'info', msg: `${c.user.name} möchte mit dir befreundet sein.`});
  },
  facc(c, m) { const v = this.store.get(m.id); if (v && this.store.accept(c.user, v)) { this.pushFriends(v); this.pushFriends(c.user); this.online(v.id)?.json({t: 'info', msg: `${c.user.name} hat deine Anfrage angenommen.`}); } },
  fdec(c, m) { this.store.decline(c.user, m.id); this.pushFriends(c.user); },
  fdel(c, m) { const v = this.store.get(m.id); if (v) { this.store.unfriend(c.user, v); this.pushFriends(v); this.pushFriends(c.user); } },
  finvite(c, m) {
    if (!c.lobby || !c.user.friends.includes(m.id)) return; const o = this.online(m.id); if (!o) return c.json({t: 'info', msg: 'Dieser Freund ist gerade offline.'});
    o.json({t: 'invite', from: c.user.name, code: c.lobby.code, lobby: c.lobby.name}); c.json({t: 'info', msg: 'Einladung gesendet.'});
  },
  fjoin(c, m) { if (!c.user.friends.includes(m.id)) return; const o = this.online(m.id); if (!o?.lobby) return this.err(c, 'join', 'Dieser Freund ist gerade in keiner Lobby.'); this.tryJoin(c, o.lobby, m.look); },
  boards(c) { c.json({t: 'boards', trick: this.store.board('trick'), run: this.store.board('run'), bigair: this.store.board('bigair'), slope: this.store.board('slope'), wins: this.store.board('wins'), stats: c.user.stats}); },
};
