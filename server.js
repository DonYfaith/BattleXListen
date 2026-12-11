'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5 });
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('ok'));

const LIMITS = { maxSongsPerPlayer: 16, minListen: 5, maxListen: 300, maxPlayers: 32, nameLen: 20 };
const rooms = new Map();

// ---------- helpers ----------
const uid = () => crypto.randomBytes(6).toString('hex');
const reply = (ack, v) => { if (typeof ack === 'function') ack(v); };

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({ length: 5 }, () => chars[crypto.randomInt(chars.length)]).join(''); } while (rooms.has(code));
  return code;
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.nameLen);

// Banned names. Matching ignores capitals, spaces, numbers, symbols and Hebrew vowel marks,
// so "Aeibary", "a e i b a r y" or "aeibary123" are banned too.
const BANNED_NAMES = ['אייברי', 'aeibary'];
const BANNED_MSG = 'You are banned from BattleXListen rooms.';
const normName = (n) => String(n || '').normalize('NFKD').toLowerCase().replace(/[^a-zא-ת]/g, '');
const isBanned = (n) => { const x = normName(n); return BANNED_NAMES.some((b) => x.includes(normName(b))); };
const validId = (id) => typeof id === 'string' && /^[\w-]{8,64}$/.test(id);
function clamp(v, lo, hi, d) { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; }

function parseLink(url) {
  if (typeof url !== 'string') return null;
  url = url.trim().slice(0, 500);
  let m = url.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/) || url.match(/^spotify:track:([A-Za-z0-9]{22})$/);
  if (m) return { kind: 'spotify', mediaId: m[1], url: `https://open.spotify.com/track/${m[1]}` };
  m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/);
  if (m) return { kind: 'youtube', mediaId: m[1], url: `https://www.youtube.com/watch?v=${m[1]}` };
  return null;
}

// Look up the song's name and cover picture.
async function fetchInfo(song) {
  const endpoint = song.kind === 'spotify'
    ? `https://open.spotify.com/oembed?url=${encodeURIComponent(song.url)}`
    : `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(song.url)}`;
  try {
    const r = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return false;
    const j = await r.json();
    if (j.title) song.title = String(j.title).slice(0, 120);
    if (j.author_name) song.artist = String(j.author_name).slice(0, 80);
    if (typeof j.thumbnail_url === 'string' && j.thumbnail_url.startsWith('https://')) song.thumb = j.thumbnail_url;
    return true;
  } catch { return false; }
}

// Use the biggest cover picture available instead of the small preview.
function bigThumb(song) {
  if (song.kind === 'youtube') return `https://i.ytimg.com/vi/${song.mediaId}/maxresdefault.jpg`;
  // Spotify covers: 64px (00004851) and 300px (00001e02) -> 640px (0000b273)
  return String(song.thumb || '').replace(/ab67616d0000(?:4851|1e02)/, 'ab67616d0000b273');
}

// ---------- Spotify search (needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET) ----------
const spotifyAuth = { token: null, expires: 0 };
const trackCache = new Map(); // Spotify id -> { title, artist, thumb } from recent searches

async function spotifyToken() {
  if (spotifyAuth.token && Date.now() < spotifyAuth.expires) return spotifyAuth.token;
  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) return null;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error(`Spotify login failed (${r.status})`);
  const j = await r.json();
  spotifyAuth.token = j.access_token;
  spotifyAuth.expires = Date.now() + (j.expires_in - 60) * 1000;
  return spotifyAuth.token;
}

async function searchSpotify(q) {
  const token = await spotifyToken();
  if (!token) return { error: 'Search is not set up yet. Paste a Spotify or YouTube link instead.' };
  const url = `https://api.spotify.com/v1/search?type=track&limit=8&q=${encodeURIComponent(q)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(6000) });
  if (r.status === 401) { spotifyAuth.token = null; return { error: 'Search hiccup, try again.' }; }
  if (!r.ok) {
    const body = (await r.text().catch(() => '')).slice(0, 300);
    console.warn(`Spotify search failed: ${r.status} ${body}`);
    return { error: `Search is not working right now (Spotify ${r.status}). Paste a link instead.`, detail: body };
  }
  const j = await r.json();
  const results = ((j.tracks && j.tracks.items) || []).filter(Boolean).map((t) => {
    const imgs = (t.album && t.album.images) || [];
    const img = imgs.find((i) => i.width && i.width <= 320) || imgs[imgs.length - 1] || imgs[0];
    const info = {
      id: t.id,
      title: String(t.name || '').slice(0, 120),
      artist: (t.artists || []).map((a) => a.name).join(', ').slice(0, 80),
      thumb: img && typeof img.url === 'string' && img.url.startsWith('https://') ? img.url : '',
    };
    trackCache.set(t.id, info);
    return info;
  });
  while (trackCache.size > 5000) trackCache.delete(trackCache.keys().next().value);
  return { results: results.map((t) => ({ ...t, kind: 'spotify' })) };
}

// ---------- YouTube search (needs YOUTUBE_API_KEY) ----------
// Each search uses ~1% of the free daily quota, so results are cached per query.
const ytCache = new Map(); // query -> { at, results }
const ytInfo = new Map();  // video id -> { title, artist, thumb }
const decodeEntities = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function searchYouTube(q) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  const ck = q.toLowerCase();
  const hit = ytCache.get(ck);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return { results: hit.results };
  const url = 'https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=8'
    + `&q=${encodeURIComponent(q)}&key=${encodeURIComponent(key)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    console.warn(`YouTube search failed: ${r.status} ${body.slice(0, 300)}`);
    if (r.status === 403 && /quota/i.test(body)) return { error: 'Search limit reached for today. Paste a Spotify or YouTube link instead.' };
    return { error: `Search is not working right now (YouTube ${r.status}). Paste a link instead.` };
  }
  const j = await r.json();
  const results = (j.items || []).filter((it) => it.id && it.id.videoId).map((it) => {
    const sn = it.snippet || {};
    const th = sn.thumbnails || {};
    const img = (th.medium || th.high || th.default || {}).url;
    const info = {
      id: it.id.videoId,
      kind: 'youtube',
      title: decodeEntities(sn.title).slice(0, 120),
      artist: decodeEntities(sn.channelTitle).replace(/ - Topic$/, '').slice(0, 80),
      thumb: typeof img === 'string' && img.startsWith('https://') ? img : '',
    };
    ytInfo.set(info.id, info);
    return info;
  });
  ytCache.set(ck, { at: Date.now(), results });
  while (ytCache.size > 2000) ytCache.delete(ytCache.keys().next().value);
  while (ytInfo.size > 5000) ytInfo.delete(ytInfo.keys().next().value);
  return { results };
}

async function searchSongs(q) {
  const yt = await searchYouTube(q);
  if (yt) return yt;
  return searchSpotify(q);
}

// ---------- rooms ----------
function createRoom(hostId) {
  const room = {
    code: makeCode(), hostId,
    settings: { songsPerPlayer: 2, listenSeconds: 30 },
    players: new Map(),
    phase: 'lobby', // lobby -> battle -> done
    songs: [], rounds: [], cur: null, champion: null,
    match: null, playback: idlePlayback(),
    timer: null, emptySince: null,
  };
  rooms.set(room.code, room);
  return room;
}
function idlePlayback() { return { song: 'a', playing: false, position: 0, at: Date.now(), pos: { a: 0, b: 0 } }; }

function viewFor(room, pid) {
  const showAll = room.phase !== 'lobby';
  const songs = {};
  for (const s of room.songs) if (showAll || s.owner === pid) songs[s.id] = s;
  const m = room.match;
  return {
    you: pid, code: room.code, hostId: room.hostId, phase: room.phase, settings: room.settings,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, online: p.sockets.size > 0,
      count: room.songs.filter((s) => s.owner === p.id).length,
    })),
    songs,
    rounds: showAll ? room.rounds : [],
    cur: room.cur, champion: room.champion,
    match: m && {
      stage: m.stage, voted: Object.keys(m.votes), myVote: m.votes[pid] || null,
      listened: m.listened, result: m.result, resultId: m.resultId,
    },
    playback: room.playback,
    serverNow: Date.now(),
  };
}
function broadcast(room) {
  for (const p of room.players.values()) {
    if (!p.sockets.size) continue;
    const v = viewFor(room, p.id);
    for (const sid of p.sockets) io.to(sid).emit('state', v);
  }
}

// ---------- bracket ----------
function mkMatch(a, b) { return { a, b, winner: null, counts: null, tie: false, bye: false }; }

function buildBracket(room) {
  // Mix players' songs so the first round is mostly different players against each other.
  const byOwner = new Map();
  for (const s of shuffle(room.songs)) {
    if (!byOwner.has(s.owner)) byOwner.set(s.owner, []);
    byOwner.get(s.owner).push(s.id);
  }
  const queues = shuffle([...byOwner.values()]);
  const order = [];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) order.push(q.shift());

  let size = 1;
  while (size < order.length) size *= 2;
  const byes = size - order.length;
  // Pair songs from the front of the mixed list (different players), byes go to the leftovers at the end.
  let first = [];
  const pairs = (order.length - byes) / 2;
  for (let k = 0; k < pairs; k++) first.push(mkMatch(order[2 * k], order[2 * k + 1]));
  for (let i = pairs * 2; i < order.length; i++) first.push(mkMatch(order[i], null));
  first = shuffle(first);
  room.rounds = [first];
  for (let len = size / 4; len >= 1; len /= 2) room.rounds.push(Array.from({ length: len }, () => mkMatch(null, null)));
  room.champion = null;
  first.forEach((m, k) => { if (!m.b) { m.bye = true; m.winner = 'a'; advance(room, 0, k); } });
}

function advance(room, r, k) {
  const m = room.rounds[r][k];
  const w = m[m.winner];
  if (r + 1 < room.rounds.length) room.rounds[r + 1][k >> 1][k % 2 ? 'b' : 'a'] = w;
  else room.champion = w;
}

function nextMatch(room) {
  for (let r = 0; r < room.rounds.length; r++)
    for (let k = 0; k < room.rounds[r].length; k++) {
      const m = room.rounds[r][k];
      if (!m.winner && m.a && m.b) return [r, k];
    }
  return null;
}

function startNext(room) {
  clearTimer(room);
  const nx = nextMatch(room);
  room.playback = idlePlayback();
  if (!nx) { room.phase = 'done'; room.cur = null; room.match = null; return; }
  room.cur = nx;
  room.match = { stage: 'listen', votes: {}, listened: { a: 0, b: 0 }, result: null, resultId: null };
}

// ---------- playback ----------
function clearTimer(room) { if (room.timer) { clearTimeout(room.timer); room.timer = null; } }
function settle(room) {
  const pb = room.playback;
  if (!pb.playing || !room.match) return;
  const now = Date.now();
  const el = (now - pb.at) / 1000;
  pb.position += el;
  room.match.listened[pb.song] = Math.min(room.settings.listenSeconds, room.match.listened[pb.song] + el);
  pb.at = now;
}
function stopPlayback(room) { settle(room); room.playback.playing = false; clearTimer(room); }

// ---------- voting ----------
function onlinePlayers(room) { return [...room.players.values()].filter((p) => p.sockets.size > 0); }
function allVoted(room) {
  const online = onlinePlayers(room);
  return online.length > 0 && online.every((p) => room.match.votes[p.id]);
}
function closeVoting(room) {
  const m = room.match;
  const [r, k] = room.cur;
  const bm = room.rounds[r][k];
  const counts = { a: 0, b: 0 };
  for (const v of Object.values(m.votes)) counts[v]++;
  let winner;
  let tie = false;
  if (counts.a > counts.b) winner = 'a';
  else if (counts.b > counts.a) winner = 'b';
  else { tie = true; winner = crypto.randomInt(2) ? 'a' : 'b'; }
  Object.assign(bm, { winner, counts, tie });
  m.stage = 'result';
  m.result = { winner, tie, counts };
  m.resultId = uid();
  advance(room, r, k);
}

// ---------- connections ----------
function roomOf(socket) { const d = socket.data || {}; const room = d.code && rooms.get(d.code); return room && room.players.has(d.pid) ? room : null; }
function hostRoom(socket) { const room = roomOf(socket); return room && room.hostId === socket.data.pid ? room : null; }

function attach(socket, room, pid, name) {
  let p = room.players.get(pid);
  if (!p) { p = { id: pid, name, sockets: new Set() }; room.players.set(pid, p); } else if (name) p.name = name;
  p.sockets.add(socket.id);
  socket.data = { code: room.code, pid };
  socket.join(room.code);
  room.emptySince = null;
}
function detach(socket) {
  const room = roomOf(socket);
  if (!room) { socket.data = {}; return; }
  const p = room.players.get(socket.data.pid);
  p.sockets.delete(socket.id);
  socket.leave(room.code);
  socket.data = {};
  if (!onlinePlayers(room).length) room.emptySince = Date.now();
  else if (room.match && room.match.stage === 'voting' && Object.keys(room.match.votes).length && allVoted(room)) closeVoting(room);
  broadcast(room);
}

io.on('connection', (socket) => {
  socket.data = {};

  socket.on('timesync', (_d, ack) => reply(ack, Date.now()));

  socket.on('create', (d = {}, ack) => {
    const name = cleanName(d.name);
    if (!name) return reply(ack, { error: 'Enter your name.' });
    if (isBanned(name)) return reply(ack, { error: BANNED_MSG });
    if (!validId(d.pid)) return reply(ack, { error: 'Something went wrong. Refresh the page.' });
    detach(socket);
    const room = createRoom(d.pid);
    attach(socket, room, d.pid, name);
    reply(ack, { ok: true, code: room.code });
    broadcast(room);
  });

  socket.on('join', (d = {}, ack) => {
    const room = rooms.get(String(d.code || '').trim().toUpperCase());
    if (!room) return reply(ack, { error: 'Room not found. Check the code.' });
    if (!validId(d.pid)) return reply(ack, { error: 'Something went wrong. Refresh the page.' });
    const name = cleanName(d.name);
    const existing = room.players.get(d.pid);
    if (!existing && !name) return reply(ack, { error: 'Enter your name.' });
    if (isBanned(name) || (existing && isBanned(existing.name))) return reply(ack, { error: BANNED_MSG });
    if (!existing && room.players.size >= LIMITS.maxPlayers) return reply(ack, { error: 'This room is full.' });
    detach(socket);
    attach(socket, room, d.pid, name);
    reply(ack, { ok: true, code: room.code });
    broadcast(room);
  });

  socket.on('leave', () => detach(socket));
  socket.on('disconnect', () => detach(socket));

  socket.on('settings', (s = {}) => {
    const room = hostRoom(socket);
    if (!room || room.phase !== 'lobby') return;
    const st = room.settings;
    st.songsPerPlayer = clamp(s.songsPerPlayer, 1, LIMITS.maxSongsPerPlayer, st.songsPerPlayer);
    st.listenSeconds = clamp(s.listenSeconds, LIMITS.minListen, LIMITS.maxListen, st.listenSeconds);
    const counts = {};
    room.songs = room.songs.filter((x) => (counts[x.owner] = (counts[x.owner] || 0) + 1) <= st.songsPerPlayer);
    broadcast(room);
  });

  socket.on('addSong', async (url, ack) => {
    const room = roomOf(socket);
    const pid = socket.data.pid;
    if (!room || room.phase !== 'lobby') return reply(ack, { error: 'Songs can only be added before the battle starts.' });
    const full = () => room.songs.filter((s) => s.owner === pid).length >= room.settings.songsPerPlayer;
    if (full()) return reply(ack, { error: `You can only add ${room.settings.songsPerPlayer} song(s).` });
    const parsed = parseLink(url);
    if (!parsed) return reply(ack, { error: "That doesn't look like a Spotify or YouTube song link. You can also just type the song name." });
    const dupe = () => room.songs.some((s) => s.kind === parsed.kind && s.mediaId === parsed.mediaId);
    if (dupe()) return reply(ack, { error: 'That song is already in this battle. Pick another one!' });
    const song = { id: uid(), owner: pid, ...parsed, title: parsed.kind === 'spotify' ? 'Spotify song' : 'YouTube song', artist: '', thumb: '' };
    const cached = (parsed.kind === 'spotify' ? trackCache : ytInfo).get(parsed.mediaId);
    if (cached) Object.assign(song, { title: cached.title, artist: cached.artist, thumb: cached.thumb });
    else await fetchInfo(song);
    song.thumb = bigThumb(song);
    if (room.phase !== 'lobby' || full() || dupe() || !room.players.has(pid)) return reply(ack, { error: "Couldn't add that song. Try again." });
    room.songs.push(song);
    broadcast(room);
    reply(ack, { ok: true });
  });

  let lastSearch = 0;
  socket.on('search', async (q, ack) => {
    q = String(q || '').trim().slice(0, 100);
    if (q.length < 2) return reply(ack, { results: [] });
    const now = Date.now();
    if (now - lastSearch < 1500) return reply(ack, { error: 'Slow down a little 🙂' });
    lastSearch = now;
    try { reply(ack, await searchSongs(q)); } catch (err) {
      console.warn('search failed:', err.message);
      reply(ack, { error: 'Search is not working right now. Paste a link instead.' });
    }
  });

  socket.on('removeSong', (id) => {
    const room = roomOf(socket);
    if (!room || room.phase !== 'lobby') return;
    const before = room.songs.length;
    room.songs = room.songs.filter((s) => !(s.id === id && s.owner === socket.data.pid));
    if (room.songs.length !== before) broadcast(room);
  });

  socket.on('startGame', (_d, ack) => {
    const room = hostRoom(socket);
    if (!room || room.phase !== 'lobby') return reply(ack, { error: 'Only the host can start.' });
    if (room.songs.length < 2) return reply(ack, { error: 'You need at least 2 songs to start.' });
    buildBracket(room);
    room.phase = 'battle';
    startNext(room);
    broadcast(room);
    reply(ack, { ok: true });
  });

  socket.on('control', (msg = {}) => {
    const room = hostRoom(socket);
    if (!room || room.phase !== 'battle' || !room.match || room.match.stage !== 'listen') return;
    const pb = room.playback;
    const a = msg.action;
    if (a === 'select' && (msg.song === 'a' || msg.song === 'b')) {
      if (pb.song === msg.song) return;
      stopPlayback(room);
      pb.pos[pb.song] = pb.position;
      pb.song = msg.song;
      pb.position = pb.pos[msg.song] || 0;
      pb.at = Date.now();
    } else if (a === 'play') {
      const left = room.settings.listenSeconds - room.match.listened[pb.song];
      if (left <= 0.05 || pb.playing) return;
      pb.playing = true;
      pb.at = Date.now();
      room.timer = setTimeout(() => {
        room.timer = null;
        if (!room.match) return;
        settle(room);
        room.playback.playing = false;
        room.match.listened[room.playback.song] = room.settings.listenSeconds;
        broadcast(room);
      }, left * 1000);
    } else if (a === 'pause') {
      if (!pb.playing) return;
      stopPlayback(room);
    } else if (a === 'seek') {
      settle(room);
      pb.position = Math.max(0, Math.min(3600, Number(msg.position) || 0));
      pb.at = Date.now();
    } else if (a === 'openVoting') {
      stopPlayback(room);
      room.match.stage = 'voting';
    } else return;
    broadcast(room);
  });

  socket.on('vote', (choice) => {
    const room = roomOf(socket);
    if (!room || !room.match || room.match.stage !== 'voting') return;
    if (choice !== 'a' && choice !== 'b') return;
    room.match.votes[socket.data.pid] = choice;
    if (allVoted(room)) closeVoting(room);
    broadcast(room);
  });

  socket.on('closeVoting', () => {
    const room = hostRoom(socket);
    if (!room || !room.match || room.match.stage !== 'voting') return;
    closeVoting(room);
    broadcast(room);
  });

  socket.on('next', () => {
    const room = hostRoom(socket);
    if (!room || !room.match || room.match.stage !== 'result') return;
    startNext(room);
    broadcast(room);
  });

  socket.on('restart', () => {
    const room = hostRoom(socket);
    if (!room || room.phase !== 'done') return;
    clearTimer(room);
    Object.assign(room, { phase: 'lobby', songs: [], rounds: [], cur: null, champion: null, match: null, playback: idlePlayback() });
    broadcast(room);
  });
});

// Remove rooms nobody has been in for 30 minutes.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.emptySince && now - room.emptySince > 30 * 60 * 1000) { clearTimer(room); rooms.delete(code); }
  }
}, 5 * 60 * 1000).unref();

server.listen(PORT, () => console.log(`BattleXListen running on http://localhost:${PORT}`));
