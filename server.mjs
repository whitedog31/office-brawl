// 오피스 난투 시안 서버 — 파일 보내기 + 같이 하기(접속한 사람끼리 위치 · 동작 주고받기)
// 실행: node server.mjs   (기본 0.0.0.0:8765 · PORT · HOST 환경 변수로 바꿀 수 있다)
// 외부 패키지 없이 Node 기본 모듈만 쓴다.
//   POST /mp/state   내 상태(위치 · 방향 · 동작 · 닉네임 · 옷)를 보낸다 — 브라우저가 0.1초마다
//   GET  /mp/events  모두의 상태와 맞은 기록을 0.1초마다 받는다(SSE: 서버가 브라우저로 계속 흘려 보내는 연결)
//   POST /mp/hit     누구를 때렸는지 보낸다 → 맞은 사람 화면에서 피해가 들어간다
//   POST /mp/chat    한 말을 보낸다(최대 60자) → 모두의 화면에 말풍선
//   POST /mp/event   기록할 일(npc = NPC 를 쓰러뜨림 · death = 내가 쓰러짐, by = 쓰러뜨린 사람)
//   POST /mp/give    코인 보내기(from → to, 한 번에 최대 100)
//   POST /mp/feedback 피드백 · 문의 한 건을 .feedback.jsonl 에 덧붙인다(최대 300자)
//   GET  /mp/info    다른 PC 가 들어올 주소(이 PC 의 사내망 주소)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import zlib from 'node:zlib';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8765;
const HOST = process.env.HOST || '0.0.0.0';
const STALE_MS = 4000;      // 이 시간 동안 소식이 없으면 나간 것으로 본다
const TICK_MS = 100;        // 모두에게 보내는 간격
const MAX_BODY = 2048;      // 상태 한 건 최대 크기(바이트)
const MAX_PLAYERS = 30;
const FEEDBACK_FILE = path.join(ROOT, '.feedback.jsonl'); // 숨김 파일이라 웹으로는 내려받을 수 없다
let feedbackCount = 0; const FEEDBACK_MAX = 500;        // 서버를 켠 동안 받는 최대 건수

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.tga': 'image/x-tga', '.hdr': 'application/octet-stream',
  '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.fbx': 'application/octet-stream', '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream',
};

const players = new Map(); // id → 상태
const clients = new Set(); // SSE 연결
const RAID_HP = [150, 240, 340, 460, 600, 800]; // 보스 직급별 체력(주니어 … 오너) — index.html 의 BOSS.tiers 와 같은 값
const raid = { on: false, i: 0, hp: 0, maxHp: 0, seq: 0, nextAt: 0, cleared: 0, by: '' };
const raidSpawn = () => { raid.maxHp = Math.round(RAID_HP[raid.i] * (1 + 0.6 * (Math.max(1, players.size) - 1))); raid.hp = raid.maxHp; raid.seq += 1; }; // 사람이 많을수록 체력이 는다(1명 늘 때마다 +60%)
let hits = [];            // 다음 전송 때 보낼 맞은 기록
let chats = [];           // 다음 전송 때 보낼 대화
let gives = [];           // 다음 전송 때 보낼 코인 보내기
let kills = [];           // 다음 전송 때 보낼 「누가 누구를 쓰러뜨림」
const stats = new Map();  // id → { nick, kills, deaths, npc } · 서버를 끌 때까지 남는다(나간 사람 기록 포함)
const statOf = (id) => { if (!stats.has(id)) stats.set(id, { id, nick: (players.get(id) || {}).nick || '손님', kills: 0, deaths: 0, npc: 0, quests: 0 }); return stats.get(id); };
const lanUrls = () => Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => `http://${a.address}:${PORT}/`);

const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);
const word = (v, re, max) => (typeof v === 'string' && v.length <= max && re.test(v) ? v : null);
// 브라우저가 보낸 값은 믿지 않는다: 모양 · 길이 · 범위를 확인하고, 아는 칸만 옮긴다
function clean(b) {
  const id = word(b.id, /^[a-z0-9]{6,16}$/, 16);
  const file = word(b.file, /^[A-Za-z0-9_]+$/, 40);
  const anim = word(b.anim, /^[A-Za-z0-9_]+$/, 48) || 'idle';
  if (!id || !file) return null;
  const nick = typeof b.nick === 'string' ? b.nick.replace(/[\u0000-\u001f]/g, '').slice(0, 48) || '손님' : '손님'; // 「부서 · 닉네임」(12 + 3 + 12)
  return {
    id, file, anim, nick,
    x: num(b.x, -50, 50), y: num(b.y, -5, 10), z: num(b.z, -50, 50), h: num(b.h, -100, 100),
    ts: num(b.ts, -3, 3), once: !!b.once, aseq: Math.floor(num(b.aseq, 0, 1e9)), hp: num(b.hp, 0, 200), ko: !!b.ko,
    wpn: word(b.wpn, /^[a-z]+$/, 10) || 'fist', armor: num(b.armor, 0, 100),
    team: word(b.team, /^(red|blue|duel|cheer)$/, 5) || '', // 팀전: 레드 / 블루 · 개인전은 빈 값
    org: word(b.org, /^[a-z]+$/, 10) || 'none', // 소속(피 색)
    coins: Math.floor(num(b.coins, 0, 9999999)), // 가진 코인(이름표 표시)
    sp: num(b.sp, 0, 1), gd: num(b.gd, 0, 1), // 기력 · 가드량 비율(이름표 막대)
    wear: word(b.wear, /^[a-z,]*$/, 80) || '', // 입은 악세서리 목록
    style: word(b.style, /^[a-z]+$/, 12) || 'boxing', // 격투 스타일(가드 자세)
  };
}
function cleanHit(b) {
  const from = word(b.from, /^[a-z0-9]{6,16}$/, 16); const to = word(b.to, /^[a-z0-9]{6,16}$/, 16);
  if (!from || !to || !players.has(from) || !players.has(to)) return null;
  return { from, to, dmg: Math.round(num(b.dmg, 0, 60)), dx: num(b.dx, -1, 1), dz: num(b.dz, -1, 1), kb: num(b.kb, 0, 2), kind: word(b.kind, /^[a-z]+$/, 12) || 'hit' };
}

function readBody(req, res, done) {
  let size = 0; const chunks = [];
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => { if (size <= MAX_BODY) done(Buffer.concat(chunks).toString('utf8')); });
}

function serveFile(req, res, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { res.writeHead(400).end(); return; }
  if (rel.endsWith('/')) rel += 'index.html';
  const full = path.join(ROOT, path.normalize(rel));
  // 폴더 밖 · 숨김 파일은 보내지 않는다
  if (!full.startsWith(ROOT + path.sep) || full.split(path.sep).some((s) => s.startsWith('.'))) { res.writeHead(403).end(); return; }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('없음'); return; }
    const ext = path.extname(full).toLowerCase();
    const isAsset = rel.startsWith('/assets/') || rel.startsWith('assets/');
    // 화면 파일은 고치면 새로고침만으로 새 판을 받는다(no-cache). 모델 · 동작(assets)은 바뀌지 않으니 하루 동안 다시 받지 않는다
    const head = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': isAsset ? 'public, max-age=86400' : 'no-cache', 'Last-Modified': st.mtime.toUTCString() };
    const since = Date.parse(req.headers['if-modified-since'] || '');
    if (since && Math.floor(st.mtimeMs / 1000) * 1000 <= since) { res.writeHead(304, head).end(); return; } // 안 바뀌었으면 본문을 보내지 않는다
    const zip = ['.html', '.js', '.mjs', '.json', '.css', '.glb', '.fbx'].includes(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || ''); // 글자 · 모델 파일은 압축해서 보낸다
    if (zip) { head['Content-Encoding'] = 'gzip'; head.Vary = 'Accept-Encoding'; } else head['Content-Length'] = st.size;
    res.writeHead(200, head);
    if (req.method === 'HEAD') { res.end(); return; }
    if (zip) fs.createReadStream(full).pipe(zlib.createGzip({ level: 6 })).pipe(res); else fs.createReadStream(full).pipe(res);
  });
}

// 회사망(사설 대역) · 이 PC 에서 온 접속만 받는다. 그 밖의 주소는 403 으로 거절한다
function allowed(addr = '') {
  if (process.env.ALLOW_ALL === '1') return true; // 외부 호스팅에 올릴 때만 켠다(기본값: 사설 대역만 받음)
  const a = addr.replace(/^::ffff:/, '');
  if (a === '127.0.0.1' || a === '::1') return true;
  const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false; // 사설 IPv4 가 아니면(공인 IPv6 포함) 거절
  const [x, y] = [Number(m[1]), Number(m[2])];
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
}
const server = http.createServer((req, res) => {
  if (!allowed(req.socket.remoteAddress)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('회사 네트워크에서만 접속할 수 있습니다'); return; }
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/mp/state' && req.method === 'POST') {
    readBody(req, res, (text) => {
      let s = null;
      try { s = clean(JSON.parse(text)); } catch { s = null; }
      if (!s) { res.writeHead(400).end(); return; }
      if (!players.has(s.id) && players.size >= MAX_PLAYERS) { res.writeHead(503).end(); return; }
      players.set(s.id, { ...s, at: Date.now() });
      statOf(s.id).nick = s.nick;
      res.writeHead(204).end();
    });
    return;
  }
  if (url.pathname === '/mp/hit' && req.method === 'POST') {
    readBody(req, res, (text) => {
      let h = null;
      try { h = cleanHit(JSON.parse(text)); } catch { h = null; }
      if (!h || hits.length > 200) { res.writeHead(400).end(); return; }
      hits.push(h);
      res.writeHead(204).end();
    });
    return;
  }
  if (url.pathname === '/mp/chat' && req.method === 'POST') {
    readBody(req, res, (text) => {
      let b = null;
      try { b = JSON.parse(text); } catch { b = null; }
      const from = b && word(b.from, /^[a-z0-9]{6,16}$/, 16);
      const say = b && typeof b.text === 'string' ? b.text.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) : '';
      if (!from || !players.has(from) || !say || chats.length > 50) { res.writeHead(400).end(); return; }
      chats.push({ from, text: say });
      res.writeHead(204).end();
    });
    return;
  }
  if (url.pathname === '/mp/feedback' && req.method === 'POST') {
    readBody(req, res, (text) => {
      let b = null;
      try { b = JSON.parse(text); } catch { b = null; }
      const clean1 = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max) : '');
      const body = b ? clean1(b.text, 300) : ''; const nick = b ? clean1(b.nick, 28) : '';
      if (!body || feedbackCount >= FEEDBACK_MAX) { res.writeHead(400).end(); return; }
      feedbackCount += 1;
      fs.appendFile(FEEDBACK_FILE, JSON.stringify({ at: new Date().toISOString(), nick: nick || '손님', text: body }) + '\n', (err) => { res.writeHead(err ? 500 : 204).end(); });
    });
    return;
  }
  if (url.pathname === '/mp/give' && req.method === 'POST') {
    readBody(req, res, (text) => {
      let b = null;
      try { b = JSON.parse(text); } catch { b = null; }
      const from = b && word(b.from, /^[a-z0-9]{6,16}$/, 16); const to = b && word(b.to, /^[a-z0-9]{6,16}$/, 16);
      const amount = b ? Math.floor(num(b.amount, 0, 100)) : 0;
      if (!from || !to || from === to || !players.has(from) || !players.has(to) || amount <= 0 || gives.length > 100) { res.writeHead(400).end(); return; }
      gives.push({ from, to, amount });
      res.writeHead(204).end();
    });
    return;
  }
  if (url.pathname === '/mp/raid' && req.method === 'POST') { // 같이 하는 보스 레이드: 서버가 직급 · 체력을 들고 모두에게 알린다
    readBody(req, res, (text) => {
      let b = null;
      try { b = JSON.parse(text); } catch { b = null; }
      const id = b && word(b.id, /^[a-z0-9]{6,16}$/, 16); const now = Date.now();
      if (!id || !players.has(id)) { res.writeHead(400).end(); return; }
      if (b.type === 'start') { if (!raid.on) { raid.on = true; raid.i = 0; raid.by = id; raid.nextAt = now + 3000; raidSpawn(); } }
      else if (b.type === 'dmg') { if (raid.on && b.seq === raid.seq && now >= raid.nextAt) { raid.hp -= num(b.n, 0, 400); if (raid.hp <= 0) { raid.i += 1; if (raid.i >= RAID_HP.length) { raid.on = false; raid.i = 0; raid.cleared += 1; raid.seq += 1; } else { raid.nextAt = now + 5000; raidSpawn(); } } } }
      else if (b.type === 'stop') { if (raid.on && raid.by === id) { raid.on = false; raid.seq += 1; } }
      else { res.writeHead(400).end(); return; }
      res.writeHead(204).end();
    });
    return;
  }
  if (url.pathname === '/mp/event' && req.method === 'POST') {
    readBody(req, res, (text) => {
      let b = null;
      try { b = JSON.parse(text); } catch { b = null; }
      const id = b && word(b.id, /^[a-z0-9]{6,16}$/, 16);
      if (!id || !players.has(id) || stats.size > 500) { res.writeHead(400).end(); return; }
      if (b.type === 'npc') statOf(id).npc += 1;
      else if (b.type === 'quest') statOf(id).quests += 1;
      else if (b.type === 'death') {
        statOf(id).deaths += 1;
        const by = word(b.by, /^[a-z0-9]{6,16}$/, 16);
        if (by && by !== id && players.has(by)) { statOf(by).kills += 1; kills.push({ by, victim: id }); }
      } else { res.writeHead(400).end(); return; }
      res.writeHead(204).end();
    });
    return;
  }
  if (url.pathname === '/mp/info' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }).end(JSON.stringify({ urls: lanUrls(), teams: [...players.values()].reduce((n, pl) => { if (n[pl.team] !== undefined) n[pl.team] += 1; return n; }, { red: 0, blue: 0, duel: 0, cheer: 0 }) }));
    return;
  }
  if (url.pathname === '/mp/events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') { serveFile(req, res, url.pathname); return; }
  res.writeHead(405).end();
});

setInterval(() => {
  const now = Date.now();
  players.forEach((p, id) => { if (now - p.at > STALE_MS) players.delete(id); });
  const list = [...players.values()].map(({ at, ...p }) => p);
  if (raid.on && !players.size) raid.on = false;
  const msg = `data: ${JSON.stringify({ players: list, hits, chats, kills, gives, stats: [...stats.values()].slice(-60), raid: { on: raid.on, i: raid.i, hp: Math.max(0, Math.round(raid.hp)), maxHp: raid.maxHp, seq: raid.seq, wait: Math.max(0, raid.nextAt - now), cleared: raid.cleared } })}\n\n`;
  hits = []; chats = []; kills = []; gives = [];
  clients.forEach((c) => c.write(msg));
}, TICK_MS);

server.listen(PORT, HOST, () => console.log(`오피스 난투 서버: http://${HOST}:${PORT}/ (같이 하기 켜짐) · 사내망 주소: ${lanUrls().join(' ')}`));
