'use strict';
/* global io, YT */
const socket = io();
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function makeId() {
  if (window.crypto && crypto.randomUUID && window.isSecureContext) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}
const pid = localStorage.getItem('bxl-pid') || makeId();
localStorage.setItem('bxl-pid', pid);

let S = null;            // latest room state from the server
let offset = 0;          // server clock - local clock (ms)
let soundOn = false;     // browsers only allow sound after a tap
let showBracket = false;
const animated = new Set();
const seenSongs = new Set();
const errors = { home: '', song: '' };
const search = { q: '', results: [], loading: false, error: '', seq: 0, timer: null };
const looksLikeLink = (s) => /^(https?:\/\/|spotify:|www\.|open\.spotify|youtu)/i.test(String(s).trim());
const urlRoom = (new URLSearchParams(location.search).get('room') || '').toUpperCase();

// ---------- small helpers ----------
const serverNow = () => Date.now() + offset;
const fmt = (sec) => { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const isHost = () => S && S.hostId === S.you;
const nameOf = (id) => (S.players.find((p) => p.id === id) || {}).name || 'Someone';
const curMatch = () => (S && S.cur ? S.rounds[S.cur[0]][S.cur[1]] : null);
const shareLink = () => `${location.origin}${location.pathname}?room=${S.code}`;
const LOST = 'Lost connection to the game. Refresh the page (F5).';
const emit = (ev, data) => new Promise((res) => {
  socket.timeout(10000).emit(ev, data, (err, reply) => res(err ? { error: LOST } : reply));
});
function livePos() {
  const pb = S.playback;
  return pb.position + (pb.playing ? (serverNow() - pb.at) / 1000 : 0);
}
function parseTime(str) {
  str = String(str || '').trim();
  if (!str) return null;
  const parts = str.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((t, n) => t * 60 + n, 0);
}
function roundName(r) {
  const left = S.rounds.length - r;
  if (left === 1) return 'Final';
  if (left === 2) return 'Semifinals';
  if (left === 3) return 'Quarterfinals';
  return `Round of ${2 ** left}`;
}
function hash(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }
function avatar(id, cls = '') {
  const n = nameOf(id);
  return `<span class="avatar a${hash(id) % 3} ${cls}">${esc((n.trim()[0] || '?').toUpperCase())}</span>`;
}

// ---------- custom icons (hand-drawn SVG, colored with the game's gradients) ----------
const ICONS = {
  trophy: '<svg viewBox="0 0 64 64" class="ico"><path d="M20 8h24v12c0 9.4-5.4 17-12 17S20 29.4 20 20z" fill="url(#gWarm)"/><path d="M20.5 12H13c0 9 4.5 13.5 9.5 14.5M43.5 12H51c0 9-4.5 13.5-9.5 14.5" fill="none" stroke="url(#gWarm)" stroke-width="3.6" stroke-linecap="round"/><path d="M29 36h6l1.6 9h-9.2z" fill="url(#gWarmDeep)"/><rect x="21" y="45" width="22" height="5" rx="2" fill="url(#gWarm)"/><rect x="16" y="50" width="32" height="8" rx="3" fill="url(#gColdDeep)"/><rect x="24" y="52.5" width="16" height="3" rx="1.5" fill="url(#gCold)"/><path d="M25 12.5c0 8 1.6 13 4.2 16" stroke="#fff" stroke-opacity=".55" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M33.5 14.5l1.9 3.9 4.3.6-3.1 3 .7 4.3-3.8-2-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="#fff" fill-opacity=".92"/></svg>',
  crown: '<svg viewBox="0 0 64 48" class="ico"><path d="M6 37 9.5 9l13 14L32 3l9.5 20 13-14L58 37z" fill="url(#gWarm)" stroke="#fff" stroke-opacity=".3" stroke-width="1.5" stroke-linejoin="round"/><rect x="6" y="37" width="52" height="8" rx="3" fill="url(#gWarmDeep)"/><circle cx="32" cy="27" r="4.5" fill="url(#gCold)" stroke="#fff" stroke-opacity=".6"/><circle cx="18" cy="30" r="2.8" fill="#fff" fill-opacity=".9"/><circle cx="46" cy="30" r="2.8" fill="#fff" fill-opacity=".9"/><circle cx="9.5" cy="9" r="2.6" fill="#fff"/><circle cx="32" cy="3.5" r="2.6" fill="#fff"/><circle cx="54.5" cy="9" r="2.6" fill="#fff"/></svg>',
  headphones: '<svg viewBox="0 0 64 64" class="ico"><path d="M10 38v-6a22 22 0 0 1 44 0v6" fill="none" stroke="url(#gCold)" stroke-width="5.5" stroke-linecap="round"/><rect x="5" y="35" width="15" height="22" rx="6.5" fill="url(#gCold)"/><rect x="44" y="35" width="15" height="22" rx="6.5" fill="url(#gWarm)"/><rect x="9" y="39" width="4.5" height="13" rx="2.2" fill="#fff" fill-opacity=".45"/><rect x="48" y="39" width="4.5" height="13" rx="2.2" fill="#fff" fill-opacity=".45"/></svg>',
  note: '<svg viewBox="0 0 64 64" class="ico"><path d="M24 45V15l27-7v31" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/><path d="M24 23l27-7" stroke="currentColor" stroke-width="5"/><ellipse cx="16.5" cy="46" rx="8.5" ry="7" fill="currentColor"/><ellipse cx="43.5" cy="40" rx="8.5" ry="7" fill="currentColor"/></svg>',
  speaker: '<svg viewBox="0 0 64 64" class="ico"><path d="M8 24h10l14-12v40L18 40H8z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path class="w1" d="M40 24a11 11 0 0 1 0 16" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/><path class="w2" d="M46.5 16.5a21 21 0 0 1 0 31" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/></svg>',
  play: '<svg viewBox="0 0 24 24" class="ico"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" class="ico"><rect x="6" y="5" width="4.5" height="14" rx="1.5" fill="currentColor"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.5" fill="currentColor"/></svg>',
  back: '<svg viewBox="0 0 24 24" class="ico"><path d="M11.5 6.5 5 12l6.5 5.5zM19.5 6.5 13 12l6.5 5.5z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  fwd: '<svg viewBox="0 0 24 24" class="ico"><path d="M12.5 6.5 19 12l-6.5 5.5zM4.5 6.5 11 12l-6.5 5.5z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  x: '<svg viewBox="0 0 24 24" class="ico"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>',
  search: '<svg viewBox="0 0 24 24" class="ico"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.6"/><path d="M15.5 15.5l5 5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
  link: '<svg viewBox="0 0 24 24" class="ico"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  copy: '<svg viewBox="0 0 24 24" class="ico"><rect x="8" y="8" width="12" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M16 5.5A2.5 2.5 0 0 0 13.5 3H6a3 3 0 0 0-3 3v7.5A2.5 2.5 0 0 0 5.5 16" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
  users: '<svg viewBox="0 0 24 24" class="ico"><circle cx="9" cy="8" r="3.6" fill="currentColor"/><path d="M2.5 20c.6-4 3.2-6 6.5-6s5.9 2 6.5 6z" fill="currentColor"/><circle cx="17" cy="9" r="2.8" fill="currentColor" opacity=".6"/><path d="M16 14.2c3 .2 5 2 5.5 5.8h-4" fill="currentColor" opacity=".6"/></svg>',
  clock: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  vote: '<svg viewBox="0 0 24 24" class="ico"><path d="M7 11V20H4V11zM9.5 20h7.7a2 2 0 0 0 2-1.6l1.2-6A2 2 0 0 0 18.4 10H14l.8-3.8A1.8 1.8 0 0 0 13 4l-3.5 6.4z" fill="currentColor"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" class="ico bolt"><path d="M13.5 2 4 14h7l-1.5 8L19 10h-7z" fill="url(#gWarm)" stroke="#fff" stroke-opacity=".5" stroke-width=".8" stroke-linejoin="round"/></svg>',
  grid: '<svg viewBox="0 0 24 24" class="ico"><path d="M3 5h5v4H3zM3 15h5v4H3zM8 7h4v10H8M12 12h4M16 9h5v6h-5z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>',
  exit: '<svg viewBox="0 0 24 24" class="ico"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M9 8l-4 4 4 4M5 12h10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
const icon = (n, cls = '') => (cls ? ICONS[n].replace('class="ico', `class="ico ${cls}`) : ICONS[n]);

// ---------- sharp cover pictures ----------
// YouTube: try the HD picture first and fall back if a video doesn't have one.
const YT_SIZES = ['maxresdefault', 'sddefault', 'hqdefault'];
const bestThumb = new Map();
function coverSrc(s) {
  if (s.kind === 'youtube') return bestThumb.get(s.mediaId) || `https://i.ytimg.com/vi/${s.mediaId}/maxresdefault.jpg`;
  return s.thumb || '';
}
function art(s) {
  const src = coverSrc(s);
  if (!src) return `<div class="noart">${icon('note')}</div>`;
  const yt = s.kind === 'youtube' ? `data-yt="${esc(s.mediaId)}"` : '';
  return `<img src="${esc(src)}" ${yt} alt="" decoding="async" onload="fixThumb(this)" onerror="fixThumb(this,true)">`;
}
window.fixThumb = (img, failed) => {
  const id = img.dataset.yt;
  if (!id) { if (failed) img.replaceWith(Object.assign(document.createElement('div'), { className: 'noart', innerHTML: icon('note') })); return; }
  const cur = YT_SIZES.findIndex((n) => img.src.includes(`/${n}.`));
  // A missing HD picture comes back as a tiny 120px grey placeholder.
  if (failed || (img.naturalWidth && img.naturalWidth <= 120)) {
    const next = YT_SIZES[cur + 1];
    if (next) img.src = `https://i.ytimg.com/vi/${id}/${next}.jpg`;
    return;
  }
  bestThumb.set(id, img.src);
  if (cur >= 1) img.style.transform = 'scale(1.34)'; // these sizes have black bars
};

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.hidden = true; void t.offsetWidth;
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
}
function confetti(n = 44) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 110 + Math.random() * 220;
    const x = Math.cos(ang) * dist;
    const y = Math.sin(ang) * dist * 0.7 + 90 + Math.random() * 110;
    out += `<i class="c${i % 3}${i % 4 === 0 ? ' s' : ''}" style="--x:${x.toFixed(0)}px;--y:${y.toFixed(0)}px;--rot:${(Math.random() * 900 - 450).toFixed(0)}deg;--dl:${(Math.random() * 0.3).toFixed(2)}s"></i>`;
  }
  return `<div class="confetti">${out}</div>`;
}
function rain(n = 34) {
  let out = '';
  for (let i = 0; i < n; i++) {
    out += `<i class="c${i % 3}" style="left:${(Math.random() * 100).toFixed(1)}%;animation-duration:${(3 + Math.random() * 4).toFixed(1)}s;animation-delay:${(Math.random() * -6).toFixed(1)}s;--rot:${(Math.random() * 900).toFixed(0)}deg"></i>`;
  }
  return `<div class="rain">${out}</div>`;
}
const CRACK = '<svg class="crack" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M48 0 L52 18 L44 30 L55 44 L47 58 L58 73 L50 100"/><path d="M52 18 L70 24 L84 20"/><path d="M44 30 L28 34 L14 30"/><path d="M55 44 L72 52 L90 50"/><path d="M47 58 L30 66 L12 64"/></svg>';

// ---------- clock sync & connection ----------
async function syncClock() {
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const t0 = Date.now();
    const st = await emit('timesync');
    const t1 = Date.now();
    if (typeof st !== 'number') return;
    if (t1 - t0 < best) { best = t1 - t0; offset = st + (t1 - t0) / 2 - t1; }
  }
}
setInterval(() => { if (socket.connected) syncClock(); }, 30000);

socket.on('connect', () => {
  syncClock();
  const saved = localStorage.getItem('bxl-room');
  if (saved) {
    emit('join', { code: saved, pid }).then((res) => {
      if (res && res.error && res.error !== LOST) {
        localStorage.removeItem('bxl-room');
        if (S) errors.home = 'That room has closed (the site was restarted or updated). Create a new room.';
        S = null;
        history.replaceState(null, '', location.pathname);
        render();
      }
    });
  }
});
socket.on('disconnect', () => { if (S) toast('Connection lost. Reconnecting…'); });
socket.on('state', (st) => {
  if (S && S.phase !== st.phase) showBracket = false;
  S = st;
  render();
  syncMedia();
});

// ---------- views ----------
function homeView() {
  const name = esc(localStorage.getItem('bxl-name') || '');
  const bars = Array.from({ length: 28 }, (_, i) => `<i style="--h:${(10 + Math.abs(Math.sin(i * 1.7)) * 28).toFixed(0)}px;animation-delay:${(i * -0.09).toFixed(2)}s"></i>`).join('');
  return `
  <div class="hero">
    <div class="badge-ico rise">${icon('headphones')}</div>
    <h1 class="logo rise" style="--i:1"><span class="bx">Battle</span><span class="x">X</span><span class="lx">Listen</span></h1>
    <p class="tagline rise" style="--i:2">Bring your songs. Battle your friends. Let the votes decide.</p>
    <div class="eqbar rise" style="--i:3">${bars}</div>
    <div class="chips rise" style="--i:4">
      <span class="chip">${icon('users')} 2 to 32 players</span>
      <span class="chip">${icon('headphones')} Host controls the music</span>
      <span class="chip">${icon('vote')} Live voting</span>
      <span class="chip">${icon('trophy')} Full bracket</span>
    </div>
  </div>
  <div class="grid2">
    <form class="panel glow rise" style="--i:5" data-form="join">
      <h2>Join a battle</h2>
      <label>Room code<input id="joinCode" maxlength="5" autocomplete="off" value="${esc(urlRoom)}" placeholder="ABCDE"></label>
      <label>Your name<input id="joinName" maxlength="20" autocomplete="off" value="${name}" placeholder="Your name"></label>
      <button class="btn cold wide">Join room ${icon('arrow')}</button>
    </form>
    <form class="panel glow rise" style="--i:6" data-form="create">
      <h2>Host a battle</h2>
      <label>Your name<input id="createName" maxlength="20" autocomplete="off" value="${name}" placeholder="Your name"></label>
      <p class="muted small">You'll get a link to send to your friends. As the host you control the music, and you play too.</p>
      <button class="btn wide">Create room ${icon('arrow')}</button>
    </form>
  </div>
  ${errors.home ? `<p class="err center">${esc(errors.home)}</p>` : ''}
  ${localStorage.getItem('bxl-room') && !socket.connected ? '<p class="muted center dots">Reconnecting</p>' : ''}`;
}

function topView() {
  if (!S) return '';
  return `<div class="topbar">
    <div class="logo sm"><span class="bx">Battle</span><span class="x">X</span><span class="lx">Listen</span></div>
    <span class="chip">Room <b>${esc(S.code)}</b></span>
    <div class="spacer"></div>
    ${S.phase === 'battle' ? `<button class="btn ghost sm ${showBracket ? 'on' : ''}" data-act="bracket">${showBracket ? `${icon('arrow')} Back to battle` : `${icon('grid')} Bracket`}</button>` : ''}
    <button class="btn ghost sm" data-act="leave">${icon('exit')} Leave</button>
  </div>`;
}

function lobbyView() {
  const host = isHost();
  const st = S.settings;
  const mine = Object.values(S.songs).filter((s) => s.owner === S.you);
  const total = S.players.reduce((n, p) => n + p.count, 0);
  const songsHtml = mine.map((s) => {
    const fresh = !seenSongs.has(s.id);
    seenSongs.add(s.id);
    return `<li class="${fresh ? 'pop' : ''}"><div class="thumb">${art(s)}</div>
      <div class="meta"><div class="title">${esc(s.title)}</div><div class="muted small">${s.artist ? `${esc(s.artist)} · ` : ''}${s.kind === 'spotify' ? 'Spotify' : 'YouTube'}</div></div>
      <button class="btn ghost sm" data-act="removeSong" data-id="${esc(s.id)}" title="Remove">${icon('x')}</button></li>`;
  }).join('');
  return `<div class="grid2">
    <section class="panel glow rise">
      <h2>Lobby</h2>
      <label>Invite your friends with this link
        <div class="share"><input id="shareLink" readonly value="${esc(shareLink())}"><button class="btn cold" data-act="copy">${icon('copy')} Copy</button></div>
      </label>
      <p class="muted small">…or tell them the room code <b class="code">${esc(S.code)}</b></p>
      <h3>Players · ${S.players.length}</h3>
      <ul class="players">${S.players.map((p) => `
        <li class="${p.online ? '' : 'off'}">
          ${avatar(p.id)}
          <span class="pname">${esc(p.name)}${p.id === S.hostId ? '<span class="tag">HOST</span>' : ''} ${p.id === S.you ? '<span class="you">(you)</span>' : ''}</span>
          <span class="pcount ${p.count >= st.songsPerPlayer ? 'full' : ''}"><span class="meter"><i style="width:${Math.min(100, (p.count / st.songsPerPlayer) * 100)}%"></i></span>${p.count}/${st.songsPerPlayer}</span>
        </li>`).join('')}
      </ul>
      ${host ? `
        <h3>Game settings</h3>
        <div class="settings">
          <label>Songs per player<input id="setSongs" data-setting type="number" min="1" max="16" value="${st.songsPerPlayer}"></label>
          <label>Seconds per song<input id="setSecs" data-setting type="number" min="5" max="300" step="5" value="${st.listenSeconds}"></label>
        </div>
        <button class="btn wide big" data-act="start" ${total < 2 ? 'disabled' : ''}>${icon('bolt')} Start the battle · ${total} song${total === 1 ? '' : 's'}</button>`
      : `
        <div class="rules"><div><b>${st.songsPerPlayer}</b>song${st.songsPerPlayer === 1 ? '' : 's'} each</div><div><b>${st.listenSeconds}s</b>per song</div></div>
        <p class="note">${icon('clock')}<span class="dots">Waiting for the host to start the battle</span></p>`}
    </section>
    <section class="panel glow rise" style="--i:1">
      <h2>Your songs <span class="muted">${mine.length}/${st.songsPerPlayer}</span></h2>
      ${mine.length < st.songsPerPlayer
        ? `<form data-form="addSong" class="addsong"><input id="songUrl" data-keep autocomplete="off" placeholder="Type a song name, or paste a Spotify / YouTube link"><button class="btn">${icon('search')} Search</button></form>
           ${searchView()}`
        : `<p class="note ok">${icon('check')} You're all set! Waiting for everyone else.</p>`}
      ${errors.song ? `<p class="err">${esc(errors.song)}</p>` : ''}
      <ul class="mysongs">${songsHtml}</ul>
      <p class="hint">Type a song name, press <b>Search</b>, then tap a song to add it. You can also paste a link from Spotify or YouTube.<br>Nobody can see your songs until the battle starts.</p>
    </section>
  </div>`;
}

function searchView() {
  if (search.loading && !search.results.length) return '<p class="muted small searching"><span class="spinner"></span> Searching…</p>';
  if (search.error) return `<p class="err">${esc(search.error)}</p>`;
  if (!search.results.length) return search.q && !looksLikeLink(search.q) ? '<p class="muted small searching">No songs found. Try other words.</p>' : '';
  return `<ul class="results">${search.results.map((t, i) => `
    <li data-act="pick" data-id="${esc(t.id)}" data-kind="${t.kind === 'youtube' ? 'youtube' : 'spotify'}" role="button" tabindex="0" style="--i:${i}">
      <div class="thumb">${t.thumb ? `<img src="${esc(t.thumb)}" alt="">` : icon('note')}</div>
      <div class="meta"><div class="title">${esc(t.title)}</div><div class="muted small">${esc(t.artist)}</div></div>
      <span class="plus">${icon('plus')}</span>
    </li>`).join('')}</ul>`;
}

function card(m, side, o = {}) {
  const s = S.songs[m[side]];
  const attrs = o.vote ? `data-act="vote" data-side="${side}" role="button" tabindex="0"` : '';
  const viz = Array.from({ length: 18 }, (_, i) => `<i style="--h:${(35 + Math.abs(Math.sin(i * 2.3 + (side === 'b' ? 1 : 0))) * 60).toFixed(0)}%;animation-delay:${(i * -0.11).toFixed(2)}s"></i>`).join('');
  return `<div class="card ${o.cls || ''}" ${attrs}>
    ${o.before || ''}
    <div class="art">${art(s)}<span class="side-tag">${side.toUpperCase()}</span><span class="disc"></span><div class="viz">${viz}</div></div>
    <div>
      <div class="title">${esc(s.title)}</div>
      ${s.artist ? `<div class="artist">${esc(s.artist)}</div>` : ''}
      <div class="owner">${avatar(s.owner, 'sm')} picked by ${esc(nameOf(s.owner))}</div>
    </div>
    ${o.extra || ''}
  </div>`;
}

function battleView() {
  if (showBracket) return `<section class="panel glow rise"><h2>Bracket</h2>${bracketView()}</section>`;
  const m = curMatch();
  const st = S.match;
  const pb = S.playback;
  const B = S.settings.listenSeconds;
  const online = S.players.filter((p) => p.online).length;
  const vs = `<div class="vs rise" style="--i:1"><span>VS</span>${icon('bolt')}</div>`;

  if (st.stage === 'listen') {
    const done = (side) => st.listened[side] >= B - 0.3;
    const extra = (side) => `
      <div class="timer">
        <span class="state">${pb.song === side && pb.playing ? `${icon('speaker')} Playing` : done(side) ? `${icon('check')} Heard` : pb.song === side ? 'Up next' : 'Waiting'}</span>
        <span><b data-left="${side}">${fmt(B - st.listened[side])}</b> left</span>
      </div>
      <div class="prog"><i data-prog="${side}" style="width:${Math.min(100, (st.listened[side] / B) * 100)}%"></i></div>`;
    const cls = (side) => `rise ${pb.song === side ? 'active' : ''} ${pb.song === side && pb.playing ? 'playing' : ''} ${done(side) ? 'done' : ''}`;
    const cards = `<div class="duel">
      ${card(m, 'a', { cls: cls('a'), extra: extra('a') })}
      ${vs}
      <div class="rise" style="--i:2;height:100%">${card(m, 'b', { cls: cls('b').replace('rise', ''), extra: extra('b') })}</div>
    </div>`;
    const soundBtn = soundOn ? '' : `<button class="btn cold wide big soundgate" data-act="sound">${icon('speaker')} Tap here to turn on sound</button>`;
    const left = B - st.listened[pb.song];
    const both = done('a') && done('b');
    const controls = isHost() ? `
      <section class="panel controls rise" style="--i:3">
        <div class="seg">
          <button class="btn ghost ${pb.song === 'a' ? 'on' : ''}" data-act="select" data-song="a">Song A</button>
          <button class="btn ghost ${pb.song === 'b' ? 'on' : ''}" data-act="select" data-song="b">Song B</button>
        </div>
        <div class="row">
          <button class="btn ghost" data-act="skip" data-by="-10">${icon('back')} 10s</button>
          ${pb.playing
            ? `<button class="btn round playing" data-act="pause" title="Pause">${icon('pause')}</button>`
            : `<button class="btn round" data-act="play" title="Play" ${left <= 0.05 ? 'disabled' : ''}>${icon('play')}</button>`}
          <button class="btn ghost" data-act="skip" data-by="10">10s ${icon('fwd')}</button>
        </div>
        <div class="row">
          <span class="pos">${icon('clock')} Song position <b data-pos>${fmt(livePos())}</b></span>
          <form data-form="jump" class="jump"><input id="jumpTo" placeholder="1:05" autocomplete="off"><button class="btn ghost sm">Jump</button></form>
        </div>
        ${left <= 0.05 && !both ? '<p class="muted small">Time is up for this song. Pick the other one.</p>' : ''}
        <button class="btn ${both ? '' : 'ghost'} wide" data-act="openVoting">${icon('vote')} ${both ? 'Open voting' : 'Skip to voting'}</button>
      </section>`
      : `<p class="note rise" style="--i:3">${icon('headphones')} The host controls the music. Sit back and listen.</p>`;
    return `${soundBtn}${cards}${controls}`;
  }

  if (st.stage === 'voting') {
    const voteBtn = (side) => `<div class="votebtn">${st.myVote === side ? `${icon('check')} Your vote` : `${icon('vote')} Vote for ${side.toUpperCase()}`}</div>`;
    const dots = Array.from({ length: online }, (_, i) => `<i class="${i < st.voted.length ? 'on' : ''}"></i>`).join('');
    return `
      <h2 class="vote-title rise">Which song wins?</h2>
      <div class="duel">
        <div class="rise" style="height:100%">${card(m, 'a', { vote: true, cls: `votable ${st.myVote === 'a' ? 'voted' : ''}`, extra: voteBtn('a') })}</div>
        ${vs}
        <div class="rise" style="--i:2;height:100%">${card(m, 'b', { vote: true, cls: `votable ${st.myVote === 'b' ? 'voted' : ''}`, extra: voteBtn('b') })}</div>
      </div>
      <div class="votecount"><div class="votedots">${dots}</div>${st.voted.length} of ${online} voted${st.myVote ? ' · tap the other song to change your vote' : ''}</div>
      ${isHost() ? '<button class="btn ghost wide" data-act="closeVoting">Close voting now</button>' : ''}`;
  }

  // result
  const res = st.result;
  const fresh = !animated.has(st.resultId);
  animated.add(st.resultId);
  const W = res.winner;
  const winDeco = `<div class="rays"></div><div class="shock"></div><div class="crown">${icon('crown')}</div><div class="stamp win">WINNER</div>${fresh ? confetti() : ''}`;
  const loseDeco = `${CRACK}<div class="stamp lose">KNOCKED OUT</div>`;
  const nextLabel = S.champion ? `${icon('trophy')} See the champion` : `Next match ${icon('arrow')}`;
  return `<div class="result ${res.tie ? 'tie' : ''} ${fresh ? '' : 'static'}">
    ${res.tie ? `<div class="coinwrap"><div class="coin land-${W}"><div class="face f1">A</div><div class="face f2">B</div></div><div class="cointext">It's a tie! Flipping a coin…</div></div>` : ''}
    <div class="duel">
      ${card(m, 'a', { cls: W === 'a' ? 'win' : 'lose', extra: W === 'a' ? winDeco : loseDeco })}
      ${vs}
      ${card(m, 'b', { cls: W === 'b' ? 'win' : 'lose', extra: W === 'b' ? winDeco : loseDeco })}
    </div>
    <p class="tally"><span class="${W === 'a' ? 'w' : ''}">${res.counts.a}</span><em>–</em><span class="${W === 'b' ? 'w' : ''}">${res.counts.b}</span></p>
    <p class="center muted">vote${res.counts.a + res.counts.b === 1 ? '' : 's'}${res.tie ? ' · decided by a coin flip' : ''}</p>
    ${isHost() ? `<button class="btn wide big" data-act="next">${nextLabel}</button>` : `<p class="note">${icon('clock')}<span class="dots">Waiting for the host to continue</span></p>`}
  </div>`;
}

function bracketView() {
  let n = 0;
  const slot = (m, side) => {
    const id = m[side];
    if (!id) return '<div class="slot tbd">To be decided</div>';
    const s = S.songs[id];
    const cls = m.winner ? (m.winner === side ? 'w' : 'l') : '';
    return `<div class="slot ${cls}"><div class="thumb">${art(s)}</div><div class="sx"><span class="st">${esc(s.title)}</span><span class="so">${esc(nameOf(s.owner))}</span></div>${m.counts ? `<b>${m.counts[side]}</b>` : ''}</div>`;
  };
  const cols = S.rounds.map((rd, r) => `
    <div class="col"><div class="rname">${roundName(r)}</div><div class="colm">
      ${rd.map((m, k) => {
        const now = S.phase === 'battle' && S.cur && S.cur[0] === r && S.cur[1] === k;
        return `<div class="bm ${now ? 'now' : ''}" style="--i:${n++}">${slot(m, 'a')}${m.bye ? '<div class="slot bye">Free pass to the next round</div>' : slot(m, 'b')}</div>`;
      }).join('')}
    </div></div>`).join('');
  const champ = S.champion ? S.songs[S.champion] : null;
  const champCol = `<div class="col"><div class="rname">Champion</div><div class="colm"><div class="bm ${champ ? 'champ-box' : ''}" style="--i:${n}">
      ${champ ? `<div class="slot w"><span class="trophy-sm">${icon('trophy')}</span><div class="sx"><span class="st">${esc(champ.title)}</span><span class="so">${esc(nameOf(champ.owner))}</span></div></div>` : '<div class="slot tbd">To be decided</div>'}
    </div></div></div>`;
  return `<div class="bracket">${cols}${champCol}</div>`;
}

function doneView() {
  const s = S.songs[S.champion];
  const key = `champ-${S.code}-${S.champion}`;
  const fresh = !animated.has(key);
  animated.add(key);
  const wins = {};
  S.players.forEach((p) => { wins[p.id] = 0; });
  S.rounds.flat().forEach((m) => { if (m.winner && !m.bye) { const o = S.songs[m[m.winner]].owner; wins[o] = (wins[o] || 0) + 1; } });
  const board = Object.entries(wins).sort((a, b) => b[1] - a[1]);
  const top = Math.max(1, ...board.map(([, v]) => v));
  return `
    <section class="panel champ ${fresh ? '' : 'static'}">
      <div class="rays"></div>
      ${rain()}
      ${fresh ? confetti(70) : ''}
      <div class="trophy">${icon('trophy')}</div>
      <div class="clabel">CHAMPION</div>
      <div class="cart">${art(s)}</div>
      <h2 class="ctitle">${esc(s.title)}</h2>
      ${s.artist ? `<p class="muted" style="margin:0 0 8px">${esc(s.artist)}</p>` : ''}
      <div class="cby">${avatar(s.owner, 'sm')} picked by <b>${esc(nameOf(s.owner))}</b></div>
      ${isHost() ? `<div><button class="btn big" data-act="restart">${icon('bolt')} Start a new battle</button></div>` : ''}
    </section>
    <section class="panel glow"><h2>The whole tournament</h2>${bracketView()}</section>
    <section class="panel glow"><h2>Match wins</h2>
      <ul class="score">${board.map(([id, v]) => `<li>${avatar(id)}<span class="sname">${esc(nameOf(id))}</span><div class="bar"><i style="width:${(v / top) * 100}%"></i></div><b>${v}</b></li>`).join('')}</ul>
    </section>`;
}

// ---------- render ----------
function snapshotInputs() {
  const active = document.activeElement;
  const out = {};
  document.querySelectorAll('#app input').forEach((i) => {
    if (!i.id || !(i === active || i.hasAttribute('data-keep'))) return;
    let s = null; let e = null;
    try { s = i.selectionStart; e = i.selectionEnd; } catch { /* number inputs */ }
    out[i.id] = { v: i.value, f: i === active, s, e };
  });
  return out;
}
function restoreInputs(snap) {
  for (const [id, st] of Object.entries(snap)) {
    const i = document.getElementById(id);
    if (!i) continue;
    i.value = st.v;
    if (st.f) { i.focus(); try { if (st.s != null) i.setSelectionRange(st.s, st.e); } catch { /* ignore */ } }
  }
}

// Entrance animations play only when the screen changes, not on every update.
let lastView = '';
let enterTimer;
function viewKey() {
  if (!S) return 'home';
  if (S.phase === 'battle') return `battle-${showBracket}-${S.cur}-${S.match && S.match.stage}`;
  return S.phase;
}

function render() {
  const snap = snapshotInputs();
  const app = $('#app');
  const key = viewKey();
  if (key !== lastView) {
    lastView = key;
    app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => app.classList.remove('enter'), 1400);
  } else {
    // Same screen, just new data: show it right away instead of replaying the entrance.
    clearTimeout(enterTimer);
    app.classList.remove('enter');
  }
  $('#top').innerHTML = topView();
  let sub = '';
  if (S && S.phase === 'battle' && !showBracket && S.cur) {
    const [r, k] = S.cur;
    const list = S.rounds[r].filter((x) => !x.bye);
    const idx = list.indexOf(curMatch());
    const steps = list.map((_, i) => `<i class="${i < idx ? 'done' : i === idx ? 'now' : ''}"></i>`).join('');
    sub = `<div class="roundhead"><div class="rn">${roundName(r)}</div><div class="muted">Match ${idx + 1} of ${list.length}</div><div class="steps">${steps}</div></div>`;
  }
  $('#sub').innerHTML = sub;
  if (!S) app.innerHTML = homeView();
  else if (S.phase === 'lobby') app.innerHTML = lobbyView();
  else if (S.phase === 'battle') app.innerHTML = battleView();
  else app.innerHTML = doneView();
  restoreInputs(snap);
  updateAddLabel();
  $('#mediaWrap').hidden = !(S && S.phase === 'battle' && !showBracket && S.match && S.match.stage === 'listen');
  if (window.Party) Party.setActive(!S || S.phase === 'lobby'); // party beat on the main menu and lobby
  tick();
}

function tick() {
  if (!S || !S.match || S.phase !== 'battle') return;
  const pb = S.playback;
  const st = S.match;
  const B = S.settings.listenSeconds;
  const used = (side) => st.listened[side] + (pb.playing && pb.song === side ? (serverNow() - pb.at) / 1000 : 0);
  document.querySelectorAll('[data-left]').forEach((el) => { el.textContent = fmt(Math.ceil(Math.max(0, B - used(el.dataset.left)))); });
  document.querySelectorAll('[data-prog]').forEach((el) => { el.style.width = `${Math.min(100, (used(el.dataset.prog) / B) * 100)}%`; });
  const p = $('[data-pos]');
  if (p) p.textContent = fmt(livePos());
}
setInterval(tick, 250);

// Floating music notes in the background.
(function floatingNotes() {
  const box = $('#notes');
  let html = '';
  for (let i = 0; i < 16; i++) {
    const size = 16 + Math.random() * 26;
    html += `<span style="left:${(Math.random() * 100).toFixed(1)}%;width:${size.toFixed(0)}px;height:${size.toFixed(0)}px;animation-duration:${(16 + Math.random() * 18).toFixed(1)}s;animation-delay:${(Math.random() * -30).toFixed(1)}s;--spin:${(Math.random() * 120 - 60).toFixed(0)}deg">${icon('note')}</span>`;
  }
  box.innerHTML = html;
}());

// ---------- user actions ----------
const actions = {
  copy: () => {
    const done = () => toast('Link copied! Send it to your friends.');
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(shareLink()).then(done, () => $('#shareLink').select());
    else { $('#shareLink').select(); document.execCommand('copy'); done(); }
  },
  removeSong: (b) => socket.emit('removeSong', b.dataset.id),
  start: async () => {
    const missing = S.players.filter((p) => p.online && p.count < S.settings.songsPerPlayer);
    if (missing.length && !confirm(`${missing.map((p) => p.name).join(', ')} still ${missing.length === 1 ? 'has' : 'have'} songs to add. Start anyway?`)) return;
    const r = await emit('startGame');
    if (r && r.error) toast(r.error);
  },
  sound: () => { soundOn = true; primeMedia(); render(); syncMedia(true); },
  select: (b) => socket.emit('control', { action: 'select', song: b.dataset.song }),
  play: () => { soundOn = true; socket.emit('control', { action: 'play' }); },
  pause: () => socket.emit('control', { action: 'pause' }),
  skip: (b) => socket.emit('control', { action: 'seek', position: Math.max(0, livePos() + Number(b.dataset.by)) }),
  openVoting: () => socket.emit('control', { action: 'openVoting' }),
  vote: (b) => socket.emit('vote', b.dataset.side),
  closeVoting: () => socket.emit('closeVoting'),
  next: () => socket.emit('next'),
  restart: () => { if (confirm('Start a new battle with the same players? Everyone will pick new songs.')) socket.emit('restart'); },
  bracket: () => { showBracket = !showBracket; render(); },
  leave: () => {
    if (!confirm('Leave this room?')) return;
    socket.emit('leave');
    localStorage.removeItem('bxl-room');
    S = null; showBracket = false;
    history.replaceState(null, '', location.pathname);
    pauseAll(); render();
  },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  e.preventDefault();
  if (actions[b.dataset.act]) actions[b.dataset.act](b);
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-act][role=button]')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-setting]') && isHost()) {
    socket.emit('settings', { songsPerPlayer: $('#setSongs').value, listenSeconds: $('#setSecs').value });
  }
});
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  const kind = f.dataset.form;
  if (kind === 'create' || kind === 'join') {
    soundOn = true;
    primeMedia();
    const name = $(kind === 'create' ? '#createName' : '#joinName').value.trim();
    if (name) localStorage.setItem('bxl-name', name);
    const payload = { name, pid };
    if (kind === 'join') payload.code = $('#joinCode').value.trim().toUpperCase();
    const res = await emit(kind, payload);
    if (res.error) { errors.home = res.error; render(); return; }
    errors.home = '';
    localStorage.setItem('bxl-room', res.code);
    history.replaceState(null, '', `?room=${res.code}`);
  } else if (kind === 'addSong') {
    const value = $('#songUrl').value.trim();
    if (!value) return;
    if (looksLikeLink(value)) addSongUrl(value);
    else if (search.q === value && (search.results.length || search.loading)) return; // already showing these results
    else runSearch(value, true);
  } else if (kind === 'jump') {
    const t = parseTime($('#jumpTo').value);
    if (t == null) { toast('Type a time like 1:05'); return; }
    socket.emit('control', { action: 'seek', position: t });
    $('#jumpTo').value = '';
  }
});

// ---------- adding songs: search by name or paste a link ----------
let adding = false;
async function addSongUrl(url) {
  if (adding) return;
  adding = true;
  const btn = $('form[data-form=addSong] button');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'; }
  const res = await emit('addSong', url);
  adding = false;
  errors.song = res.error || '';
  if (!res.error) Object.assign(search, { q: '', results: [], error: '', loading: false });
  render();
  if (!res.error && $('#songUrl')) { $('#songUrl').value = ''; $('#songUrl').focus(); updateAddLabel(); }
}

async function runSearch(q, now = false) {
  clearTimeout(search.timer);
  q = q.trim();
  search.q = q;
  if (q.length < 2 || looksLikeLink(q)) {
    Object.assign(search, { results: [], error: '', loading: false });
    render();
    return;
  }
  search.loading = true;
  search.results = [];
  render();
  search.timer = setTimeout(async () => {
    const seq = ++search.seq;
    const res = await emit('search', q);
    if (seq !== search.seq) return; // a newer search started
    search.loading = false;
    search.error = res.error || '';
    search.results = res.results || [];
    render();
  }, now ? 0 : 350);
}

const songLink = (t) => (t.kind === 'youtube'
  ? `https://www.youtube.com/watch?v=${t.id}`
  : `https://open.spotify.com/track/${t.id}`);

// The button says "Add" for a pasted link and "Search" for a song name.
function updateAddLabel() {
  const i = $('#songUrl');
  const b = $('form[data-form=addSong] button');
  if (!i || !b || adding) return;
  const want = looksLikeLink(i.value) ? 'add' : 'search';
  if (b.dataset.mode === want) return;
  b.dataset.mode = want;
  b.innerHTML = want === 'add' ? `${icon('plus')} Add` : `${icon('search')} Search`;
}
document.addEventListener('input', (e) => {
  if (e.target.id !== 'songUrl') return;
  if (errors.song) { errors.song = ''; const er = $('#app .err'); if (er) er.remove(); }
  updateAddLabel();
});
actions.pick = (li) => addSongUrl(songLink({ id: li.dataset.id, kind: li.dataset.kind }));

// ---------- music players (synced to the host) ----------
const media = {
  ytApi: false, yt: null, ytReady: false, ytId: null,
  spApi: null, sp: null, spReady: false, spUri: null, spStarted: false, spLoadedAt: 0, spPos: 0, spDur: 0,
  cur: null, lastKey: '', retry: null,
};
window.onYouTubeIframeAPIReady = () => { media.ytApi = true; syncMedia(true); };
window.onSpotifyIframeApiReady = (api) => { media.spApi = api; syncMedia(true); };

// Called on a tap so the browser lets this page play sound later.
function primeMedia() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) { const c = new Ctx(); c.resume().then(() => c.close()).catch(() => {}); }
  } catch { /* ignore */ }
}

function ensureLoaded(song) {
  const isYt = song.kind === 'youtube';
  $('#ytBox').hidden = !isYt;
  $('#spBox').hidden = isYt;
  if (isYt) {
    if (media.sp && media.spStarted) { try { media.sp.pause(); } catch { /* ignore */ } }
    media.cur = song;
    if (!media.ytApi) return false;
    if (!media.yt) {
      media.ytId = song.mediaId;
      media.yt = new YT.Player('ytFrame', {
        width: '100%', height: '100%', videoId: song.mediaId,
        playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, fs: 0, iv_load_policy: 3, modestbranding: 1 },
        events: {
          onReady: () => {
            media.ytReady = true;
            const vd = media.yt.getVideoData ? media.yt.getVideoData() : null;
            if (vd && vd.video_id && vd.video_id !== media.ytId) media.yt.cueVideoById(media.ytId);
            syncMedia(true);
          },
        },
      });
      return false;
    }
    if (media.ytId !== song.mediaId) { media.ytId = song.mediaId; if (media.ytReady) media.yt.cueVideoById(song.mediaId); }
    return media.ytReady;
  }
  if (media.yt && media.ytReady) { try { media.yt.pauseVideo(); } catch { /* ignore */ } }
  media.cur = song;
  if (!media.spApi) return false;
  const uri = `spotify:track:${song.mediaId}`;
  if (!media.sp) {
    if (media.spCreating) return false;
    media.spCreating = true;
    media.spUri = uri;
    media.spLoadedAt = Date.now();
    media.spApi.createController($('#spFrame'), { uri, width: '100%', height: 152 }, (ctrl) => {
      media.sp = ctrl;
      ctrl.addListener('ready', () => { media.spReady = true; syncMedia(true); });
      ctrl.addListener('playback_update', (e) => {
        media.spPos = e.data.position / 1000;
        media.spDur = e.data.duration / 1000;
      });
      setTimeout(() => { if (!media.spReady) { media.spReady = true; syncMedia(true); } }, 2000);
    });
    return false;
  }
  if (media.spUri !== uri) {
    media.spUri = uri; media.spStarted = false; media.spLoadedAt = Date.now();
    media.sp.loadUri(uri);
  }
  return media.spReady && Date.now() - media.spLoadedAt > 1200;
}

function pauseAll() {
  try { if (media.yt && media.ytReady) media.yt.pauseVideo(); } catch { /* ignore */ }
  try { if (media.sp && media.spStarted) media.sp.pause(); } catch { /* ignore */ }
}

function playAt() {
  const song = media.cur;
  const t = livePos();
  if (song.kind === 'youtube') {
    media.yt.seekTo(t, true);
    media.yt.playVideo();
  } else if (!media.spStarted) {
    media.spStarted = true;
    media.sp.play();
    if (t > 1) setTimeout(() => { try { media.sp.seek(livePos()); } catch { /* ignore */ } }, 900);
  } else {
    media.sp.seek(t);
    media.sp.resume();
  }
}

function syncMedia(force) {
  if (!S || S.phase !== 'battle' || !S.match || !S.cur) { media.lastKey = ''; pauseAll(); return; }
  const pb = S.playback;
  const song = S.songs[curMatch()[pb.song]];
  if (!song) return;
  const key = JSON.stringify([S.cur, pb.song, pb.playing, pb.position, pb.at, S.match.stage, soundOn]);
  if (!force && key === media.lastKey) return;
  media.lastKey = key;
  const ready = ensureLoaded(song);
  const shouldPlay = S.match.stage === 'listen' && pb.playing && soundOn;
  if (!shouldPlay) { pauseAll(); return; }
  if (!ready) { clearTimeout(media.retry); media.retry = setTimeout(() => syncMedia(true), 700); return; }
  try { playAt(); } catch (err) { console.warn('play failed', err); }
}

// Keep everyone's music lined up with the host.
setInterval(() => {
  if (!S || !S.match || S.match.stage !== 'listen' || !S.playback.playing || !soundOn || !media.cur) return;
  const target = livePos();
  let actual = null;
  if (media.cur.kind === 'youtube' && media.ytReady) actual = media.yt.getCurrentTime();
  else if (media.cur.kind === 'spotify' && media.spStarted && media.spDur && target < media.spDur) actual = media.spPos;
  if (actual != null && Math.abs(actual - target) > 2) syncMedia(true);
}, 3000);

render();
