// Dauerhafte Daten: Profile, Freunde, Bestwerte. Für den Start genügt eine JSON-Datei (data/outride.json).
// Alle Zugriffe laufen über diese Klasse: Für echte Accounts mit Login wird später nur sie durch eine Variante
// mit Datenbank (z. B. PostgreSQL oder SQLite) ersetzt, der Rest des Servers bleibt gleich.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = n => crypto.randomBytes(n).toString('hex');

export function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const n = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if ([...n].length < 2 || [...n].length > 16) return null;
  return /^[\p{Script=Latin}\d][\p{Script=Latin}\d _.\-]*$/u.test(n) ? n : null;
}
// "Max Power", "max_power" und "MAX.POWER" gelten als derselbe Name
export const nameKey = n => n.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[ _.\-]/g, '');

const blankStats = () => ({battles: 0, wins: 0, trick: null, run: null, bigair: null, slope: null});

export class Store {
  constructor(file) {
    this.file = file; this.users = new Map(); this.names = new Map(); this._t = null;
    if (file && fs.existsSync(file)) {
      try {
        const d = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const u of d.users || []) { u.stats = {...blankStats(), ...u.stats}; this.users.set(u.id, u); this.names.set(nameKey(u.name), u.id); }
      } catch (e) {
        const bad = file + '.defekt-' + Date.now(); fs.renameSync(file, bad);
        console.error('Speicherdatei war nicht lesbar und wurde gesichert als', bad);
      }
    }
  }
  save() { if (!this.file || this._t) return; this._t = setTimeout(() => this.flush(), 1500); this._t.unref?.(); }
  flush() {
    clearTimeout(this._t); this._t = null; if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), {recursive: true});
    const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({version: 1, users: [...this.users.values()].filter(u => !u.ghost)})); fs.renameSync(tmp, this.file);
  }
  get(id) { return this.users.get(id) || null; }
  // Anmeldung über ein geheimes Gerätetoken. Später kommt hier Login mit E-Mail + Passwort dazu.
  auth(id, token) { const u = this.users.get(id); return u && !u.ghost && typeof token === 'string' && u.token === hash(token) ? u : null; }
  create(name) {
    const key = nameKey(name); if (!key || this.names.has(key)) return null;
    const token = rid(24), u = {id: rid(8), name, token: hash(token), created: Date.now(), seen: Date.now(), friends: [], reqs: [], stats: blankStats()};
    this.users.set(u.id, u); this.names.set(key, u.id); this.save(); return {user: u, token};
  }
  rename(u, name) {
    const key = nameKey(name), owner = this.names.get(key); if (!key || owner && owner !== u.id) return false;
    this.names.delete(nameKey(u.name)); u.name = name; this.names.set(key, u.id); this.save(); return true;
  }
  // Sicherungskopie des Profils für den Browser des Spielers: Gratis-Server vergessen beim Einschlafen alles.
  // Sie ist signiert, der Spieler kann sie also nicht verändern.
  pack(u, key) {
    const d = Buffer.from(JSON.stringify({v: 1, u: {id: u.id, name: u.name, token: u.token, created: u.created, stats: u.stats, reqs: u.reqs.slice(0, 40)}, f: u.friends.slice(0, 100).map(id => [id, this.users.get(id)?.name || '?'])})).toString('base64url');
    return d + '.' + crypto.createHmac('sha256', key).update(d).digest('base64url');
  }
  unpack(blob, key, id, token) {
    if (typeof blob !== 'string' || blob.length > 14000 || typeof token !== 'string') return null;
    const [d, sig] = blob.split('.'), good = crypto.createHmac('sha256', key).update(d || '').digest(), got = Buffer.from(sig || '', 'base64url');
    if (got.length !== good.length || !crypto.timingSafeEqual(got, good)) return null;
    let o; try { o = JSON.parse(Buffer.from(d, 'base64url').toString('utf8')); } catch (e) { return null; }
    if (o.v !== 1 || o.u.id !== id || o.u.token !== hash(token)) return null; const old = this.users.get(id); if (old && !old.ghost) return null;
    const u = {seen: Date.now(), ...o.u, stats: {...blankStats(), ...o.u.stats}, friends: [...new Set([...(old?.friends || []), ...o.f.map(f => f[0])])], reqs: [...new Set([...(old?.reqs || []), ...(o.u.reqs || [])])]};
    let n = u.name, i = 2; while (this.names.has(nameKey(n))) n = `${u.name.slice(0, 13)} ${i++}`; u.name = n; // inzwischen vergeben
    this.users.set(id, u); this.names.set(nameKey(n), id);
    for (const [fid, name] of o.f) { const g = this.users.get(fid); if (!g) this.users.set(fid, {id: fid, name, token: '', created: 0, seen: 0, friends: [id], reqs: [], stats: blankStats(), ghost: true}); else if (g.ghost && !g.friends.includes(id)) g.friends.push(id); }
    this.save(); return u;
  }
  search(q, limit = 12) {
    const k = nameKey(String(q).slice(0, 32)); if (k.length < 2) return [];
    const out = []; for (const [n, id] of this.names) if (n.includes(k)) { out.push(this.users.get(id)); if (out.length >= 60) break; }
    return out.sort((a, b) => nameKey(a.name).indexOf(k) - nameKey(b.name).indexOf(k) || a.name.length - b.name.length).slice(0, limit);
  }
  request(from, to) {
    if (from.id === to.id || from.friends.includes(to.id)) return 'none';
    if (from.reqs.includes(to.id)) { this.accept(from, to); return 'friends'; } // beide wollten: direkt befreundet
    if (to.reqs.includes(from.id)) return 'sent';
    if (to.reqs.length >= 100) return 'full';
    to.reqs.push(from.id); this.save(); return 'sent';
  }
  accept(u, other) {
    if (!u.reqs.includes(other.id)) return false;
    u.reqs = u.reqs.filter(x => x !== other.id); other.reqs = other.reqs.filter(x => x !== u.id);
    if (!u.friends.includes(other.id)) u.friends.push(other.id); if (!other.friends.includes(u.id)) other.friends.push(u.id);
    this.save(); return true;
  }
  decline(u, id) { u.reqs = u.reqs.filter(x => x !== id); this.save(); }
  unfriend(u, other) { u.friends = u.friends.filter(x => x !== other.id); other.friends = other.friends.filter(x => x !== u.id); this.save(); }
  best(u, key, pts, name) { const b = u.stats[key]; if (pts > 0 && (!b || pts > b.pts)) { u.stats[key] = {pts, name, at: Date.now()}; this.save(); return true; } return false; }
  board(key, n = 20) {
    const val = u => key === 'wins' ? u.stats.wins : u.stats[key]?.pts || 0;
    return [...this.users.values()].filter(u => val(u) > 0).sort((a, b) => val(b) - val(a)).slice(0, n)
      .map(u => ({id: u.id, name: u.name, pts: val(u), info: key === 'wins' ? `${u.stats.battles} Battles` : u.stats[key].name}));
  }
}
