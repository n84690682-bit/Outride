// OUTRIDE ONLINE – Server. Start: npm start   (oder: node server/index.js)
// Liefert das Spiel aus (http) und verbindet die Spieler (WebSocket unter /ws).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {attachWS} from './ws.js';
import {Store} from './store.js';
import {Hub} from './hub.js';
import {loadCore} from './gamecore.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function startServer({port = 2567, dataFile = path.join(ROOT, 'data', 'outride.json'), html = path.join(ROOT, 'public', 'index.html'), graceMs, quiet = false} = {}) {
  const log = quiet ? () => {} : console.log;
  const kern = path.join(ROOT, 'server', 'spiel-kern.bin');
  if (!fs.existsSync(html) && fs.existsSync(kern)) return startRelay({port, dataFile, kern, graceMs, log}); // veröffentlichte Version: das Spiel liegt woanders
  const core = loadCore(html, {log}), store = new Store(dataFile);
  const raw = fs.readFileSync(html), etag = '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20) + '"';
  const page = zlib.gzipSync(raw, {level: 5}); // einmal beim Start packen: kürzere Ladezeit für Freunde
  const plain = raw.length, pub = path.dirname(html), icon = n => { const f = path.join(pub, n); return fs.existsSync(f) ? fs.readFileSync(f) : Buffer.alloc(0); };
  // Logo im Browser-Tab und „Als App installieren“ (Chrome: Symbol rechts in der Adresszeile)
  const STATIC = {'/favicon.ico': ['image/png', icon('icon-32.png')], '/icon.svg': ['image/svg+xml', icon('icon.svg')], '/icon-180.png': ['image/png', icon('icon-180.png')], '/icon-192.png': ['image/png', icon('icon-192.png')], '/icon-512.png': ['image/png', icon('icon-512.png')],
    '/manifest.webmanifest': ['application/manifest+json', JSON.stringify({name: 'OUTRIDE', short_name: 'OUTRIDE', description: 'Freestyle Ski & Snowboard', lang: 'de', start_url: '/', display: 'standalone', background_color: '#070b10', theme_color: '#070b10', icons: [192, 512].map(s => ({src: `/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png'}))})]};
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];
    if (url === '/health') { res.writeHead(200, {'content-type': 'application/json'}); return res.end(JSON.stringify({ok: true, players: hub.clients.size, lobbies: hub.lobbies.size})); }
    if (Object.hasOwn(STATIC, url)) { res.writeHead(200, {'content-type': STATIC[url][0], 'cache-control': 'max-age=86400'}); return res.end(req.method === 'HEAD' ? undefined : STATIC[url][1]); }
    if (req.method !== 'GET' && req.method !== 'HEAD' || url !== '/' && url !== '/index.html') { res.writeHead(404, {'content-type': 'text/plain; charset=utf-8'}); return res.end('Nicht gefunden'); }
    const h = {'content-type': 'text/html; charset=utf-8', etag, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff'};
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { h['content-encoding'] = 'gzip'; h['content-length'] = page.length; res.writeHead(200, h); return res.end(req.method === 'HEAD' ? undefined : page); }
    h['content-length'] = plain; res.writeHead(200, h); if (req.method === 'HEAD') return res.end(); fs.createReadStream(html).pipe(res);
  });
  const lan = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
  const info = {lan: null, pub: process.env.PUBLIC_URL?.replace(/\/$/, '') || null}, hub = new Hub(core, store, {graceMs, info, key: process.env.OUTRIDE_KEY});
  const ws = attachWS(server, '/ws', (conn, req) => {
    const loop = /^(::1|::ffff:127\.|127\.)/.test(conn.ip), fwd = req.headers['x-forwarded-for'];
    if (fwd) conn.ip = String(fwd).split(',')[0].trim(); // hinter Tunnel oder Hoster: echte Adresse für das Limit neuer Profile
    hub.connect(conn, loop && !fwd);
  });
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, ok); });
  port = server.address().port; info.lan = lan[0] ? `http://${lan[0]}:${port}` : null;
  log(`\n  OUTRIDE ONLINE läuft.\n\n  Auf diesem Mac:      http://outride.localhost:${port}   (Safari: http://localhost:${port})`);
  for (const a of lan) log(`  Im gleichen WLAN:    http://${a}:${port}`);
  log(`\n  Punkteprüfung: ${core.world ? `aktiv, mit Gelände und ${core.park.jibs.length} Rails/Boxen` : 'aktiv, ohne Gelände'}\n  Beenden mit Ctrl + C\n`);
  const stop = async () => { store.flush(); ws.stop(); hub.lobbies.forEach(l => l.battle?.stop()); await new Promise(r => { server.close(r); server.closeAllConnections?.(); }); };
  return {info, server, hub, store, core, port, stop};
}

// Nur der Treffpunkt für die Spieler, ohne das Spiel selbst. Läuft gratis bei einem Hoster, unabhängig vom eigenen Computer.
async function startRelay({port, dataFile, kern, graceMs, log}) {
  const core = loadCore(kern, {log}), store = new Store(dataFile), info = {lan: null, pub: null}, key = process.env.OUTRIDE_KEY || process.env.RENDER_SERVICE_ID || '';
  const hub = new Hub(core, store, {graceMs, info, key}), server = http.createServer((req, res) => {
    const h = {'access-control-allow-origin': '*', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}, ok = (req.url || '/').split('?')[0];
    if (ok === '/health') { res.writeHead(200, {...h, 'content-type': 'application/json'}); return res.end(JSON.stringify({ok: true, players: hub.clients.size, lobbies: hub.lobbies.size})); }
    res.writeHead(ok === '/' ? 200 : 404, {...h, 'content-type': 'text/html; charset=utf-8'}); res.end('<!doctype html><meta name="viewport" content="width=device-width"><body style="font:20px system-ui;padding:40px;background:#0b1118;color:#fff"><h1>Der OUTRIDE-Server läuft ✓</h1><p>Spieler online: ' + hub.clients.size + '</p><p>Das ist nur der Server. Gespielt wird auf deiner Spiel-Seite.</p>');
  });
  const ws = attachWS(server, '/ws', (conn, req) => { const fwd = req.headers['x-forwarded-for']; if (fwd) conn.ip = String(fwd).split(',')[0].trim(); hub.connect(conn, false); });
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, '0.0.0.0', ok); });
  log(`OUTRIDE-Server läuft auf Port ${server.address().port}. Punkteprüfung ${core.world ? 'mit Gelände' : 'ohne Gelände'}.`);
  const stop = async () => { store.flush(); ws.stop(); hub.lobbies.forEach(l => l.battle?.stop()); await new Promise(r => { server.close(r); server.closeAllConnections?.(); }); };
  return {info, server, hub, store, core, port: server.address().port, stop};
}

// npm run online: öffnet zusätzlich einen kostenlosen Cloudflare-Tunnel, damit Freunde über das Internet mitfahren können
export function openTunnel(s, cmd = 'cloudflared') {
  console.log('  Öffne den Internet-Tunnel ...');
  const t = spawn(cmd, ['tunnel', '--url', `http://localhost:${s.port}`], {stdio: ['ignore', 'pipe', 'pipe']}); let text = '';
  const read = d => { if (s.info.pub) return; text = (text + d).slice(-20000); const m = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(text); if (m) { s.info.pub = m[0]; console.log(`\n  Für Freunde im Internet:  ${m[0]}\n  Du selbst spielst weiter auf http://outride.localhost:${s.port}. Der Einladungslink in der Lobby stimmt automatisch.\n`); } };
  t.stdout.on('data', read); t.stderr.on('data', read);
  t.on('error', e => console.log(e.code === 'ENOENT' ? '\n  cloudflared fehlt noch. Einmalig installieren mit:  brew install cloudflared\n  Im WLAN kannst du trotzdem schon spielen.\n' : e.message));
  t.on('exit', c => { if (c) console.log('\n  Der Internet-Tunnel wurde beendet:\n' + text.split('\n').filter(l => /ERR|error/i.test(l)).slice(-3).join('\n')); s.info.pub = null; });
  return t;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer({port: +process.env.PORT || 2567}).then(s => {
    const tunnel = process.argv.includes('--online') ? openTunnel(s) : null; let ending = false; const bye = () => { if (ending) return; ending = true; tunnel?.kill(); s.stop().then(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); };
    process.on('SIGINT', bye); process.on('SIGTERM', bye);
  }).catch(e => {
    console.error(e.code === 'EADDRINUSE' ? `\nPort ${process.env.PORT || 2567} ist schon belegt. Läuft der Server bereits in einem anderen Terminal-Fenster?\n` : e); process.exit(1);
  });
}
