// Mirror & Moth — a spot-the-difference atelier.
//
// Five hand-drawn (in code) paintings hang in pairs. Each pair is the same
// scene rendered twice by the same painter function; the right-hand copy
// carries a handful of quiet alterations. Click a difference on either
// painting to pin it. Wrong guesses burn candle-time, hints cost score,
// and a clean streak multiplies every find.
//
// Everything is drawn with canvas paths — no images, no fonts, no network.
// Sound is synthesized with WebAudio. Keyboard: arrows move the brass
// pointer, Enter pins, H hints, P pauses, M mutes, 1-5 pick a painting.

const W = 1280, H = 720;
const PANEL_W = 596, PANEL_H = 512;
const LEFT = { x: 28, y: 96 }, RIGHT = { x: 656, y: 96 };
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
let seed = Number(params.get('seed') || 7) >>> 0;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }

// ---------- tiny drawing helpers (panel-local coordinates) ----------
function rr(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
function circ(c, x, y, r, fill) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); if (fill) { c.fillStyle = fill; c.fill(); } }
function ell(c, x, y, rx, ry, fill, rot = 0) {
  c.beginPath(); c.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  if (fill) { c.fillStyle = fill; c.fill(); }
}
function poly(c, pts, fill) {
  c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  c.closePath(); if (fill) { c.fillStyle = fill; c.fill(); }
}
function line(c, x1, y1, x2, y2, stroke, width = 2) {
  c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2);
  c.strokeStyle = stroke; c.lineWidth = width; c.lineCap = 'round'; c.stroke();
}
function grad(c, x0, y0, x1, y1, stops) {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  for (const [o, col] of stops) g.addColorStop(o, col);
  return g;
}
function text(c, s, x, y, size, fill, align = 'left', weight = 600, font = 'Georgia, "Times New Roman", serif') {
  c.font = `${weight} ${size}px ${font}`;
  c.textAlign = align; c.textBaseline = 'middle';
  c.fillStyle = fill; c.fillText(s, x, y);
}
// Deterministic scatter so both panels share identical texture.
function scatter(c, n, x0, y0, x1, y1, fn, salt = 0) {
  let s = (1234567 + salt * 99991) >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < n; i++) fn(x0 + next() * (x1 - x0), y0 + next() * (y1 - y0), next(), i);
}

// ---------- synthesized sound ----------
let audio = null, muted = false;
function ensureAudio() {
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; } }
  if (audio && audio.state === 'suspended') audio.resume();
}
function tone(freq, dur = 0.16, type = 'sine', gain = 0.12, when = 0, slide = 0) {
  if (!audio || muted) return;
  const t0 = audio.currentTime + when;
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(audio.destination);
  o.start(t0); o.stop(t0 + dur + 0.05);
}
const sfx = {
  found(streak) { tone(660 + streak * 60, 0.22, 'sine', 0.14); tone(990 + streak * 60, 0.3, 'sine', 0.1, 0.07); },
  wrong() { tone(160, 0.25, 'triangle', 0.14, 0, -70); },
  hint() { tone(1180, 0.35, 'sine', 0.08); tone(1560, 0.4, 'sine', 0.06, 0.1); },
  win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.45, 'sine', 0.12, i * 0.13)); },
  lose() { [392, 330, 262].forEach((f, i) => tone(f, 0.5, 'triangle', 0.11, i * 0.18)); },
  click() { tone(840, 0.07, 'sine', 0.06); },
};

// ---------- game state ----------
const LEVELS = []; // filled by the scene painters below
const game = {
  screen: 'title', // title | play | paused | clear | over | gallery
  level: 0,
  found: new Set(),
  score: 0, levelScore: 0, totalScore: 0,
  timeLeft: 0, hintsLeft: 3, mistakes: 0, streak: 0, bestStreak: 0,
  stars: [0, 0, 0, 0, 0], unlocked: 1,
  marks: [],        // transient wrong-click crosses {panel,x,y,until}
  rings: [],        // fresh-find ripples {x,y,at}
  hintPulse: null,  // {x,y,until}
  shake: 0, flash: null, message: '', messageUntil: 0,
  pointer: { x: W / 2, y: H / 2, down: false },
  startedAt: 0, lastTick: performance.now(), elapsed: 0,
};
try {
  const saved = JSON.parse(localStorage.getItem('mirror-moth') || 'null');
  if (saved) { game.stars = saved.stars || game.stars; game.unlocked = saved.unlocked || 1; game.totalScore = saved.totalScore || 0; }
} catch { /* private mode */ }
function save() {
  try { localStorage.setItem('mirror-moth', JSON.stringify({ stars: game.stars, unlocked: game.unlocked, totalScore: game.totalScore })); } catch { /* ignore */ }
}
function announce(s) { statusEl.textContent = s; }
function say(s, secs = 2.6) { game.message = s; game.messageUntil = performance.now() + secs * 1000; announce(s); }

function startLevel(i) {
  game.level = i;
  game.found = new Set();
  game.levelScore = 0;
  game.timeLeft = LEVELS[i].time;
  game.hintsLeft = 3;
  game.mistakes = 0;
  game.streak = 0;
  game.marks = []; game.rings = []; game.hintPulse = null;
  game.screen = 'play';
  game.startedAt = performance.now();
  say(`${LEVELS[i].name} — find ${LEVELS[i].diffs.length} differences.`, 3);
}
function remaining() { return LEVELS[game.level].diffs.length - game.found.size; }

function pinAt(px, py) {
  if (game.screen !== 'play') return;
  const panels = [LEFT, RIGHT];
  for (let p = 0; p < 2; p++) {
    const lx = px - panels[p].x, ly = py - panels[p].y;
    if (lx < 0 || ly < 0 || lx > PANEL_W || ly > PANEL_H) continue;
    const diffs = LEVELS[game.level].diffs;
    let best = -1, bestD = 1e9;
    diffs.forEach((d, i) => {
      if (game.found.has(i)) return;
      const dist = Math.hypot(lx - d.x, ly - d.y);
      if (dist < d.r && dist < bestD) { best = i; bestD = dist; }
    });
    if (best >= 0) {
      game.found.add(best);
      game.streak++; game.bestStreak = Math.max(game.bestStreak, game.streak);
      const pts = 100 + Math.min(200, (game.streak - 1) * 40);
      game.levelScore += pts; game.score += pts;
      game.rings.push({ x: diffs[best].x, y: diffs[best].y, at: performance.now() });
      sfx.found(game.streak);
      say(`Pinned: ${diffs[best].label}  +${pts}${game.streak > 1 ? `  (streak ×${game.streak})` : ''} — ${remaining()} to go.`);
      if (remaining() === 0) finishLevel(true);
    } else {
      game.mistakes++; game.streak = 0;
      game.timeLeft = Math.max(0, game.timeLeft - 5);
      game.shake = performance.now();
      game.marks.push({ panel: p, x: lx, y: ly, until: performance.now() + 900 });
      sfx.wrong();
      say('Not a difference — the candle gutters. −5 seconds.');
      if (game.timeLeft <= 0) finishLevel(false);
    }
    return;
  }
}
function useHint() {
  if (game.screen !== 'play' || game.hintsLeft <= 0) return;
  const left = LEVELS[game.level].diffs.map((d, i) => [d, i]).filter(([, i]) => !game.found.has(i));
  if (!left.length) return;
  const [d] = left[Math.floor(rnd() * left.length)];
  game.hintsLeft--;
  game.levelScore = Math.max(0, game.levelScore - 150);
  game.score = Math.max(0, game.score - 150);
  game.hintPulse = { x: d.x, y: d.y, until: performance.now() + 2600 };
  sfx.hint();
  say(`The moth circles somewhere ${d.y < PANEL_H / 2 ? 'high' : 'low'} and ${d.x < PANEL_W / 2 ? 'to the left' : 'to the right'}. −150.`);
}
function finishLevel(won) {
  if (won) {
    const timeBonus = Math.round(game.timeLeft) * 5;
    game.levelScore += timeBonus; game.score += timeBonus;
    const lv = LEVELS[game.level];
    const stars = game.mistakes === 0 && game.hintsLeft === 3 ? 3 : (game.mistakes <= 3 ? 2 : 1);
    game.stars[game.level] = Math.max(game.stars[game.level], stars);
    game.unlocked = Math.min(LEVELS.length, Math.max(game.unlocked, game.level + 2));
    game.totalScore = Math.max(game.totalScore, game.score);
    save();
    game.screen = 'clear';
    sfx.win();
    say(`${lv.name} restored. Time bonus +${timeBonus}.`);
  } else {
    game.screen = 'over';
    sfx.lose();
    say('The candle died with differences still hiding.');
  }
}

// ---------- scene 1: Harbor Dawn ----------
function paintHarbor(c, t, alt) {
  c.fillStyle = grad(c, 0, 0, 0, PANEL_H, [[0, '#2b3a67'], [0.45, '#c96f4a'], [0.62, '#f2b880'], [0.63, '#31556e'], [1, '#16283d']]);
  c.fillRect(0, 0, PANEL_W, PANEL_H);
  // distant headland
  poly(c, [[0, 322], [150, 268], [300, 308], [460, 276], [596, 318], [596, 340], [0, 340]], '#3d4a6b');
  // sun + halo (difference: halo ring)
  if (!alt) { c.beginPath(); c.arc(470, 112, 54, 0, Math.PI * 2); c.strokeStyle = 'rgba(255,214,150,0.75)'; c.lineWidth = 5; c.stroke(); }
  circ(c, 470, 112, 38, '#ffd98f');
  circ(c, 470, 112, 30, '#ffe9b8');
  // clouds drifting (identical in both panels)
  const drift = (t * 6) % 700 - 60;
  c.fillStyle = 'rgba(255,220,190,0.5)';
  for (const [cx, cy, s] of [[120, 70, 1], [330, 52, 0.8], [540, 170, 0.7]]) {
    const x = ((cx + drift * s) % 700) - 50;
    ell(c, x, cy, 52 * s, 15 * s, 'rgba(255,220,190,0.45)');
    ell(c, x + 34 * s, cy + 6 * s, 38 * s, 12 * s, 'rgba(255,220,190,0.4)');
  }
  // gulls (difference: the middle gull)
  const gull = (x, y, s) => {
    c.beginPath(); c.arc(x - 13 * s, y, 13 * s, Math.PI * 1.15, Math.PI * 1.95);
    c.arc(x + 13 * s, y, 13 * s, Math.PI * 1.05, Math.PI * 1.85);
    c.strokeStyle = '#22304d'; c.lineWidth = 3 * s; c.stroke();
  };
  gull(215, 96, 1); gull(392, 140, 0.8);
  if (!alt) gull(302, 84, 1.1);
  // sea sparkle
  scatter(c, 90, 10, 345, 586, 500, (x, y, r) => {
    const tw = 0.35 + 0.4 * Math.abs(Math.sin(t * 1.6 + x * 0.05));
    line(c, x, y, x + 12 + r * 22, y, `rgba(255,205,150,${tw * (y > 380 && x > 380 ? 1 : 0.45)})`, 2);
  }, 11);
  // lighthouse on rocks
  poly(c, [[38, 392], [88, 348], [150, 348], [196, 392], [186, 420], [52, 420]], '#4a4238');
  poly(c, [[52, 392], [96, 356], [140, 356], [178, 392]], '#5d5244');
  const towerX = 92, towerW = 52;
  for (let i = 0; i < 5; i++) {
    const y = 196 + i * 32, w = towerW - i * -2;
    // difference: the third stripe turns teal
    const col = i % 2 === 0 ? '#e8e0cf' : (alt && i === 3 ? '#2e8b8b' : '#c1443c');
    c.fillStyle = col;
    c.fillRect(towerX + i * 1.5, y, w - i * 3, 32);
  }
  c.fillStyle = '#2c2c38'; c.fillRect(towerX - 6, 182, towerW + 12, 14);
  circ(c, towerX + towerW / 2, 168, 17, '#ffd76e');
  c.strokeStyle = '#2c2c38'; c.lineWidth = 4; c.strokeRect(towerX + 8, 150, towerW - 16, 34);
  poly(c, [[towerX + 2, 150], [towerX + towerW / 2, 124], [towerX + towerW - 2, 150]], '#8c2f39');
  // lamp beam sweeping (same in both)
  const beamA = Math.sin(t * 0.5) * 0.35;
  c.save(); c.translate(towerX + towerW / 2, 168); c.rotate(beamA);
  const bg = grad(c, 0, 0, 330, 0, [[0, 'rgba(255,231,160,0.5)'], [1, 'rgba(255,231,160,0)']]);
  poly(c, [[0, -7], [330, -46], [330, 46], [0, 7]], bg);
  c.restore();
  // door + window
  rr(c, towerX + 18, 322, 18, 34, 8); c.fillStyle = '#3a2c22'; c.fill();
  circ(c, towerX + 27, 300, 6, '#ffe9a8');
  // fishing boat (difference: red stripe on the sail)
  const bob = Math.sin(t * 1.3) * 3;
  c.save(); c.translate(330, 404 + bob); c.rotate(Math.sin(t * 1.3) * 0.02);
  poly(c, [[-72, 26], [72, 26], [48, 54], [-46, 54]], '#6e3b2a');
  c.fillStyle = '#8a4f36'; c.fillRect(-72, 18, 144, 10);
  line(c, 0, 20, 0, -96, '#3a2c22', 5);
  poly(c, [[4, -94], [4, 12], [58, 12]], '#f4ead2');
  poly(c, [[-4, -84], [-4, 12], [-44, 12]], '#e6d7b8');
  if (alt) poly(c, [[4, -52], [4, -34], [34, -34], [24, -52]], '#c1443c');
  circ(c, -30, 38, 7, '#f2b880'); circ(c, 18, 38, 7, '#f2b880');
  c.restore();
  ell(c, 330, 466, 84, 8, 'rgba(10,20,35,0.35)');
  // small rowboat left
  poly(c, [[196, 452], [262, 452], [246, 472], [210, 472]], '#4f6152');
  line(c, 228, 452, 252, 430, '#3a2c22', 4);
  // dock right with crates (difference: top crate becomes a barrel)
  c.fillStyle = '#5a4230'; c.fillRect(438, 442, 158, 12);
  for (let i = 0; i < 5; i++) c.fillRect(448 + i * 32, 454, 9, 44);
  const crate = (x, y, s) => {
    c.fillStyle = '#9a6b3f'; c.fillRect(x, y, s, s);
    c.strokeStyle = '#6e4a28'; c.lineWidth = 3; c.strokeRect(x + 2, y + 2, s - 4, s - 4);
    line(c, x, y, x + s, y + s, '#6e4a28', 3); line(c, x + s, y, x, y + s, '#6e4a28', 3);
  };
  crate(486, 398, 44); crate(534, 398, 44);
  if (!alt) crate(510, 356, 42);
  else {
    ell(c, 531, 362, 20, 7, '#a9713f');
    c.fillStyle = '#8a5a30'; c.fillRect(511, 362, 40, 36);
    ell(c, 531, 398, 20, 6, '#6e4a28');
    line(c, 511, 374, 551, 374, '#3c3c46', 4); line(c, 511, 388, 551, 388, '#3c3c46', 4);
  }
  // lantern pole + string (difference: lantern colour)
  line(c, 212, 442, 212, 292, '#3a2c22', 6);
  c.beginPath(); c.moveTo(212, 296); c.quadraticCurveTo(330, 336, 448, 300);
  c.strokeStyle = 'rgba(30,25,40,0.8)'; c.lineWidth = 2.5; c.stroke();
  const lantern = (x, y, col) => {
    circ(c, x, y, 15, 'rgba(255,205,120,0.25)');
    rr(c, x - 9, y - 12, 18, 24, 7); c.fillStyle = col; c.fill();
    c.fillStyle = '#3a2c22'; c.fillRect(x - 6, y - 16, 12, 5);
  };
  lantern(212, 306, alt ? '#3fae8a' : '#ffb84d');
  lantern(330, 326, '#ff8a5c');
  lantern(448, 312, '#ffd76e');
  // buoy (difference: missing)
  if (!alt) {
    const by = 452 + Math.sin(t * 1.8) * 3;
    poly(c, [[418, by], [442, by], [436, by + 22], [424, by + 22]], '#c1443c');
    c.fillStyle = '#f4ead2'; c.fillRect(421, by + 7, 18, 7);
    circ(c, 430, by - 6, 5, '#ffd76e');
  }
  // harbour houses silhouette
  c.fillStyle = '#2e3a55';
  c.fillRect(500, 286, 44, 40); poly(c, [[496, 288], [522, 266], [548, 288]], '#24304a');
  c.fillRect(548, 296, 40, 30); poly(c, [[544, 298], [568, 278], [592, 298]], '#24304a');
  for (const [x, y] of [[512, 300], [528, 312], [560, 308]]) c.fillRect(x, y, 7, 9), c.fillStyle = '#ffd76e', c.fillRect(x, y, 7, 9), c.fillStyle = '#2e3a55';
}

// ---------- scene 2: Night Market ----------
function paintMarket(c, t, alt) {
  c.fillStyle = grad(c, 0, 0, 0, PANEL_H, [[0, '#141b3d'], [0.55, '#2a2350'], [0.78, '#3a2a52'], [1, '#241a38']]);
  c.fillRect(0, 0, PANEL_W, PANEL_H);
  scatter(c, 110, 0, 0, 596, 300, (x, y, r) => {
    const tw = 0.3 + 0.7 * Math.abs(Math.sin(t * 1.4 + x));
    circ(c, x, y, r * 1.7 + 0.5, `rgba(255,244,214,${0.75 * tw})`);
  }, 23);
  // moon (difference: full vs crescent)
  circ(c, 516, 72, 30, '#f6ead0');
  if (!alt) circ(c, 530, 62, 26, '#1a2148');
  else { circ(c, 506, 64, 5, '#e3d3ae'); circ(c, 526, 84, 4, '#e3d3ae'); }
  // rooftops
  poly(c, [[0, 210], [90, 160], [190, 210], [190, 512], [0, 512]], '#1d1836');
  poly(c, [[420, 512], [420, 230], [510, 186], [596, 230], [596, 512]], '#1d1836');
  for (const [x, y] of [[40, 250], [96, 300], [52, 360], [470, 280], [530, 330], [486, 390]]) {
    c.fillStyle = 'rgba(255,196,110,0.9)'; c.fillRect(x, y, 16, 22);
    line(c, x + 8, y, x + 8, y + 22, '#1d1836', 2);
  }
  // string lights (difference: one bulb missing)
  c.beginPath(); c.moveTo(16, 96); c.quadraticCurveTo(298, 168, 580, 92);
  c.strokeStyle = 'rgba(12,10,26,0.9)'; c.lineWidth = 3; c.stroke();
  const bulbCols = ['#ffb84d', '#ff8a5c', '#ffd76e', '#7fd8c9', '#ff9db0'];
  for (let i = 0; i < 11; i++) {
    const u = i / 10, x = 16 + u * 564, y = 96 + Math.sin(u * Math.PI) * 38 - u * 4;
    if (alt && i === 5) continue;
    line(c, x, y, x, y + 10, '#0c0a1a', 2);
    circ(c, x, y + 17, 12, 'rgba(255,205,120,0.22)');
    circ(c, x, y + 17, 6.5, bulbCols[i % 5]);
  }
  // stall posts + canopy (difference: one stripe turns violet)
  c.fillStyle = '#4a3226'; c.fillRect(120, 208, 12, 252); c.fillRect(452, 208, 12, 252);
  for (let i = 0; i < 8; i++) {
    const x = 96 + i * 50;
    const col = i % 2 === 0 ? '#c1443c' : (alt && i === 3 ? '#7a4fa3' : '#f0e2c4');
    poly(c, [[x, 208], [x + 26, 158], [x + 52, 208]], col);
  }
  c.fillStyle = '#8c2f39'; c.fillRect(96, 204, 400, 10);
  // hanging lanterns (difference: left lantern colour)
  const hang = (x, col, big = 1) => {
    line(c, x, 214, x, 232, '#0c0a1a', 2.5);
    circ(c, x, 254 * big, 34 * big, 'rgba(255,190,100,0.20)');
    ell(c, x, 254, 21 * big, 24 * big, col);
    c.strokeStyle = 'rgba(90,40,30,0.55)'; c.lineWidth = 2;
    for (const dx of [-12, 0, 12]) { c.beginPath(); c.ellipse(x, 254, Math.abs(dx) + 3, 24 * big, 0, 0, Math.PI * 2); c.stroke(); }
    c.fillStyle = '#3a2c22'; c.fillRect(x - 8, 228, 16, 6); c.fillRect(x - 8, 274, 16, 6);
    line(c, x, 280, x, 296, '#c1443c', 3);
  };
  hang(168, alt ? '#2e8b8b' : '#ff9a3d');
  hang(292, '#e4572e', 1.12);
  hang(416, '#ffb84d');
  // sign board (difference: star vs crescent emblem)
  rr(c, 470, 150, 62, 84, 8); c.fillStyle = '#5a3a26'; c.fill();
  c.strokeStyle = '#d9a441'; c.lineWidth = 3; rr(c, 476, 156, 50, 72, 6); c.stroke();
  if (!alt) {
    c.save(); c.translate(501, 192); c.fillStyle = '#ffd76e'; c.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 9 : 21; c[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
    c.closePath(); c.fill(); c.restore();
  } else { circ(c, 501, 192, 19, '#ffd76e'); circ(c, 510, 186, 16, '#5a3a26'); }
  // counter
  c.fillStyle = '#6e4a2f'; c.fillRect(110, 392, 372, 16);
  c.fillStyle = '#54382a'; c.fillRect(122, 408, 348, 66);
  for (let i = 0; i < 6; i++) line(c, 150 + i * 58, 412, 150 + i * 58, 470, 'rgba(0,0,0,0.25)', 3);
  // jars, bowls, teapot (difference: teapot colour)
  const jar = (x, col) => { rr(c, x - 14, 356, 28, 36, 7); c.fillStyle = col; c.fill(); c.fillStyle = '#3a2c22'; c.fillRect(x - 10, 348, 20, 9); };
  jar(168, '#7fb069'); jar(214, '#e0a458'); jar(420, '#b56576');
  const bowl = (x, col) => { c.beginPath(); c.arc(x, 386, 20, 0, Math.PI); c.fillStyle = col; c.fill(); ell(c, x, 386, 20, 5, '#f4ead2'); };
  bowl(262, '#355070'); bowl(368, '#6d597a');
  c.save(); c.translate(316, 368);
  ell(c, 0, 8, 30, 21, alt ? '#c1443c' : '#2e8b8b');
  poly(c, [[26, 0], [48, -12], [30, 12]], alt ? '#c1443c' : '#2e8b8b');
  c.beginPath(); c.arc(-30, 4, 13, Math.PI * 0.5, Math.PI * 1.6); c.strokeStyle = alt ? '#c1443c' : '#2e8b8b'; c.lineWidth = 6; c.stroke();
  circ(c, 0, -14, 6, '#3a2c22');
  c.restore();
  // steam curls (same both)
  c.strokeStyle = 'rgba(240,240,255,0.55)'; c.lineWidth = 3;
  for (const sx of [262, 316, 368]) {
    c.beginPath();
    for (let i = 0; i <= 20; i++) { const u = i / 20; const x = sx + Math.sin(u * 6 + t * 2.2) * 6, y = 372 - u * 44; i ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.stroke();
  }
  // stools (difference: left stool missing)
  const stool = (x) => { c.fillStyle = '#8a5a30'; c.fillRect(x - 24, 452, 48, 9); c.fillRect(x - 19, 461, 8, 34); c.fillRect(x + 11, 461, 8, 34); };
  if (!alt) stool(186);
  stool(300); stool(408);
  // cat on the counter end (difference: eyes open vs asleep)
  c.save(); c.translate(468, 372);
  ell(c, 0, 8, 26, 15, '#2c2c38');
  circ(c, -20, -4, 14, '#2c2c38');
  poly(c, [[-32, -14], [-28, -28], [-20, -16]], '#2c2c38');
  poly(c, [[-16, -16], [-10, -28], [-6, -14]], '#2c2c38');
  c.beginPath(); c.arc(24, 2, 16, -0.4, 2.2); c.strokeStyle = '#2c2c38'; c.lineWidth = 7; c.stroke();
  if (!alt) { circ(c, -25, -5, 2.6, '#ffd76e'); circ(c, -15, -5, 2.6, '#ffd76e'); }
  else { line(c, -28, -5, -22, -5, '#ffd76e', 2); line(c, -18, -5, -12, -5, '#ffd76e', 2); }
  c.restore();
  // ground lanterns
  for (const x of [70, 540]) { rr(c, x - 13, 448, 26, 34, 6); c.fillStyle = 'rgba(255,196,110,0.9)'; c.fill(); c.strokeStyle = '#3a2c22'; c.lineWidth = 3; rr(c, x - 13, 448, 26, 34, 6); c.stroke(); }
  c.fillStyle = 'rgba(255,190,110,0.10)'; c.fillRect(96, 474, 404, 38);
}

// ---------- scene 3: Pinewood Cabin ----------
function paintCabin(c, t, alt) {
  c.fillStyle = grad(c, 0, 0, 0, PANEL_H, [[0, '#1c2b4a'], [0.5, '#37506b'], [0.72, '#5d7a6a'], [1, '#2c4638']]);
  c.fillRect(0, 0, PANEL_W, PANEL_H);
  scatter(c, 70, 0, 0, 596, 220, (x, y, r) => circ(c, x, y, r * 1.5 + 0.4, `rgba(255,246,220,${0.35 + 0.5 * r})`), 31);
  circ(c, 84, 74, 27, '#f2e7c8'); circ(c, 96, 66, 23, '#22355a');
  const pine = (x, base, s, col) => {
    c.fillStyle = '#4a3226'; c.fillRect(x - 5 * s, base - 34 * s, 10 * s, 34 * s);
    for (let i = 0; i < 3; i++) {
      const w = (64 - i * 15) * s, y = base - 30 * s - i * 42 * s;
      poly(c, [[x - w / 2, y], [x, y - 58 * s], [x + w / 2, y]], col);
    }
  };
  pine(52, 400, 1.25, '#22402f'); pine(128, 386, 0.95, '#2a4d38');
  pine(520, 396, 1.3, '#22402f'); pine(574, 380, 0.9, '#2a4d38');
  pine(196, 350, 0.7, '#33593f'); pine(452, 348, 0.72, '#33593f');
  // bauble on the left pine (difference: colour)
  circ(c, 92, 238, 9, alt ? '#ffd76e' : '#e4572e');
  circ(c, 89, 235, 3, 'rgba(255,255,255,0.8)');
  circ(c, 530, 252, 8, '#7fd8c9'); circ(c, 40, 300, 7, '#ff9db0');
  // ground + snowless clearing
  ell(c, 298, 540, 380, 96, '#33513d');
  scatter(c, 60, 0, 420, 596, 510, (x, y, r) => line(c, x, y, x + 3, y - 8 - r * 8, 'rgba(140,190,140,0.5)', 2), 37);
  // cabin
  c.fillStyle = '#6e4a2f'; c.fillRect(206, 288, 196, 140);
  for (let i = 0; i < 6; i++) line(c, 206, 310 + i * 22, 402, 310 + i * 22, 'rgba(0,0,0,0.22)', 3);
  poly(c, [[188, 292], [304, 208], [420, 292]], '#54382a');
  poly(c, [[202, 290], [304, 220], [406, 290]], '#6b4630');
  // chimney + smoke (difference: an extra smoke ring)
  c.fillStyle = '#7a6a5e'; c.fillRect(348, 196, 30, 58);
  c.fillStyle = '#5d5049'; c.fillRect(344, 190, 38, 12);
  const smoke = (x, y, r, a) => { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.strokeStyle = `rgba(235,238,245,${a})`; c.lineWidth = 5; c.stroke(); };
  smoke(366, 168, 13, 0.75); smoke(384, 140, 18, 0.55);
  if (alt) smoke(408, 108, 24, 0.4);
  // round window (difference: lit vs dark)
  circ(c, 252, 338, 27, '#3a2c22');
  circ(c, 252, 338, 21, alt ? '#22304d' : '#ffd76e');
  line(c, 231, 338, 273, 338, '#3a2c22', 4); line(c, 252, 317, 252, 359, '#3a2c22', 4);
  if (!alt) circ(c, 252, 338, 34, 'rgba(255,205,110,0.18)');
  // door with wreath (difference: bow colour)
  rr(c, 312, 336, 52, 92, 6); c.fillStyle = '#4a3226'; c.fill();
  circ(c, 354, 384, 4, '#d9a441');
  c.beginPath(); c.arc(338, 362, 17, 0, Math.PI * 2); c.strokeStyle = '#2f6b45'; c.lineWidth = 9; c.stroke();
  for (let i = 0; i < 7; i++) { const a = i / 7 * Math.PI * 2; circ(c, 338 + Math.cos(a) * 17, 362 + Math.sin(a) * 17, 3.4, '#c1443c'); }
  poly(c, [[338, 382], [324, 374], [326, 390]], alt ? '#7fd8c9' : '#e4572e');
  poly(c, [[338, 382], [352, 374], [350, 390]], alt ? '#7fd8c9' : '#e4572e');
  // wood pile + axe stump
  for (let i = 0; i < 4; i++) { rr(c, 416, 404 - i * 15, 56, 13, 6); c.fillStyle = i % 2 ? '#8a5a30' : '#9a6b3f'; c.fill(); }
  ell(c, 150, 440, 26, 10, '#a9713f'); c.fillStyle = '#8a5a30'; c.fillRect(124, 440, 52, 26);
  line(c, 150, 438, 172, 402, '#6e4a28', 6);
  poly(c, [[172, 402], [192, 410], [178, 424]], '#b8c4cc');
  // path stones (difference: one stone missing)
  const stone = (x, y, s) => ell(c, x, y, s, s * 0.42, '#8d99a4');
  stone(330, 446, 26); stone(312, 470, 32);
  if (!alt) stone(338, 494, 38);
  stone(300, 512, 44);
  // mushrooms (difference: cap colour)
  const shroom = (x, y, s, col) => {
    c.fillStyle = '#efe3c8'; c.fillRect(x - 4 * s, y - 14 * s, 8 * s, 14 * s);
    c.beginPath(); c.arc(x, y - 13 * s, 15 * s, Math.PI, 0); c.fillStyle = col; c.fill();
    circ(c, x - 6 * s, y - 20 * s, 2.6 * s, '#fff6e0'); circ(c, x + 5 * s, y - 24 * s, 2 * s, '#fff6e0');
  };
  shroom(112, 462, 1.15, alt ? '#7a4fa3' : '#c1443c');
  shroom(142, 470, 0.8, '#e08a3c'); shroom(486, 466, 0.95, '#c1443c');
  // owl on branch (difference: scarf colour)
  line(c, 428, 196, 540, 172, '#4a3226', 9);
  c.save(); c.translate(478, 150);
  ell(c, 0, 10, 24, 30, '#7a5a3a');
  ell(c, 0, 18, 15, 20, '#d9c39a');
  circ(c, -10, -12, 11, '#f4ead2'); circ(c, 10, -12, 11, '#f4ead2');
  const blink = Math.sin(t * 0.9) > 0.96;
  if (blink) { line(c, -15, -12, -5, -12, '#2c2c38', 2.5); line(c, 5, -12, 15, -12, '#2c2c38', 2.5); }
  else { circ(c, -10, -12, 4.6, '#2c2c38'); circ(c, 10, -12, 4.6, '#2c2c38'); }
  poly(c, [[-5, -4], [5, -4], [0, 3]], '#e08a3c');
  rr(c, -20, 2, 40, 10, 5); c.fillStyle = alt ? '#2e8b8b' : '#c1443c'; c.fill();
  rr(c, 8, 10, 10, 24, 4); c.fillStyle = alt ? '#2e8b8b' : '#c1443c'; c.fill();
  c.restore();
  // fox (difference: white tail tip)
  c.save(); c.translate(438, 452);
  ell(c, 0, 0, 34, 20, '#d97b36');
  circ(c, -34, -16, 17, '#d97b36');
  poly(c, [[-48, -26], [-44, -44], [-34, -28]], '#d97b36');
  poly(c, [[-30, -28], [-22, -44], [-16, -26]], '#d97b36');
  poly(c, [[-50, -10], [-34, -4], [-48, 2]], '#f4ead2');
  circ(c, -40, -18, 3, '#2c2c38');
  c.beginPath(); c.arc(38, 6, 24, -0.6, 1.9); c.strokeStyle = '#d97b36'; c.lineWidth = 17; c.stroke();
  if (!alt) circ(c, 56, 20, 10, '#f4ead2');
  c.fillStyle = '#8a4f24'; c.fillRect(-24, 14, 9, 20); c.fillRect(14, 14, 9, 20);
  c.restore();
  // fireflies (difference: the bright one)
  scatter(c, 16, 30, 240, 570, 440, (x, y, r, i) => {
    const a = 0.25 + 0.6 * Math.abs(Math.sin(t * 1.8 + i * 1.7));
    circ(c, x + Math.sin(t + i) * 6, y + Math.cos(t * 0.8 + i) * 5, 2.4, `rgba(255,240,160,${a})`);
  }, 41);
  if (!alt) { circ(c, 528, 318, 13, 'rgba(255,240,160,0.30)'); circ(c, 528, 318, 5, '#fff3b0'); }
}

// ---------- scene 4: The Observatory Roof ----------
function paintObservatory(c, t, alt) {
  c.fillStyle = grad(c, 0, 0, 0, PANEL_H, [[0, '#0d1230'], [0.6, '#232a56'], [1, '#3a3468']]);
  c.fillRect(0, 0, PANEL_W, PANEL_H);
  scatter(c, 150, 0, 0, 596, 380, (x, y, r) => {
    const tw = 0.3 + 0.7 * Math.abs(Math.sin(t * 1.2 + x * 0.7));
    circ(c, x, y, r * 1.6 + 0.4, `rgba(255,248,225,${0.8 * tw})`);
  }, 53);
  // constellation (difference: one star missing)
  const cons = [[96, 84], [142, 62], [186, 92], [228, 70], [262, 112]];
  c.strokeStyle = 'rgba(170,200,255,0.5)'; c.lineWidth = 1.6;
  c.beginPath(); cons.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); c.stroke();
  cons.forEach(([x, y], i) => { if (!(alt && i === 2)) { circ(c, x, y, 9, 'rgba(200,220,255,0.25)'); circ(c, x, y, 3.6, '#eaf2ff'); } });
  // ringed planet (difference: the ring)
  circ(c, 478, 108, 34, '#e8b06e');
  ell(c, 478, 108, 34, 12, 'rgba(190,120,60,0.55)');
  circ(c, 464, 96, 7, 'rgba(255,230,190,0.7)');
  if (!alt) {
    c.beginPath(); c.ellipse(478, 112, 62, 17, -0.28, 0, Math.PI * 2);
    c.strokeStyle = '#f2d492'; c.lineWidth = 7; c.stroke();
    c.beginPath(); c.ellipse(478, 112, 74, 21, -0.28, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(242,212,146,0.45)'; c.lineWidth = 4; c.stroke();
  }
  circ(c, 392, 64, 9, '#b8c4e8'); circ(c, 556, 196, 6, '#e8a0b0');
  // comet (difference: tail length)
  const cometX = 330 + Math.sin(t * 0.22) * 14, cometY = 150 + Math.cos(t * 0.22) * 8;
  const tail = alt ? 46 : 104;
  const cg = grad(c, cometX, cometY, cometX - tail, cometY - tail * 0.42, [[0, 'rgba(190,230,255,0.9)'], [1, 'rgba(190,230,255,0)']]);
  poly(c, [[cometX, cometY - 6], [cometX - tail, cometY - tail * 0.42 - 12], [cometX - tail, cometY - tail * 0.42 + 16], [cometX, cometY + 6]], cg);
  circ(c, cometX, cometY, 9, '#eaf6ff');
  // city skyline + clock tower (difference: clock hands)
  c.fillStyle = '#171c3d';
  const towers = [[0, 330, 62], [58, 368, 48], [470, 348, 56], [522, 322, 74]];
  for (const [x, y, w] of towers) c.fillRect(x, y, w, 512 - y);
  scatter(c, 46, 4, 336, 592, 500, (x, y, r) => { if (x < 110 || x > 466) { c.fillStyle = `rgba(255,205,120,${0.5 + r * 0.5})`; c.fillRect(x, y, 7, 10); } }, 59);
  c.fillStyle = '#1e2450'; c.fillRect(392, 300, 52, 212);
  poly(c, [[386, 302], [418, 262], [450, 302]], '#2c3468');
  circ(c, 418, 330, 20, '#f4ead2');
  c.strokeStyle = '#2c2c38'; c.lineWidth = 3;
  c.beginPath(); c.arc(418, 330, 20, 0, Math.PI * 2); c.stroke();
  line(c, 418, 330, 418, 316, '#2c2c38', 3.4);
  if (!alt) line(c, 418, 330, 430, 336, '#2c2c38', 3.4);
  else line(c, 418, 330, 406, 340, '#2c2c38', 3.4);
  // roof terrace
  c.fillStyle = '#2c2a4a'; c.fillRect(96, 452, 404, 60);
  c.fillStyle = '#3a3860'; c.fillRect(96, 444, 404, 12);
  for (let i = 0; i < 9; i++) c.fillRect(112 + i * 46, 418, 6, 28);
  c.fillStyle = '#3a3860'; c.fillRect(100, 412, 396, 8);
  // dome (difference: slit window lit)
  c.fillStyle = '#4a4a72'; c.fillRect(128, 372, 150, 76);
  c.beginPath(); c.arc(203, 372, 78, Math.PI, 0); c.fillStyle = '#5d5d8c'; c.fill();
  c.beginPath(); c.arc(203, 372, 78, Math.PI, 0); c.strokeStyle = '#3a3a5e'; c.lineWidth = 4; c.stroke();
  poly(c, [[196, 296], [224, 302], [218, 372], [196, 372]], alt ? '#ffd76e' : '#232a56');
  rr(c, 176, 398, 54, 50, 8); c.fillStyle = '#332f52'; c.fill();
  circ(c, 220, 424, 4, '#d9a441');
  circ(c, 152, 404, 11, '#ffd76e'); c.strokeStyle = '#332f52'; c.lineWidth = 3;
  c.beginPath(); c.arc(152, 404, 11, 0, Math.PI * 2); c.stroke();
  // telescope (difference: pointing angle)
  c.save(); c.translate(356, 404);
  line(c, 0, 10, -26, 48, '#8a8aa8', 6); line(c, 0, 10, 28, 48, '#8a8aa8', 6); line(c, 0, 10, 0, 48, '#8a8aa8', 6);
  c.rotate(alt ? -0.18 : -0.62);
  rr(c, -14, -16, 118, 30, 14); c.fillStyle = '#b5652e'; c.fill();
  rr(c, 84, -19, 24, 36, 8); c.fillStyle = '#d9a441'; c.fill();
  circ(c, 108, -1, 13, '#aee2ff');
  rr(c, -30, -8, 18, 14, 5); c.fillStyle = '#5d3a1e'; c.fill();
  c.restore();
  // astronomer (difference: hat colour)
  c.save(); c.translate(306, 414);
  poly(c, [[-16, 38], [-10, -8], [12, -8], [18, 38]], '#355070');
  circ(c, 0, -20, 14, '#e8b88a');
  ell(c, 0, -30, 24, 6, alt ? '#c1443c' : '#e0a458');
  rr(c, -13, -46, 26, 17, 6); c.fillStyle = alt ? '#c1443c' : '#e0a458'; c.fill();
  line(c, 10, 2, 34, -16, '#355070', 9);
  c.restore();
  // star chart board (difference: emblem)
  rr(c, 452, 382, 66, 62, 6); c.fillStyle = '#efe3c8'; c.fill();
  c.strokeStyle = '#8a6b3f'; c.lineWidth = 4; rr(c, 452, 382, 66, 62, 6); c.stroke();
  if (!alt) { circ(c, 485, 406, 13, '#355070'); circ(c, 491, 401, 11, '#efe3c8'); }
  else { circ(c, 485, 406, 12, '#e0a458'); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; line(c, 485 + Math.cos(a) * 15, 406 + Math.sin(a) * 15, 485 + Math.cos(a) * 20, 406 + Math.sin(a) * 20, '#e0a458', 3); } }
  for (let i = 0; i < 3; i++) line(c, 462, 428 + i * 7, 508, 428 + i * 7, 'rgba(90,70,50,0.6)', 2.4);
  // satellite dish (difference: tilt)
  c.save(); c.translate(150, 452); c.rotate(alt ? 0.5 : -0.35);
  c.beginPath(); c.arc(0, -34, 30, Math.PI * 0.15, Math.PI * 0.85); c.strokeStyle = '#b8c4cc'; c.lineWidth = 7; c.stroke();
  line(c, 0, -34, 0, -58, '#b8c4cc', 3); circ(c, 0, -60, 4.5, '#e4572e');
  c.restore();
  line(c, 150, 452, 150, 424, '#8a8aa8', 6);
  // string of terrace bulbs (difference: one bulb colour)
  c.beginPath(); c.moveTo(104, 384); c.quadraticCurveTo(298, 424, 492, 380);
  c.strokeStyle = 'rgba(10,10,26,0.85)'; c.lineWidth = 2.5; c.stroke();
  for (let i = 0; i < 9; i++) {
    const u = i / 8, x = 104 + u * 388, y = 384 + Math.sin(u * Math.PI) * 22 - u * 4;
    circ(c, x, y + 9, 10, 'rgba(255,205,120,0.20)');
    circ(c, x, y + 9, 5.4, alt && i === 4 ? '#7fd8c9' : '#ffd76e');
  }
}

// ---------- scene 5: The Sunken Aquarium ----------
function paintAquarium(c, t, alt) {
  c.fillStyle = grad(c, 0, 0, 0, PANEL_H, [[0, '#7fd4d8'], [0.35, '#2e8fa8'], [0.75, '#175a7d'], [1, '#0e3d5c']]);
  c.fillRect(0, 0, PANEL_W, PANEL_H);
  // god rays
  for (let i = 0; i < 5; i++) {
    const x = 60 + i * 118 + Math.sin(t * 0.4 + i) * 8;
    poly(c, [[x, 0], [x + 44, 0], [x + 96, 512], [x + 10, 512]], 'rgba(220,250,255,0.10)');
  }
  scatter(c, 80, 0, 30, 596, 470, (x, y, r, i) => {
    const yy = y - ((t * 14 + i * 37) % 60);
    c.beginPath(); c.arc(x, yy, 1.6 + r * 3, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(230,250,255,0.55)'; c.lineWidth = 1.4; c.stroke();
  }, 61);
  // sandy floor + rocks
  ell(c, 298, 556, 400, 92, '#d9c08a');
  ell(c, 80, 486, 92, 34, '#7a8a8f'); ell(c, 520, 492, 100, 36, '#6e7f85');
  scatter(c, 40, 10, 466, 586, 510, (x, y, r) => ell(c, x, y, 4 + r * 7, 2.6 + r * 3, 'rgba(150,125,85,0.6)'), 67);
  // seaweed (difference: a flower on the right weed)
  const weed = (x, h, col, ph) => {
    c.beginPath();
    for (let i = 0; i <= 24; i++) {
      const u = i / 24, xx = x + Math.sin(u * 5 + t * 1.1 + ph) * 13 * u, yy = 492 - u * h;
      i ? c.lineTo(xx, yy) : c.moveTo(xx, yy);
    }
    c.strokeStyle = col; c.lineWidth = 9; c.lineCap = 'round'; c.stroke();
  };
  weed(48, 190, '#2e7d5b', 0); weed(76, 140, '#37996e', 2);
  weed(548, 205, '#2e7d5b', 4); weed(518, 128, '#37996e', 1);
  if (alt) {
    const fx = 548 + Math.sin(5 + t * 1.1 + 4) * 13, fy = 492 - 205;
    for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2; circ(c, fx + Math.cos(a) * 10, fy + Math.sin(a) * 10, 7, '#ff9db0'); }
    circ(c, fx, fy, 6, '#ffd76e');
  }
  // coral (difference: a missing branch)
  const coral = (x, y, s, col) => {
    c.strokeStyle = col; c.lineWidth = 10 * s; c.lineCap = 'round';
    const branch = (bx, by, ang, len, w) => {
      const ex = bx + Math.cos(ang) * len, ey = by + Math.sin(ang) * len;
      c.lineWidth = w; line(c, bx, by, ex, ey, col, w);
      circ(c, ex, ey, w * 0.62, col);
      return [ex, ey];
    };
    const [ax, ay] = branch(x, y, -Math.PI / 2, 52 * s, 11 * s);
    branch(ax, ay, -Math.PI / 2 - 0.6, 38 * s, 8 * s);
    if (!(alt && s > 1)) branch(ax, ay, -Math.PI / 2 + 0.6, 38 * s, 8 * s);
    branch(x, y - 18 * s, -Math.PI / 2 + 0.95, 32 * s, 7 * s);
  };
  coral(132, 494, 1.15, '#ff7f6e');
  coral(452, 498, 0.85, '#e86a92');
  // treasure chest (difference: gem colour inside)
  c.save(); c.translate(298, 452);
  c.fillStyle = '#6e4a2f'; c.fillRect(-52, 0, 104, 44);
  c.beginPath(); c.arc(0, 2, 52, Math.PI, 0); c.fillStyle = '#7d5636'; c.fill();
  if (!alt) {
    // closed lid with gold trim
    c.strokeStyle = '#d9a441'; c.lineWidth = 6;
    c.beginPath(); c.arc(0, 2, 50, Math.PI, 0); c.stroke();
    rr(c, -11, -8, 22, 26, 5); c.fillStyle = '#d9a441'; c.fill();
    circ(c, 0, 4, 5, '#5d3a1e');
  } else {
    // lid thrown open, gems spilling
    c.save(); c.translate(-50, 0); c.rotate(-1.9);
    c.beginPath(); c.arc(50, 0, 50, Math.PI, 0); c.fillStyle = '#7d5636'; c.fill();
    c.strokeStyle = '#d9a441'; c.lineWidth = 6; c.beginPath(); c.arc(50, 0, 48, Math.PI, 0); c.stroke();
    c.restore();
    ell(c, 0, -2, 48, 13, '#ffd76e');
    circ(c, -26, -8, 8, '#e4572e'); circ(c, 4, -12, 9, '#7fd8c9'); circ(c, 30, -7, 7, '#b565d8');
  }
  for (const dx of [-38, 38]) { c.fillStyle = '#d9a441'; c.fillRect(dx - 5, -2, 10, 46); }
  c.restore();
  // turtle (difference: a shell spot)
  c.save(); c.translate(196 + Math.sin(t * 0.5) * 10, 196 + Math.cos(t * 0.7) * 6);
  ell(c, -52, 16, 24, 11, '#5d9c72', 0.6); ell(c, 48, 20, 24, 11, '#5d9c72', -0.5);
  ell(c, -44, -22, 22, 10, '#5d9c72', -0.6);
  circ(c, 66, -8, 17, '#6fae82'); circ(c, 72, -12, 3.4, '#17301f');
  ell(c, 0, 0, 58, 40, '#3f7d57');
  ell(c, 0, -3, 46, 30, '#4c8f64');
  for (const [x, y, r] of [[-24, -12, 11], [6, -18, 12], [28, -2, 10], [-8, 8, 11], [-34, 8, 9]]) {
    if (alt && x === 6) continue;
    circ(c, x, y, r, 'rgba(220,240,200,0.5)');
  }
  c.restore();
  // clownfish pair (difference: stripe count on the big one)
  const fish = (x, y, s, dir, stripes, col = '#ff8a3d') => {
    c.save(); c.translate(x, y + Math.sin(t * 2 + x) * 4); c.scale(dir * s, s);
    ell(c, 0, 0, 30, 17, col);
    poly(c, [[-26, 0], [-46, -15], [-46, 15]], col);
    poly(c, [[-4, -15], [8, -26], [14, -13]], col);
    c.fillStyle = '#fff6e8';
    for (let i = 0; i < stripes; i++) c.fillRect(12 - i * 16, -16, 8, 32);
    circ(c, 19, -4, 3.6, '#17301f');
    c.restore();
  };
  fish(410, 150, 1, -1, alt ? 2 : 3);
  fish(472, 196, 0.68, -1, 3);
  fish(104, 116, 0.8, 1, 0, '#ffd76e');
  fish(150, 158, 0.6, 1, 0, '#7fd8c9');
  fish(520, 300, 0.9, -1, 0, '#b565d8');
  // jellyfish (difference: bell colour)
  const jelly = (x, y, s, col, ph) => {
    const yy = y + Math.sin(t * 0.9 + ph) * 9;
    c.beginPath(); c.arc(x, yy, 30 * s, Math.PI, 0);
    c.quadraticCurveTo(x + 30 * s, yy + 12 * s, x, yy + 10 * s);
    c.quadraticCurveTo(x - 30 * s, yy + 12 * s, x - 30 * s, yy);
    c.fillStyle = col; c.fill();
    circ(c, x - 10 * s, yy - 14 * s, 5 * s, 'rgba(255,255,255,0.65)');
    c.strokeStyle = col; c.lineWidth = 3.4 * s;
    for (let i = -2; i <= 2; i++) {
      c.beginPath();
      for (let j = 0; j <= 16; j++) {
        const u = j / 16, xx = x + i * 11 * s + Math.sin(u * 6 + t * 2.4 + i) * 6 * s, y2 = yy + 10 * s + u * 58 * s;
        j ? c.lineTo(xx, y2) : c.moveTo(xx, y2);
      }
      c.stroke();
    }
  };
  jelly(318, 108, 1, alt ? 'rgba(127,216,201,0.85)' : 'rgba(255,157,176,0.85)', 0);
  jelly(84, 252, 0.66, 'rgba(181,101,216,0.8)', 2);
  // little submarine (difference: porthole count)
  c.save(); c.translate(452, 384 + Math.sin(t * 0.8) * 5);
  ell(c, 0, 0, 66, 30, '#e0a458');
  rr(c, -18, -46, 40, 22, 8); c.fillStyle = '#c98a3e'; c.fill();
  line(c, 2, -46, 2, -62, '#8a6b3f', 5); line(c, 2, -62, 18, -62, '#8a6b3f', 5);
  poly(c, [[-62, 0], [-88, -20], [-88, 20]], '#c98a3e');
  const ports = alt ? 2 : 3;
  for (let i = 0; i < ports; i++) {
    circ(c, -26 + i * 30, -2, 11, '#aee2ff');
    c.beginPath(); c.arc(-26 + i * 30, -2, 11, 0, Math.PI * 2); c.strokeStyle = '#8a6b3f'; c.lineWidth = 3.4; c.stroke();
  }
  circ(c, 62, 6, 7, 'rgba(255,244,190,0.95)');
  poly(c, [[66, 0], [120, -16], [120, 30], [66, 14]], 'rgba(255,244,190,0.22)');
  c.restore();
  // starfish (difference: colour) + shells
  const star = (x, y, s, col) => {
    c.save(); c.translate(x, y); c.rotate(0.4); c.fillStyle = col; c.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = (i % 2 ? 11 : 26) * s; c[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
    c.closePath(); c.fill(); c.restore();
    circ(c, x, y, 4 * s, 'rgba(255,255,255,0.7)');
  };
  star(196, 482, 1, alt ? '#b565d8' : '#ff9a3d');
  star(392, 492, 0.7, '#e86a92');
  // anchor (difference: chain links)
  c.save(); c.translate(96, 392); c.rotate(0.24);
  line(c, 0, -44, 0, 34, '#4a5560', 9);
  line(c, -26, -30, 26, -30, '#4a5560', 8);
  c.beginPath(); c.arc(0, 6, 34, Math.PI * 0.12, Math.PI * 0.88); c.strokeStyle = '#4a5560'; c.lineWidth = 9; c.stroke();
  poly(c, [[-38, 22], [-22, 14], [-26, 34]], '#4a5560');
  poly(c, [[38, 22], [22, 14], [26, 34]], '#4a5560');
  c.beginPath(); c.arc(0, -54, 10, 0, Math.PI * 2); c.strokeStyle = '#4a5560'; c.lineWidth = 6; c.stroke();
  c.restore();
  if (!alt) for (let i = 0; i < 4; i++) {
    c.beginPath(); c.ellipse(84 - i * 13, 330 - i * 22, 7, 10, 0.6, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(74,85,96,0.9)'; c.lineWidth = 4; c.stroke();
  }
  // bubble column from the chest (difference: the big bubble)
  for (let i = 0; i < 6; i++) {
    const u = ((t * 0.14 + i / 6) % 1);
    const bx = 298 + Math.sin(u * 9 + i) * 12, by = 440 - u * 300;
    c.beginPath(); c.arc(bx, by, 3 + u * 6, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(235,252,255,0.8)'; c.lineWidth = 1.8; c.stroke();
  }
  if (alt) { c.beginPath(); c.arc(340, 262, 17, 0, Math.PI * 2); c.strokeStyle = 'rgba(235,252,255,0.9)'; c.lineWidth = 2.6; c.stroke(); circ(c, 334, 256, 4, 'rgba(255,255,255,0.85)'); }
}

// ---------- level registry: difference pins match the painters ----------
LEVELS.push(
  { name: 'I. Harbor Dawn', time: 150, paint: paintHarbor, diffs: [
    { x: 470, y: 112, r: 58, label: 'the sun lost its halo' },
    { x: 302, y: 84, r: 36, label: 'a gull flew off' },
    { x: 118, y: 308, r: 38, label: 'a lighthouse stripe turned teal' },
    { x: 349, y: 361, r: 36, label: 'a red stripe on the sail' },
    { x: 212, y: 306, r: 32, label: 'the harbour lantern changed colour' },
    { x: 531, y: 378, r: 40, label: 'a crate became a barrel' },
    { x: 430, y: 460, r: 36, label: 'the buoy sank' },
  ] },
  { name: 'II. Night Market', time: 165, paint: paintMarket, diffs: [
    { x: 516, y: 72, r: 46, label: 'the moon filled in' },
    { x: 298, y: 149, r: 32, label: 'a string bulb went missing' },
    { x: 272, y: 182, r: 40, label: 'a canopy stripe turned violet' },
    { x: 168, y: 254, r: 42, label: 'the left lantern turned teal' },
    { x: 501, y: 192, r: 46, label: 'the sign traded star for crescent' },
    { x: 316, y: 368, r: 46, label: 'the teapot blushed red' },
    { x: 448, y: 368, r: 34, label: 'the cat fell asleep' },
    { x: 186, y: 468, r: 40, label: 'a stool walked away' },
  ] },
  { name: 'III. Pinewood Cabin', time: 180, paint: paintCabin, diffs: [
    { x: 408, y: 108, r: 42, label: 'an extra ring of chimney smoke' },
    { x: 92, y: 238, r: 30, label: 'the pine bauble turned gold' },
    { x: 478, y: 158, r: 42, label: 'the owl changed its scarf' },
    { x: 252, y: 338, r: 44, label: 'the round window went dark' },
    { x: 338, y: 380, r: 36, label: 'the wreath bow changed colour' },
    { x: 528, y: 318, r: 34, label: 'the brightest firefly left' },
    { x: 112, y: 442, r: 38, label: 'a mushroom cap turned violet' },
    { x: 494, y: 472, r: 36, label: 'the fox lost its white tail-tip' },
    { x: 338, y: 494, r: 40, label: 'a path stone sank into the moss' },
  ] },
  { name: 'IV. Observatory Roof', time: 195, paint: paintObservatory, diffs: [
    { x: 186, y: 92, r: 34, label: 'a constellation star went out' },
    { x: 478, y: 110, r: 60, label: 'the planet lost its ring' },
    { x: 262, y: 122, r: 54, label: 'the comet tail shrank' },
    { x: 210, y: 334, r: 46, label: 'the dome slit lit up' },
    { x: 418, y: 330, r: 38, label: 'the clock hands moved' },
    { x: 392, y: 378, r: 56, label: 'the telescope swung lower' },
    { x: 306, y: 380, r: 38, label: 'the astronomer changed hats' },
    { x: 298, y: 413, r: 32, label: 'a terrace bulb turned teal' },
    { x: 485, y: 406, r: 42, label: 'the chart traded moon for sun' },
    { x: 150, y: 420, r: 46, label: 'the dish tilted the other way' },
  ] },
  { name: 'V. Sunken Aquarium', time: 210, paint: paintAquarium, diffs: [
    { x: 318, y: 108, r: 54, label: 'the jellyfish changed colour' },
    { x: 410, y: 150, r: 50, label: 'the clownfish lost a stripe' },
    { x: 202, y: 178, r: 38, label: 'a spot faded from the turtle shell' },
    { x: 340, y: 262, r: 38, label: 'a giant bubble appeared' },
    { x: 548, y: 287, r: 40, label: 'the seaweed bloomed' },
    { x: 64, y: 297, r: 54, label: 'the anchor chain vanished' },
    { x: 452, y: 382, r: 60, label: 'the submarine lost a porthole' },
    { x: 158, y: 420, r: 46, label: 'a coral branch broke off' },
    { x: 298, y: 430, r: 60, label: 'the treasure chest burst open' },
    { x: 196, y: 482, r: 42, label: 'the starfish turned violet' },
  ] },
);

// ---------- chrome: frames, HUD, buttons ----------
let buttons = [];
function button(id, x, y, w, h, label, opts = {}) {
  buttons.push({ id, x, y, w, h, label, disabled: !!opts.disabled });
  const hov = game.pointer.x >= x && game.pointer.x <= x + w && game.pointer.y >= y && game.pointer.y <= y + h;
  rr(ctx, x, y, w, h, 12);
  ctx.fillStyle = opts.disabled ? 'rgba(90,84,120,0.35)' : hov ? '#8c5a8e' : (opts.primary ? '#c1443c' : '#3d3468');
  ctx.fill();
  ctx.strokeStyle = 'rgba(240,214,160,0.75)'; ctx.lineWidth = 1.6; ctx.stroke();
  text(ctx, label, x + w / 2, y + h / 2 + 1, opts.size || 19, opts.disabled ? '#9a94b8' : '#fdf3da', 'center', 700);
}
function drawMoth(c, x, y, s, t) {
  const flap = Math.sin(t * 9) * 0.5;
  c.save(); c.translate(x, y); c.scale(s, s);
  for (const dir of [-1, 1]) {
    c.save(); c.rotate(dir * (0.5 + flap * 0.35));
    ell(c, dir * 17, -6, 19, 10, 'rgba(240,214,160,0.92)', dir * 0.5);
    ell(c, dir * 14, 8, 14, 8, 'rgba(214,160,200,0.9)', dir * -0.4);
    circ(c, dir * 22, -9, 3.4, '#8c5a8e');
    c.restore();
  }
  ell(c, 0, 0, 6, 15, '#5d4632');
  circ(c, 0, -15, 6.5, '#5d4632');
  line(c, -3, -20, -12, -30, '#5d4632', 2); line(c, 3, -20, 12, -30, '#5d4632', 2);
  circ(c, -12, -30, 2.6, '#ffd76e'); circ(c, 12, -30, 2.6, '#ffd76e');
  c.restore();
}
function drawBackdrop(t) {
  ctx.fillStyle = grad(ctx, 0, 0, 0, H, [[0, '#241a3d'], [0.6, '#1a1330'], [1, '#120d24']]);
  ctx.fillRect(0, 0, W, H);
  scatter(ctx, 90, 0, 0, W, H, (x, y, r) => circ(ctx, x, y, r * 1.4 + 0.4, `rgba(240,224,190,${0.10 + r * 0.22})`), 71);
  // gallery wall panelling
  ctx.strokeStyle = 'rgba(217,164,65,0.16)'; ctx.lineWidth = 2;
  for (let i = 0; i < 4; i++) ctx.strokeRect(18 + i * 316, 14, 300, H - 28);
}
function drawPanel(origin, alt, t) {
  const lv = LEVELS[game.level];
  // gilt frame
  rr(ctx, origin.x - 9, origin.y - 9, PANEL_W + 18, PANEL_H + 18, 10);
  ctx.fillStyle = grad(ctx, origin.x, origin.y, origin.x, origin.y + PANEL_H, [[0, '#d9a441'], [0.5, '#a9762c'], [1, '#d9a441']]);
  ctx.fill();
  rr(ctx, origin.x - 3, origin.y - 3, PANEL_W + 6, PANEL_H + 6, 6);
  ctx.fillStyle = '#3a2c1e'; ctx.fill();
  ctx.save();
  rr(ctx, origin.x, origin.y, PANEL_W, PANEL_H, 4); ctx.clip();
  ctx.translate(origin.x, origin.y);
  lv.paint(ctx, t, alt);
  // found pins on both copies
  for (const i of game.found) {
    const d = lv.diffs[i];
    c_ring(d.x, d.y, Math.min(30, d.r * 0.72));
  }
  // hint pulse
  if (game.hintPulse && performance.now() < game.hintPulse.until) {
    const d = game.hintPulse;
    const pulse = 34 + Math.sin(performance.now() / 160) * 10;
    ctx.beginPath(); ctx.arc(d.x, d.y, pulse, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,215,110,0.9)'; ctx.lineWidth = 3.5;
    ctx.setLineDash([8, 7]); ctx.stroke(); ctx.setLineDash([]);
    drawMoth(ctx, d.x + pulse * 0.75, d.y - pulse * 0.75, 0.85, t);
  }
  ctx.restore();
}
function c_ring(x, y, r) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,240,200,0.95)'; ctx.lineWidth = 3.4; ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, r + 4.5, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(193,68,60,0.9)'; ctx.lineWidth = 2.2; ctx.stroke();
  circ(ctx, x, y - r - 4, 4.6, '#c1443c');
  circ(ctx, x - 1.4, y - r - 5.6, 1.6, 'rgba(255,255,255,0.85)');
}
function fmtTime(s) { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

function drawHUD(t) {
  const lv = LEVELS[game.level];
  text(ctx, 'MIRROR & MOTH', 30, 34, 27, '#f2d492', 'left', 800);
  text(ctx, lv.name, 30, 64, 18, '#cbb8e8', 'left', 600);
  // remaining counter — the heart of the HUD
  const total = lv.diffs.length, left = remaining();
  rr(ctx, 452, 16, 376, 62, 14);
  ctx.fillStyle = 'rgba(30,22,56,0.88)'; ctx.fill();
  ctx.strokeStyle = 'rgba(217,164,65,0.8)'; ctx.lineWidth = 2; ctx.stroke();
  text(ctx, `${left} difference${left === 1 ? '' : 's'} remain`, 640, 38, 25, '#fdf3da', 'center', 800);
  for (let i = 0; i < total; i++) {
    const x = 640 - (total - 1) * 15 + i * 30;
    circ(ctx, x, 63, 7.5, i < total - left ? '#e4572e' : 'rgba(240,224,190,0.28)');
    if (i < total - left) circ(ctx, x - 2, 60.5, 2.2, 'rgba(255,255,255,0.8)');
  }
  // candle timer
  const frac = Math.max(0, game.timeLeft / lv.time);
  text(ctx, `🕯 ${fmtTime(game.timeLeft)}`, 900, 34, 27, game.timeLeft < 30 ? '#ff9a8a' : '#fdf3da', 'left', 800, 'Georgia, serif');
  rr(ctx, 900, 54, 210, 12, 6); ctx.fillStyle = 'rgba(240,224,190,0.18)'; ctx.fill();
  rr(ctx, 900, 54, 210 * frac, 12, 6);
  ctx.fillStyle = game.timeLeft < 30 ? '#e4572e' : '#e0a458'; ctx.fill();
  text(ctx, `Score ${game.score}`, 1250, 34, 23, '#f2d492', 'right', 800);
  text(ctx, game.streak > 1 ? `streak ×${game.streak}` : `mistakes ${game.mistakes}`, 1250, 62, 16, '#cbb8e8', 'right', 600);
  drawMoth(ctx, 856, 42 + Math.sin(t * 2.2) * 4, 0.8, t);
}
function drawFooter() {
  button('hint', 28, 632, 196, 56, `🦋 Hint (${game.hintsLeft})`, { disabled: game.hintsLeft <= 0 || game.screen !== 'play' });
  button('pause', 240, 632, 150, 56, game.screen === 'paused' ? '▶ Resume' : '⏸ Pause');
  button('restart', 406, 632, 170, 56, '↺ Repaint');
  button('gallery', 592, 632, 196, 56, '🖼 Gallery');
  button('mute', 804, 632, 150, 56, muted ? '🔇 Muted' : '🔊 Sound');
  text(ctx, 'click either painting to pin · wrong guess −5s · H hint · P pause · arrows + Enter', 640, 704, 14.5, '#a99cc8', 'center', 500);
  if (game.message && performance.now() < game.messageUntil) {
    rr(ctx, 290, 600, 700, 30, 15);
    ctx.fillStyle = 'rgba(18,13,36,0.85)'; ctx.fill();
    text(ctx, game.message, 640, 615, 17, '#f6ead0', 'center', 600);
  }
}
function drawPlay(t) {
  const shakeAge = performance.now() - game.shake;
  ctx.save();
  if (shakeAge < 320) ctx.translate(Math.sin(shakeAge / 28) * 6 * (1 - shakeAge / 320), 0);
  drawPanel(LEFT, false, t);
  drawPanel(RIGHT, true, t);
  // wrong-click crosses
  const now = performance.now();
  game.marks = game.marks.filter((m) => m.until > now);
  for (const m of game.marks) {
    const o = m.panel === 0 ? LEFT : RIGHT;
    const a = Math.min(1, (m.until - now) / 500);
    ctx.strokeStyle = `rgba(255,90,80,${a})`; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(o.x + m.x - 15, o.y + m.y - 15); ctx.lineTo(o.x + m.x + 15, o.y + m.y + 15);
    ctx.moveTo(o.x + m.x + 15, o.y + m.y - 15); ctx.lineTo(o.x + m.x - 15, o.y + m.y + 15);
    ctx.stroke();
  }
  // fresh-find ripples on both panels
  game.rings = game.rings.filter((r) => now - r.at < 700);
  for (const r of game.rings) {
    const u = (now - r.at) / 700;
    for (const o of [LEFT, RIGHT]) {
      ctx.beginPath(); ctx.arc(o.x + r.x, o.y + r.y, 14 + u * 44, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,226,150,${0.85 * (1 - u)})`; ctx.lineWidth = 3.5; ctx.stroke();
    }
  }
  ctx.restore();
  drawHUD(t);
  drawFooter();
  if (game.screen === 'paused') overlay('Paused', 'The moth rests its wings.', [['resume', '▶ Back to the paintings'], ['gallery', '🖼 Gallery']]);
}
function overlay(title, sub, btns, extra) {
  ctx.fillStyle = 'rgba(14,10,30,0.72)'; ctx.fillRect(0, 0, W, H);
  rr(ctx, 390, 168, 500, 384, 22);
  ctx.fillStyle = grad(ctx, 0, 168, 0, 552, [[0, '#342a5e'], [1, '#241a44']]); ctx.fill();
  ctx.strokeStyle = '#d9a441'; ctx.lineWidth = 2.5; ctx.stroke();
  text(ctx, title, 640, 228, 44, '#f2d492', 'center', 800);
  text(ctx, sub, 640, 270, 19, '#e6dcf5', 'center', 500);
  if (extra) extra();
  btns.forEach(([id, label], i) => {
    button(id, 490, 388 + i * 54, 300, 46, label, { primary: i === 0, size: 18 });
  });
}
function drawTitle(t) {
  // a living diptych behind the title
  game.level = game.level || 0;
  drawPanel(LEFT, false, t);
  drawPanel(RIGHT, true, t);
  ctx.fillStyle = 'rgba(16,11,34,0.55)'; ctx.fillRect(0, 0, W, H);
  drawMoth(ctx, 640, 128 + Math.sin(t * 2) * 6, 1.7, t);
  text(ctx, 'MIRROR & MOTH', 640, 218, 76, '#f2d492', 'center', 800);
  text(ctx, 'a spot-the-difference atelier', 640, 272, 27, '#e6dcf5', 'center', 500);
  text(ctx, 'Five paintings hang in pairs. One copy of each has been quietly altered.', 640, 326, 20, '#fdf3da', 'center', 500);
  text(ctx, 'Pin every difference before the candle dies. Wrong guesses burn time;', 640, 356, 20, '#fdf3da', 'center', 500);
  text(ctx, 'the moth will hint — for a price. Streaks multiply your score.', 640, 386, 20, '#fdf3da', 'center', 500);
  button('start', 490, 436, 300, 64, '🖼  Enter the gallery', { primary: true, size: 23 });
  button('gallery', 490, 518, 300, 56, 'Choose a painting', { size: 20 });
  if (game.totalScore > 0) text(ctx, `best gallery score ${game.totalScore}`, 640, 612, 17, '#cbb8e8', 'center', 500);
  text(ctx, 'mouse or touch to pin · arrows + Enter · H hint · P pause · M mute', 640, 660, 16, '#a99cc8', 'center', 500);
}
function drawGallery(t) {
  text(ctx, 'THE GALLERY', 640, 74, 48, '#f2d492', 'center', 800);
  text(ctx, 'Pick a pair of paintings. Earn three stars with no mistakes and no hints.', 640, 118, 19, '#e6dcf5', 'center', 500);
  LEVELS.forEach((lv, i) => {
    const x = 70 + i * 238, y = 168, w = 214, h = 330;
    const locked = i >= game.unlocked;
    rr(ctx, x, y, w, h, 16);
    ctx.fillStyle = locked ? 'rgba(52,44,84,0.55)' : 'rgba(52,42,94,0.92)'; ctx.fill();
    ctx.strokeStyle = locked ? 'rgba(150,140,190,0.4)' : '#d9a441'; ctx.lineWidth = 2.2; ctx.stroke();
    // miniature of the scene
    ctx.save();
    rr(ctx, x + 14, y + 16, w - 28, 160, 8); ctx.clip();
    ctx.translate(x + 14, y + 16); ctx.scale((w - 28) / PANEL_W, 160 / PANEL_H);
    lv.paint(ctx, t, false);
    ctx.restore();
    text(ctx, lv.name, x + w / 2, y + 204, 19, locked ? '#8f88b0' : '#fdf3da', 'center', 700);
    text(ctx, locked ? '🔒 locked' : `${lv.diffs.length} differences · ${fmtTime(lv.time)}`, x + w / 2, y + 234, 16, '#cbb8e8', 'center', 500);
    for (let s = 0; s < 3; s++) {
      text(ctx, '★', x + w / 2 - 34 + s * 34, y + 260, 28, game.stars[i] > s ? '#ffd76e' : 'rgba(240,224,190,0.25)', 'center', 800);
    }
    if (!locked) button(`level-${i}`, x + 27, y + 282, w - 54, 42, 'Hang it', { primary: i === 0, size: 18 });
  });
  button('title', 490, 548, 300, 56, '← Back to the door', { size: 19 });
  text(ctx, `gallery score ${game.score}${game.totalScore ? ` · best ${game.totalScore}` : ''}`, 640, 648, 17, '#cbb8e8', 'center', 500);
}
function drawEnd(t) {
  drawPlay(t);
  const lv = LEVELS[game.level];
  if (game.screen === 'clear') {
    const last = game.level === LEVELS.length - 1;
    overlay(last ? 'Gallery Restored!' : 'Painting Restored!', `${lv.name} — every difference pinned.`, [
      ...(last ? [] : [['next', '▶ Next painting']]),
      ['replay', '↺ Repaint this one'],
      ['gallery', '🖼 Gallery'],
    ], () => {
      for (let s = 0; s < 3; s++) text(ctx, '★', 640 - 52 + s * 52, 348, 46, game.stars[game.level] > s ? '#ffd76e' : 'rgba(240,224,190,0.25)', 'center', 800);
      text(ctx, `painting score ${game.levelScore} · gallery score ${game.score}`, 640, 370, 18, '#e6dcf5', 'center', 600);
    });
  } else if (game.screen === 'over') {
    overlay('The Candle Died', `${remaining()} difference${remaining() === 1 ? '' : 's'} still hiding in ${lv.name}.`, [
      ['replay', '↺ Light a new candle'],
      ['gallery', '🖼 Gallery'],
    ], () => {
      // reveal the ones that got away
      for (const o of [LEFT, RIGHT]) {
        lv.diffs.forEach((d, i) => { if (!game.found.has(i)) { ctx.save(); ctx.translate(o.x, o.y); c_ring(d.x, d.y, 24); ctx.restore(); } });
      }
      text(ctx, 'the unpinned differences are ringed above', 640, 356, 17, '#cbb8e8', 'center', 500);
    });
  }
}

// ---------- input ----------
let viewScale = 1, viewOX = 0, viewOY = 0;
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  viewScale = Math.min(canvas.width / W, canvas.height / H);
  viewOX = (canvas.width - W * viewScale) / 2;
  viewOY = (canvas.height - H * viewScale) / 2;
}
addEventListener('resize', resize);
resize();
function toGame(e) {
  const rect = canvas.getBoundingClientRect();
  const dpr = canvas.width / rect.width;
  return {
    x: ((e.clientX - rect.left) * dpr - viewOX) / viewScale,
    y: ((e.clientY - rect.top) * dpr - viewOY) / viewScale,
  };
}
function pressButton(id) {
  ensureAudio(); sfx.click();
  if (id === 'start') { game.score = 0; startLevel(0); }
  else if (id === 'gallery') game.screen = 'gallery';
  else if (id === 'title') game.screen = 'title';
  else if (id.startsWith('level-')) startLevel(Number(id.slice(6)));
  else if (id === 'hint') useHint();
  else if (id === 'pause') { if (game.screen === 'play') game.screen = 'paused'; else if (game.screen === 'paused') game.screen = 'play'; }
  else if (id === 'resume') game.screen = 'play';
  else if (id === 'restart' || id === 'replay') { game.score -= game.levelScore; startLevel(game.level); }
  else if (id === 'next') startLevel(Math.min(LEVELS.length - 1, game.level + 1));
  else if (id === 'mute') muted = !muted;
}
canvas.addEventListener('pointermove', (e) => { const p = toGame(e); game.pointer.x = p.x; game.pointer.y = p.y; });
canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  const p = toGame(e); game.pointer.x = p.x; game.pointer.y = p.y;
  for (const b of buttons) {
    if (!b.disabled && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { pressButton(b.id); return; }
  }
  pinAt(p.x, p.y);
});
addEventListener('keydown', (e) => {
  ensureAudio();
  const step = e.shiftKey ? 42 : 16;
  if (e.key === 'ArrowLeft') game.pointer.x -= step;
  else if (e.key === 'ArrowRight') game.pointer.x += step;
  else if (e.key === 'ArrowUp') game.pointer.y -= step;
  else if (e.key === 'ArrowDown') game.pointer.y += step;
  else if (e.key === 'Enter' || e.key === ' ') {
    for (const b of buttons) {
      if (!b.disabled && game.pointer.x >= b.x && game.pointer.x <= b.x + b.w && game.pointer.y >= b.y && game.pointer.y <= b.y + b.h) { pressButton(b.id); return; }
    }
    pinAt(game.pointer.x, game.pointer.y);
  }
  else if (e.key === 'h' || e.key === 'H') useHint();
  else if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') pressButton('pause');
  else if (e.key === 'm' || e.key === 'M') muted = !muted;
  else if (/^[1-5]$/.test(e.key)) { const i = Number(e.key) - 1; if (i < game.unlocked) startLevel(i); }
  else return;
  e.preventDefault();
});

// ---------- screenshot staging (?shot=start|play|hint|gallery|end) ----------
if (SHOT) {
  game.unlocked = LEVELS.length;
  if (SHOT === 'start') { game.screen = 'title'; game.level = 0; }
  else if (SHOT === 'gallery') { game.screen = 'gallery'; game.stars = [3, 2, 1, 0, 0]; game.score = 2450; }
  else if (SHOT === 'play') {
    startLevel(0);
    game.found = new Set([0, 3, 4]); game.score = 340; game.levelScore = 340;
    game.streak = 3; game.timeLeft = 104;
    say('Pinned: the harbour lantern changed colour  +180 (streak ×3) — 4 to go.', 60);
  } else if (SHOT === 'hint') {
    startLevel(1);
    game.found = new Set([0, 4, 6]); game.score = 560; game.levelScore = 560;
    game.hintsLeft = 2; game.timeLeft = 121;
    game.hintPulse = { x: 316, y: 368, until: performance.now() + 60000 };
    say('The moth circles somewhere low and to the left. −150.', 60);
  } else if (SHOT === 'end') {
    startLevel(4);
    game.found = new Set(LEVELS[4].diffs.keys());
    game.score = 3120; game.levelScore = 1480; game.timeLeft = 86;
    game.stars[4] = 3;
    game.screen = 'clear';
    say('V. Sunken Aquarium restored. Time bonus +430.', 60);
  }
}

// ---------- main loop ----------
function frame(now) {
  const dt = Math.min(0.1, (now - game.lastTick) / 1000);
  game.lastTick = now;
  game.elapsed += dt;
  const t = SHOT ? 12.5 : game.elapsed;
  if (game.screen === 'play' && !SHOT) {
    game.timeLeft -= dt;
    if (game.timeLeft <= 0) { game.timeLeft = 0; finishLevel(false); }
  }
  buttons = [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#120d24'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(viewScale, 0, 0, viewScale, viewOX, viewOY);
  drawBackdrop(t);
  if (game.screen === 'title') drawTitle(t);
  else if (game.screen === 'gallery') drawGallery(t);
  else if (game.screen === 'clear' || game.screen === 'over') drawEnd(t);
  else drawPlay(t);
  // brass pointer for keyboard players
  if (!SHOT) {
    const { x, y } = game.pointer;
    ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(242,212,146,0.85)'; ctx.lineWidth = 2; ctx.stroke();
    circ(ctx, x, y, 2.2, '#f2d492');
  }
  if (SHOT) window.__shotReady = true;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
announce('Mirror and Moth. Press Enter the gallery to begin.');
