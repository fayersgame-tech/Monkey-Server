// Monkey Horror Escape : relais de parties en ligne.
// Il fait seulement passer les messages entre les joueurs d'une même partie. Rien n'est enregistré.
const http = require('http');
const { WebSocketServer } = require('ws');

const MAX = 8;            // joueurs par partie
const MAX_SALLES = 200;
const MAX_IP = 16;        // connexions par adresse
const salles = new Map(); // clé -> Map(id -> ws)
const ips = new Map();

const web = http.createServer((q, r) => {
  let n = 0;
  for (const s of salles.values()) n += s.size;
  r.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  r.end(`Monkey Horror Escape server OK\nplayers: ${n}\n`);
});
const wss = new WebSocketServer({ server: web, maxPayload: 65536, perMessageDeflate: false });

const dire = (ws, o) => ws.readyState === 1 && ws.send(JSON.stringify(o));

wss.on('connection', (ws, q) => {
  ws.on('error', () => {});
  const u = new URL(q.url, 'http://x');
  const code = (u.searchParams.get('code') || '').toUpperCase();
  const v = u.searchParams.get('v') || '';
  if (!/^[A-Z0-9]{0,10}$/.test(code) || !/^[0-9]{1,4}$/.test(v)) return ws.close(4000, 'code');
  const ip = String(q.headers['x-forwarded-for'] || q.socket.remoteAddress).split(',')[0].trim();
  if ((ips.get(ip) || 0) >= MAX_IP) return ws.close(4003, 'ip');

  // partie privée : son code. Partie publique : la première qui a de la place.
  let cle = `${v}/${code}`;
  if (code === '') {
    let i = 1;
    while (salles.has(`${v}/*${i}`) && salles.get(`${v}/*${i}`).size >= MAX) i++;
    cle = `${v}/*${i}`;
  }
  let s = salles.get(cle);
  if (s && s.size >= MAX) { dire(ws, { t: 'plein' }); return ws.close(4001, 'plein'); }
  if (!s) {
    if (salles.size >= MAX_SALLES) { dire(ws, { t: 'plein' }); return ws.close(4001, 'plein'); }
    salles.set(cle, s = new Map());
  }
  ips.set(ip, (ips.get(ip) || 0) + 1);
  let id = 1; // le premier arrivé héberge
  if (s.size) do id = 2 + Math.floor(Math.random() * 2147483000); while (s.has(id));
  dire(ws, { t: 'ok', id, pairs: [...s.keys()] });
  for (const o of s.values()) dire(o, { t: '+', id });
  s.set(id, ws);
  ws.vivant = true;
  ws.on('pong', () => { ws.vivant = true; });

  let debut = Date.now(), msgs = 0, octets = 0;
  ws.on('message', (d, binaire) => {
    ws.vivant = true;
    const t = Date.now();
    if (t - debut > 5000) { debut = t; msgs = 0; octets = 0; }
    msgs++; octets += d.length;
    if (msgs > 6000 || octets > 3e6) return ws.close(4002, 'debit');
    if (!binaire || d.length < 5) return;
    const cible = d.readInt32LE(0), perissable = d[4] & 1;
    const p = Buffer.from(d);
    p.writeInt32LE(id, 0); // l'expéditeur est écrit par le serveur : impossible à falsifier
    for (const [k, o] of s) {
      if (k === id || (cible > 0 && k !== cible) || (cible < 0 && k === -cible)) continue;
      if (o.readyState !== 1 || (perissable && o.bufferedAmount > 32768)) continue;
      if (o.bufferedAmount > 4e6) { o.terminate(); continue; }
      o.send(p, { binary: true });
    }
  });
  ws.on('close', () => {
    ips.set(ip, ips.get(ip) - 1);
    if (ips.get(ip) <= 0) ips.delete(ip);
    if (s.get(id) !== ws) return;
    s.delete(id);
    if (id === 1) { // l'hôte part : la partie se ferme, les autres en rouvrent une
      if (salles.get(cle) === s) salles.delete(cle);
      for (const o of s.values()) o.close(4004, 'hote');
      s.clear();
      return;
    }
    for (const o of s.values()) dire(o, { t: '-', id });
    if (!s.size && salles.get(cle) === s) salles.delete(cle);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.vivant === false) { ws.terminate(); continue; }
    ws.vivant = false;
    ws.ping();
  }
}, 25000);

web.listen(process.env.PORT || 10000, '0.0.0.0', () => console.log('relais pret'));
