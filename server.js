const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const MAX_SESSION_MS = 15 * 60 * 1000; // 15 minutes max per hold
const HEARTBEAT_WINDOW_MS = 6000;

const COUNTRIES = {
OM:['عُمان','Oman','🇴🇲'],SA:['السعودية','Saudi Arabia','🇸🇦'],AE:['الإمارات','UAE','🇦🇪'],QA:['قطر','Qatar','🇶🇦'],
KW:['الكويت','Kuwait','🇰🇼'],BH:['البحرين','Bahrain','🇧🇭'],YE:['اليمن','Yemen','🇾🇪'],IQ:['العراق','Iraq','🇮🇶'],
EG:['مصر','Egypt','🇪🇬'],JO:['الأردن','Jordan','🇯🇴'],PS:['فلسطين','Palestine','🇵🇸'],LB:['لبنان','Lebanon','🇱🇧'],
SY:['سوريا','Syria','🇸🇾'],MA:['المغرب','Morocco','🇲🇦'],DZ:['الجزائر','Algeria','🇩🇿'],TN:['تونس','Tunisia','🇹🇳'],
LY:['ليبيا','Libya','🇱🇾'],SD:['السودان','Sudan','🇸🇩'],US:['أمريكا','USA','🇺🇸'],GB:['بريطانيا','UK','🇬🇧'],
FR:['فرنسا','France','🇫🇷'],DE:['ألمانيا','Germany','🇩🇪'],ES:['إسبانيا','Spain','🇪🇸'],IT:['إيطاليا','Italy','🇮🇹'],
TR:['تركيا','Türkiye','🇹🇷'],IN:['الهند','India','🇮🇳'],PK:['باكستان','Pakistan','🇵🇰'],BD:['بنغلاديش','Bangladesh','🇧🇩'],
ID:['إندونيسيا','Indonesia','🇮🇩'],MY:['ماليزيا','Malaysia','🇲🇾'],JP:['اليابان','Japan','🇯🇵'],KR:['كوريا','Korea','🇰🇷'],
CN:['الصين','China','🇨🇳'],RU:['روسيا','Russia','🇷🇺'],BR:['البرازيل','Brazil','🇧🇷'],MX:['المكسيك','Mexico','🇲🇽'],
CA:['كندا','Canada','🇨🇦'],AU:['أستراليا','Australia','🇦🇺'],NG:['نيجيريا','Nigeria','🇳🇬'],ZA:['جنوب أفريقيا','South Africa','🇿🇦'],
XX:['العالم','World','🌍']};
let visits = 0;
let totalAttempts = 0;
const sessions = new Map(); // token -> {start,lastBeat,name,country,flag,playerId}
const attempts = []; // {name,country,flag,ms,at}

function clean(s, max) {
  return String(s || '').replace(/[<>"'`]/g, '').trim().slice(0, max);
}
function holdingNow() {
  const now = Date.now();
  let n = 0;
  for (const [tok, s] of sessions) {
    if (now - s.start > MAX_SESSION_MS + 60000) { sessions.delete(tok); continue; }
    if (now - s.lastBeat < HEARTBEAT_WINDOW_MS) n++;
  }
  return n;
}
function topAttempts() {
  return [...attempts].sort((a, b) => b.ms - a.ms).slice(0, 10);
}
function countryBoard() {
  const best = new Map();
  for (const a of attempts) {
    const cur = best.get(a.code);
    if (!cur || a.ms > cur.ms) best.set(a.code, a);
  }
  return [...best.values()].sort((a, b) => b.ms - a.ms).slice(0, 10)
    .map(a => ({ code:a.code, countryAr:a.countryAr, countryEn:a.countryEn, flag: a.flag, ms: a.ms, name: a.name }));
}
function state() {
  const top = topAttempts();
  return {
    champion: top[0] || null,
    top,
    countries: countryBoard(),
    holdingNow: holdingNow(),
    totalAttempts,
    maxSessionMs: MAX_SESSION_MS
  };
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/' || p === '/index.html') {
    visits++;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
  }
  if (p === '/og.jpg') {
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'og.jpg')));
  }
  if (p === '/api/state') return sendJson(res, 200, state());

  if (p === '/api/start' && req.method === 'POST') {
    const b = await readBody(req);
    const name = clean(b.name, 24) || 'مجهول';
    const code = COUNTRIES[b.code] ? b.code : 'XX';
    const [countryAr, countryEn, flag] = COUNTRIES[code];
    const token = crypto.randomBytes(18).toString('hex');
    const now = Date.now();
    sessions.set(token, { start: now, lastBeat: now, maxGap: 0, name, code, countryAr, countryEn, flag, playerId: clean(b.playerId, 40) });
    return sendJson(res, 200, { token, startedAt: now, maxSessionMs: MAX_SESSION_MS });
  }
  if (p === '/api/heartbeat' && req.method === 'POST') {
    const b = await readBody(req);
    const s = sessions.get(b.token);
    if (!s) return sendJson(res, 404, { error: 'no_session' });
    const now = Date.now();
    s.maxGap = Math.max(s.maxGap, now - s.lastBeat);
    s.lastBeat = now;
    return sendJson(res, 200, { ok: true, holdingNow: holdingNow() });
  }
  if (p === '/api/finish' && req.method === 'POST') {
    const b = await readBody(req);
    const s = sessions.get(b.token);
    if (!s) return sendJson(res, 404, { error: 'no_session' });
    sessions.delete(b.token); // one-time use
    const now = Date.now();
    const ms = now - s.start; // server-measured
    if (ms > MAX_SESSION_MS) return sendJson(res, 400, { error: 'too_long', maxSessionMs: MAX_SESSION_MS });
    // anti-cheat: heartbeats must arrive regularly while holding
    if (now - s.lastBeat > 7000 || s.maxGap > 7000) return sendJson(res, 400, { error: 'heartbeat_gap' });
    const attempt = { name: s.name, code: s.code, countryAr: s.countryAr, countryEn: s.countryEn, flag: s.flag, ms, at: now };
    attempts.push(attempt);
    if (attempts.length > 300) { attempts.sort((a,b)=>b.ms-a.ms); attempts.length = 200; }
    totalAttempts++;
    const top = topAttempts();
    const rank = top.indexOf(attempt) + 1 || null;
    const champion = top[0] || null;
    return sendJson(res, 200, {
      ms, rank: rank || null,
      isChampion: champion === attempt,
      champion,
      diffMs: champion && champion !== attempt ? champion.ms - ms : 0,
      state: state()
    });
  }
  if (p === '/admin' || p === '/api/admin/stats') {
    if (!ADMIN_KEY || url.searchParams.get('key') !== ADMIN_KEY) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const stats = { visits, totalAttempts, holdingNow: holdingNow(), champion: topAttempts()[0] || null, attemptsStored: attempts.length };
    if (p === '/api/admin/stats') return sendJson(res, 200, stats);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>إحصائيات آخر واحد ماسك الزر</title>
<body style="font-family:sans-serif;background:#0b0618;color:#fff;padding:24px">
<h1>🔴 آخر واحد ماسك الزر — الإحصائيات</h1>
<p>الزيارات: ${stats.visits}</p><p>المحاولات: ${stats.totalAttempts}</p>
<p>الماسكين الحين: ${stats.holdingNow}</p>
<p>البطل: ${stats.champion ? `${stats.champion.flag} ${stats.champion.name} — ${(stats.champion.ms/1000).toFixed(2)} ثانية` : 'لا أحد بعد'}</p>
<script>setTimeout(()=>location.reload(),15000)</script></body></html>`);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, () => console.log('al-zir listening on', PORT));
