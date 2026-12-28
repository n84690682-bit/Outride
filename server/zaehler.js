// Besucherzahlen, nur mit Passwort sichtbar (Seite /zahlen). Gespeichert wird hier nichts: "gerade" steht nur im Arbeitsspeicher,
// "heute" und "insgesamt" kommen von GoatCounter. Einstellungen beim Hoster: ZAHLEN_PASSWORT und ZAEHLER_SCHLUESSEL.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'zaehler-adresse.txt'), HOLD = 150e3, MAX = 20000;
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
export function zaehlerName(txt) { const m = /^\s*(?:https?:\/\/)?([a-z0-9][a-z0-9-]{1,49})(?:\.goatcounter\.com)?\/?\s*$/im.exec(String(txt).split('\n').filter(l => !/^\s*#/.test(l)).join('\n')); return m ? m[1].toLowerCase() : ''; }
// Mitternacht in der Schweiz als UTC-Zeit
export function mitternacht(now = new Date()) {
  const teil = d => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Zurich', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit'}).formatToParts(d).map(p => [p.type, p.value]));
  const q = teil(now); for (const off of [1, 2]) { const d = new Date(Date.UTC(+q.year, q.month - 1, +q.day, -off)), t = teil(d); if (t.hour === '00' && t.day === q.day) return d; }
  return new Date(Date.UTC(+q.year, q.month - 1, +q.day));
}
export class Zaehler {
  constructor({pass = process.env.ZAHLEN_PASSWORT || '', key = process.env.ZAEHLER_SCHLUESSEL || '', name, base, get = fetch} = {}) {
    this.pass = pass.trim(); this.key = key.trim(); this.get = get; this.seen = new Map(); this.bad = []; this.cache = null;
    if (name === undefined) try { name = zaehlerName(fs.readFileSync(FILE, 'utf8')); } catch (e) { name = ''; }
    this.base = base || (name ? `https://${name}.goatcounter.com` : '');
  }
  ping(id, now = Date.now()) { if (!/^[0-9a-f]{16}$/.test(id)) return; if (this.seen.size >= MAX && !this.seen.has(id)) { this.live(now); if (this.seen.size >= MAX) return; } this.seen.set(id, now); }
  weg(id) { this.seen.delete(id); }
  live(now = Date.now()) { for (const [k, t] of this.seen) if (now - t > HOLD) this.seen.delete(k); return this.seen.size; }
  async stat(start) { const q = new URLSearchParams({start: start.toISOString(), end: new Date(Math.ceil(Date.now() / 36e5) * 36e5).toISOString()}); const r = await this.get(`${this.base}/api/v0/stats/total?${q}`, {headers: {authorization: 'Bearer ' + this.key, 'content-type': 'application/json'}, signal: AbortSignal.timeout(12000)}); if (!r.ok) throw new Error('http' + r.status); const n = (await r.json()).total; if (!Number.isFinite(n)) throw new Error('leer'); return n; }
  async summen() {
    if (!this.key || !this.base) return {fehler: 'Der Schlüssel von GoatCounter fehlt noch (ZAEHLER_SCHLUESSEL).'};
    if (this.cache && Date.now() - this.cache.t < 30e3) return this.cache.v;
    let v; try { v = {heute: await this.stat(mitternacht()), gesamt: await this.stat(new Date('2026-12-01T00:00:00Z'))}; }
    catch (e) { v = {fehler: /401|403/.test(e.message) ? 'GoatCounter nimmt den Schlüssel nicht an. Prüfe ZAEHLER_SCHLUESSEL.' : 'GoatCounter antwortet gerade nicht.'}; }
    this.cache = {t: Date.now(), v}; return v;
  }
  async daten(pass) {
    if (this.pass.length < 8) return [503, {fehler: 'Noch nicht eingerichtet: Es fehlt ein Passwort mit mindestens 8 Zeichen (ZAHLEN_PASSWORT).'}];
    const now = Date.now(); this.bad = this.bad.filter(t => now - t < 6e5);
    if (!crypto.timingSafeEqual(sha(pass), sha(this.pass))) { if (this.bad.length >= 30) return [429, {fehler: 'Zu viele falsche Versuche. Warte 10 Minuten.'}]; this.bad.push(now); return [401, {fehler: 'Falsches Passwort.'}]; }
    return [200, {gerade: this.live(), ...await this.summen()}];
  }
  // true = Anfrage gehörte zum Zähler
  handle(req, res, url, h) {
    if (url === '/zahlen' && (req.method === 'GET' || req.method === 'HEAD')) { res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY'}); res.end(SEITE); return true; }
    if (req.method !== 'POST' || !['/da', '/weg', '/zahlen'].includes(url)) return false;
    let b = '', big = false; req.on('data', d => { if (b.length < 400) b += d; else if (!big) { big = true; req.destroy(); } });
    req.on('end', async () => {
      if (url === '/zahlen') { const [c, o] = await this.daten(b); res.writeHead(c, {'content-type': 'application/json', 'cache-control': 'no-store'}); return res.end(JSON.stringify(o)); }
      if (url === '/da') this.ping(b); else this.weg(b); res.writeHead(204, h); res.end();
    });
    return true;
  }
}
const SEITE = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>OUTRIDE Zahlen</title>
<style>body{margin:0;min-height:100vh;box-sizing:border-box;padding:8vh 24px;background:#0b1118;color:#fff;font:18px system-ui,sans-serif}main{max-width:560px;margin:auto}h1{font-size:26px;margin:0 0 28px}[hidden]{display:none!important}dl{margin:0}dl div{display:flex;justify-content:space-between;align-items:baseline;padding:16px 0;border-bottom:1px solid #26323f}dt{font-size:20px}dd{margin:0;font-size:46px;font-weight:700;font-variant-numeric:tabular-nums}p{color:#aebac6;line-height:1.5}#f{color:#ffbf3c}form{display:flex;gap:10px;flex-wrap:wrap}input,button{font:inherit;padding:12px 14px;border-radius:8px;border:1px solid #3a4856;background:#141d27;color:#fff}button{background:#fff;color:#0b1118;border:0;cursor:pointer}</style>
<main><h1>OUTRIDE: Wer spielt?</h1><form id="l"><input id="p" type="password" autocomplete="current-password" placeholder="Passwort" aria-label="Passwort"><button>Anzeigen</button></form>
<section id="z" hidden><dl><div><dt>Gerade im Spiel</dt><dd id="a">–</dd></div><div><dt>Besuche heute</dt><dd id="b">–</dd></div><div><dt>Besuche insgesamt</dt><dd id="c">–</dd></div></dl><p id="t"></p><p><button id="o" type="button">Abmelden</button></p></section><p id="f" role="status"></p></main>
<script>const $=i=>document.getElementById(i);let pw='';try{pw=localStorage.getItem('zahlen')||''}catch(e){}
async function lade(){if(!pw)return;try{const r=await fetch('/zahlen',{method:'POST',body:pw}),d=await r.json();if(r.status===401){pw='';try{localStorage.removeItem('zahlen')}catch(e){}$('z').hidden=true;$('l').hidden=false}else if(r.ok){try{localStorage.setItem('zahlen',pw)}catch(e){}$('l').hidden=true;$('z').hidden=false;const n=x=>x==null?'–':x.toLocaleString('de-CH');$('a').textContent=n(d.gerade);$('b').textContent=n(d.heute);$('c').textContent=n(d.gesamt);$('t').textContent='Stand '+new Date().toLocaleTimeString('de-CH')+'. Wird alle 30 Sekunden neu geladen.'}$('f').textContent=d.fehler||''}catch(e){$('f').textContent='Keine Verbindung zum Server.'}}
$('l').onsubmit=e=>{e.preventDefault();pw=$('p').value.trim();$('p').value='';lade()};$('o').onclick=()=>{pw='';try{localStorage.removeItem('zahlen')}catch(e){}$('z').hidden=true;$('l').hidden=false;$('f').textContent=''};lade();setInterval(lade,30000)</script></html>`;
