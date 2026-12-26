// Kleiner WebSocket-Server (RFC 6455) ohne Zusatzpakete. Mehr braucht OUTRIDE nicht:
// Text (JSON) für Lobby/Battle, Binär für Bewegungsdaten, Ping/Pong, Grössenlimits und Rückstau-Schutz.
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MSG = 16 * 1024;

export class WSConn extends EventEmitter {
  constructor(socket, ip) {
    super();
    this.socket = socket; this.ip = ip; this.open = true; this.alive = true;
    this.buf = Buffer.alloc(0); this.frag = null; this.fragOp = 0; this.fragLen = 0;
    socket.setNoDelay(true); socket.setTimeout(0);
    socket.on('data', d => { try { this._data(d); } catch (e) { this.close(1002); } });
    socket.on('error', () => this._end());
    socket.on('close', () => this._end());
    socket.on('end', () => this._end());
  }
  _end() { if (!this.open) return; this.open = false; this.socket.destroy(); this.emit('close'); }
  _data(d) {
    if (!this.open) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.open) {
      const b = this.buf; if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let len = b[1] & 0x7f, o = 2;
      if ((b[0] & 0x70) || !masked) return this.close(1002);
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); o = 4; }
      else if (len === 127) { if (b.length < 10) return; const n = b.readBigUInt64BE(2); if (n > BigInt(MAX_MSG)) return this.close(1009); len = Number(n); o = 10; }
      if (len > MAX_MSG) return this.close(1009);
      if (b.length < o + 4 + len) return;
      const m = b.subarray(o, o + 4), p = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) p[i] = b[o + 4 + i] ^ m[i & 3];
      this.buf = b.subarray(o + 4 + len);
      this._frame(!!fin, op, p);
    }
  }
  _frame(fin, op, p) {
    this.alive = true;
    if (op === 8) return this.close(1000);
    if (op === 9) return this._send(10, p);
    if (op === 10) return;
    if (op === 1 || op === 2) { if (this.frag) return this.close(1002); if (fin) return this.emit('message', p, op === 2); this.frag = [p]; this.fragOp = op; this.fragLen = p.length; return; }
    if (op === 0 && this.frag) {
      this.frag.push(p); this.fragLen += p.length; if (this.fragLen > MAX_MSG) return this.close(1009);
      if (fin) { const all = Buffer.concat(this.frag), bin = this.fragOp === 2; this.frag = null; this.emit('message', all, bin); }
      return;
    }
    this.close(1002);
  }
  _send(op, p) {
    if (!this.open) return;
    const n = p.length; let h;
    if (n < 126) h = Buffer.from([0x80 | op, n]);
    else if (n < 65536) { h = Buffer.allocUnsafe(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
    else { h = Buffer.allocUnsafe(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    this.socket.write(Buffer.concat([h, p]));
    if (this.socket.writableLength > 4e6) this._end(); // Verbindung kommt nicht mehr nach
  }
  json(o) { this._send(1, Buffer.from(JSON.stringify(o))); }
  // Bewegungsdaten: bei Rückstau lieber auslassen als verzögert zustellen
  binary(b) { if (this.open && this.socket.writableLength < 96 * 1024) this._send(2, b); }
  ping() { this._send(9, Buffer.alloc(0)); }
  close(code = 1000) {
    if (!this.open) return;
    const p = Buffer.allocUnsafe(2); p.writeUInt16BE(code, 0);
    try { this._send(8, p); this.socket.end(); } catch (e) { /* schon zu */ }
    this._end();
  }
}

export function attachWS(server, path, onConn) {
  const conns = new Set();
  server.on('upgrade', (req, socket, head) => {
    const url = (req.url || '').split('?')[0], key = req.headers['sec-websocket-key'];
    if (url !== path || !key || conns.size > 500) { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const acc = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
    const c = new WSConn(socket, req.socket.remoteAddress || '');
    conns.add(c); c.on('close', () => conns.delete(c));
    onConn(c, req);
    if (head && head.length) c._data(head);
  });
  // tote Verbindungen erkennen (WLAN weg, Laptop zugeklappt)
  const iv = setInterval(() => { for (const c of conns) { if (!c.alive) { c._end(); continue; } c.alive = false; c.ping(); } }, 10000);
  iv.unref();
  return {conns, stop() { clearInterval(iv); for (const c of conns) c.close(1001); }};
}
