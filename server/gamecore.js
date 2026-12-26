// Lädt Spiellogik und Spielwelt DIREKT aus public/index.html.
// So gibt es nur eine einzige Quelle für Trickpunkte, Rails und Gelände: Änderst du das Spiel, prüft der Server
// automatisch mit den neuen Regeln. Es wird nichts doppelt gepflegt.
import fs from 'node:fs';
import zlib from 'node:zlib';

const MODULES = ['glb', 'math', 'world', 'park', 'physics', 'tricks', 'game', 'brand', 'competitions'];

export function loadCore(htmlPath, {world = true, log = () => {}} = {}) {
  const raw = fs.readFileSync(htmlPath), html = (raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString('latin1'); // latin1: die eingebetteten Modelle sind riesige ASCII-Blöcke
  const src = [];
  for (const name of MODULES) {
    const a = html.indexOf(`const __m_${name} = (() => {`);
    if (a < 0) throw new Error(`Modul ${name} nicht in index.html gefunden`);
    const end = '\n})();\n', b = html.indexOf(end, a);
    if (b < 0) throw new Error(`Modul ${name} ist unvollständig`);
    src.push(Buffer.from(html.slice(a, b + end.length), 'latin1').toString('utf8'));
  }
  const core = new Function(src.join('\n') + '\nreturn {tricks: __m_tricks, game: __m_game, glb: __m_glb, comps: __m_competitions.COMPS, physics: __m_physics};')();
  let game = null;
  if (world) {
    try {
      const tag = '<script type="application/octet-stream" id="glbResort">';
      const i = html.indexOf(tag);
      if (i < 0) throw new Error('glbResort fehlt');
      const buf = Buffer.from(html.slice(i + tag.length, html.indexOf('</script>', i)).trim(), 'base64');
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      game = new core.game.Game(core.glb.parseGLB(ab), null);
    } catch (e) {
      log('Spielwelt konnte auf dem Server nicht geladen werden, Prüfung läuft ohne Gelände: ' + e.message);
    }
  }
  return {
    tricks: core.tricks, comps: core.comps, physics: core.physics,
    world: game ? game.world : null, park: game ? game.park : null,
    checkpoints: game ? game.checkpoints : [], game,
  };
}

// Nur das, was der Server braucht (Regeln und Gelände), ohne Bilder und Modelle: für das Veröffentlichen
export function slim(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'latin1'), out = [], end = '\n})();\n', tag = '<script type="application/octet-stream" id="glbResort">';
  for (const n of MODULES) { const a = html.indexOf(`const __m_${n} = (() => {`), b = html.indexOf(end, a); if (a < 0 || b < 0) throw new Error('Modul fehlt: ' + n); out.push(html.slice(a, b + end.length)); }
  const i = html.indexOf(tag); if (i < 0) throw new Error('glbResort fehlt'); out.push(html.slice(i, html.indexOf('</script>', i) + 9));
  return zlib.gzipSync(Buffer.from(out.join('\n'), 'latin1'), {level: 9});
}
