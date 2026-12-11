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
function thumb(s, cls = 'thumb') {
  return s.thumb ? `<img class="${cls}" src="${esc(s.thumb)}" alt="">` : `<div class="${cls}">♪</div>`;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
function confetti(n = 36) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 90 + Math.random() * 170;
    const x = Math.cos(ang) * dist;
    const y = Math.sin(ang) * dist * 0.7 + 80 + Math.random() * 80;
    out += `<i class="c${i % 3}" style="--x:${x.toFixed(0)}px;--y:${y.toFixed(0)}px;--rot:${(Math.random() * 720 - 360).toFixed(0)}deg;--dl:${(Math.random() * 0.25).toFixed(2)}s"></i>`;
  }
  return `<div class="confetti">${out}</div>`;
}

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
  return `
  <div class="hero">
    <h1 class="logo">Battle<span>X</span><em>Listen</em></h1>
    <p class="tagline">Bring your songs. Battle your friends. Let the votes decide.</p>
  </div>
  <div class="grid2">
    <form class="panel" data-form="join">
      <h2>Join a battle</h2>
      <label>Room code<input id="joinCode" maxlength="5" autocomplete="off" value="${esc(urlRoom)}" placeholder="ABCDE"></label>
      <label>Your name<input id="joinName" maxlength="20" autocomplete="off" value="${name}" placeholder="Your name"></label>
      <button class="btn cold wide">Join room</button>
    </form>
    <form class="panel" data-form="create">
      <h2>Host a battle</h2>
      <label>Your name<input id="createName" maxlength="20" autocomplete="off" value="${name}" placeholder="Your name"></label>
      <p class="muted small">You'll get a link to send to your friends. As the host you control the music, and you play too.</p>
      <button class="btn wide">Create room</button>
    </form>
  </div>
  ${errors.home ? `<p class="err center">${esc(errors.home)}</p>` : ''}
  ${localStorage.getItem('bxl-room') && !socket.connected ? '<p class="muted center">Reconnecting…</p>' : ''}`;
}

function topView() {
  if (!S) return '';
  return `<div class="topbar">
    <div class="logo sm">Battle<span>X</span><em>Listen</em></div>
    <div class="chip">Room <b>${esc(S.code)}</b></div>
    <div class="spacer"></div>
    ${S.phase === 'battle' ? `<button class="btn ghost sm" data-act="bracket">${showBracket ? '← Back to battle' : 'Bracket'}</button>` : ''}
    <button class="btn ghost sm" data-act="leave">Leave</button>
  </div>`;
}

function lobbyView() {
  const host = isHost();
  const st = S.settings;
  const mine = Object.values(S.songs).filter((s) => s.owner === S.you);
  const total = S.players.reduce((n, p) => n + p.count, 0);
  return `<div class="grid2">
    <section class="panel">
      <h2>Lobby</h2>
      <label>Invite your friends with this link
        <div class="share"><input id="shareLink" readonly value="${esc(shareLink())}"><button class="btn cold" data-act="copy">Copy</button></div>
      </label>
      <p class="muted small">…or tell them the room code <b class="code">${esc(S.code)}</b></p>
      <h3>Players · ${S.players.length}</h3>
      <ul class="players">${S.players.map((p) => `
        <li class="${p.online ? '' : 'off'}">
          <span>${esc(p.name)}${p.id === S.hostId ? '<span class="tag">HOST</span>' : ''} ${p.id === S.you ? '<span class="you">(you)</span>' : ''}</span>
          <span class="pcount ${p.count >= st.songsPerPlayer ? 'full' : ''}">${p.count}/${st.songsPerPlayer} songs</span>
        </li>`).join('')}
      </ul>
      ${host ? `
        <h3>Game settings</h3>
        <div class="settings">
          <label>Songs per player<input id="setSongs" data-setting type="number" min="1" max="16" value="${st.songsPerPlayer}"></label>
          <label>Seconds per song<input id="setSecs" data-setting type="number" min="5" max="300" step="5" value="${st.listenSeconds}"></label>
        </div>
        <button class="btn wide big" data-act="start" ${total < 2 ? 'disabled' : ''}>Start the battle · ${total} song${total === 1 ? '' : 's'}</button>`
      : `
        <div class="rules"><div><b>${st.songsPerPlayer}</b>song${st.songsPerPlayer === 1 ? '' : 's'} each</div><div><b>${st.listenSeconds}s</b>per song</div></div>
        <p class="note">Waiting for the host to start the battle…</p>`}
    </section>
    <section class="panel">
      <h2>Your songs <span class="muted">${mine.length}/${st.songsPerPlayer}</span></h2>
      ${mine.length < st.songsPerPlayer
        ? `<form data-form="addSong" class="addsong"><input id="songUrl" data-keep autocomplete="off" placeholder="Type a song name, or paste a Spotify / YouTube link"><button class="btn">Search</button></form>
           ${searchView()}`
        : '<p class="note ok">You\'re all set! Waiting for everyone else.</p>'}
      ${errors.song ? `<p class="err">${esc(errors.song)}</p>` : ''}
      <ul class="mysongs">${mine.map((s) => `
        <li>${thumb(s)}
          <div class="meta"><div class="title">${esc(s.title)}</div><div class="muted small">${s.artist ? `${esc(s.artist)} · ` : ''}${s.kind === 'spotify' ? 'Spotify' : 'YouTube'}</div></div>
          <button class="btn ghost sm" data-act="removeSong" data-id="${esc(s.id)}" title="Remove">✕</button>
        </li>`).join('')}
      </ul>
      <p class="hint">Type a song name, press <b>Search</b>, then tap a song to add it. You can also paste a link from Spotify or YouTube.<br>Nobody can see your songs until the battle starts.</p>
    </section>
  </div>`;
}

function searchView() {
  if (search.loading && !search.results.length) return '<p class="muted small searching">Searching…</p>';
  if (search.error) return `<p class="err">${esc(search.error)}</p>`;
  if (!search.results.length) return search.q && !looksLikeLink(search.q) ? '<p class="muted small searching">No songs found. Try other words.</p>' : '';
  return `<ul class="results">${search.results.map((t) => `
    <li data-act="pick" data-id="${esc(t.id)}" data-kind="${t.kind === 'youtube' ? 'youtube' : 'spotify'}" role="button" tabindex="0">
      ${t.thumb ? `<img class="thumb" src="${esc(t.thumb)}" alt="">` : '<div class="thumb">♪</div>'}
      <div class="meta"><div class="title">${esc(t.title)}</div><div class="muted small">${esc(t.artist)}</div></div>
      <span class="plus">＋</span>
    </li>`).join('')}</ul>`;
}

function card(m, side, o = {}) {
  const s = S.songs[m[side]];
  const attrs = o.vote ? `data-act="vote" data-side="${side}" role="button" tabindex="0"` : '';
  return `<div class="card ${o.cls || ''}" ${attrs}>
    <div class="art">${s.thumb ? `<img src="${esc(s.thumb)}" alt="">` : '<div class="noart">♪</div>'}</div>
    <div>
      <div class="lbl">Song ${side.toUpperCase()}</div>
      <div class="title">${esc(s.title)}</div>
      ${s.artist ? `<div class="artist">${esc(s.artist)}</div>` : ''}
      <div class="owner">picked by ${esc(nameOf(s.owner))}</div>
    </div>
    ${o.extra || ''}
  </div>`;
}

function battleView() {
  if (showBracket) return `<section class="panel"><h2>Bracket</h2>${bracketView()}</section>`;
  const m = curMatch();
  const st = S.match;
  const pb = S.playback;
  const B = S.settings.listenSeconds;
  const online = S.players.filter((p) => p.online).length;

  if (st.stage === 'listen') {
    const done = (side) => st.listened[side] >= B - 0.3;
    const extra = (side) => `<div class="timer">
        <span>${pb.song === side && pb.playing ? '<span class="eq"><i></i><i></i><i></i><i></i></span> Playing' : done(side) ? 'Heard ✓' : pb.song === side ? 'Up next' : 'Waiting'}</span>
        <span><b data-left="${side}">${fmt(B - st.listened[side])}</b> left</span>
      </div>`;
    const cards = `<div class="duel">
      ${card(m, 'a', { cls: `${pb.song === 'a' ? 'active' : ''} ${done('a') ? 'done' : ''}`, extra: extra('a') })}
      <div class="vs">VS</div>
      ${card(m, 'b', { cls: `${pb.song === 'b' ? 'active' : ''} ${done('b') ? 'done' : ''}`, extra: extra('b') })}
    </div>`;
    const soundBtn = soundOn ? '' : '<button class="btn cold wide big" data-act="sound">🔊 Tap here to turn on sound</button>';
    const left = B - st.listened[pb.song];
    const both = done('a') && done('b');
    const controls = isHost() ? `
      <section class="panel controls">
        <div class="seg">
          <button class="btn ${pb.song === 'a' ? 'cold' : 'ghost'}" data-act="select" data-song="a">Song A</button>
          <button class="btn ${pb.song === 'b' ? 'cold' : 'ghost'}" data-act="select" data-song="b">Song B</button>
        </div>
        <div class="row">
          <button class="btn ghost" data-act="skip" data-by="-10">−10s</button>
          ${pb.playing
            ? '<button class="btn big" data-act="pause">⏸ Pause</button>'
            : `<button class="btn big" data-act="play" ${left <= 0.05 ? 'disabled' : ''}>${left <= 0.05 ? 'Time\'s up' : '▶ Play'}</button>`}
          <button class="btn ghost" data-act="skip" data-by="10">+10s</button>
        </div>
        <div class="row">
          <span class="muted">Song position <b data-pos>${fmt(livePos())}</b></span>
          <form data-form="jump" class="jump"><input id="jumpTo" placeholder="1:05" autocomplete="off"><button class="btn ghost sm">Jump</button></form>
        </div>
        <button class="btn ${both ? '' : 'ghost'} wide" data-act="openVoting">${both ? 'Open voting →' : 'Skip to voting'}</button>
      </section>`
      : '<p class="note listen-note">🎧 The host controls the music. Sit back and listen.</p>';
    return `${soundBtn}${cards}${controls}`;
  }

  if (st.stage === 'voting') {
    return `
      <h2 class="center">Which song wins? Tap to vote</h2>
      <div class="duel">
        ${card(m, 'a', { vote: true, cls: `votable ${st.myVote === 'a' ? 'voted' : ''}`, extra: `<div class="votebtn">${st.myVote === 'a' ? '✓ Your vote' : 'Vote for A'}</div>` })}
        <div class="vs">VS</div>
        ${card(m, 'b', { vote: true, cls: `votable ${st.myVote === 'b' ? 'voted' : ''}`, extra: `<div class="votebtn">${st.myVote === 'b' ? '✓ Your vote' : 'Vote for B'}</div>` })}
      </div>
      <p class="votecount">${st.voted.length} of ${online} voted${st.myVote ? ' · you can still change your vote' : ''}</p>
      ${isHost() ? '<button class="btn ghost wide" data-act="closeVoting">Close voting now</button>' : ''}`;
  }

  // result
  const res = st.result;
  const fresh = !animated.has(st.resultId);
  animated.add(st.resultId);
  const W = res.winner;
  const deco = (side) => (side === W
    ? `<div class="crown">👑</div><div class="stamp win">WINNER</div>${fresh ? confetti() : ''}`
    : '<div class="stamp lose">KNOCKED OUT</div>');
  const nextLabel = S.champion ? 'See the champion 🏆' : 'Next match →';
  return `<div class="result ${res.tie ? 'tie' : ''} ${fresh ? '' : 'static'}">
    ${res.tie ? `<div class="coinwrap"><div class="coin land-${W}"><div class="face f1">A</div><div class="face f2">B</div></div><div class="cointext">It's a tie! Flipping a coin…</div></div>` : ''}
    <div class="duel">
      ${card(m, 'a', { cls: W === 'a' ? 'win' : 'lose', extra: deco('a') })}
      <div class="vs">VS</div>
      ${card(m, 'b', { cls: W === 'b' ? 'win' : 'lose', extra: deco('b') })}
    </div>
    <p class="tally"><span class="${W === 'a' ? 'w' : 'a'}">${res.counts.a}</span> – <span class="${W === 'b' ? 'w' : 'b'}">${res.counts.b}</span></p>
    <p class="center muted">vote${res.counts.a + res.counts.b === 1 ? '' : 's'}${res.tie ? ' · decided by coin flip' : ''}</p>
    ${isHost() ? `<button class="btn wide big" data-act="next">${nextLabel}</button>` : '<p class="note center">Waiting for the host to continue…</p>'}
  </div>`;
}

function bracketView() {
  const slot = (m, side) => {
    const id = m[side];
    if (!id) return '<div class="slot tbd">TBD</div>';
    const s = S.songs[id];
    const cls = m.winner ? (m.winner === side ? 'w' : 'l') : '';
    return `<div class="slot ${cls}"><div class="sx"><span class="st">${esc(s.title)}</span><span class="so">${esc(nameOf(s.owner))}</span></div>${m.counts ? `<b>${m.counts[side]}</b>` : ''}</div>`;
  };
  const cols = S.rounds.map((rd, r) => `
    <div class="col"><div class="rname">${roundName(r)}</div><div class="colm">
      ${rd.map((m, k) => {
        const now = S.phase === 'battle' && S.cur && S.cur[0] === r && S.cur[1] === k;
        return `<div class="bm ${now ? 'now' : ''}">${slot(m, 'a')}${m.bye ? '<div class="slot bye">bye: goes straight through</div>' : slot(m, 'b')}</div>`;
      }).join('')}
    </div></div>`).join('');
  const champ = S.champion ? S.songs[S.champion] : null;
  const champCol = `<div class="col"><div class="rname">Champion</div><div class="colm"><div class="bm champ-box">
      ${champ ? `<div class="slot w"><div class="sx"><span class="st">🏆 ${esc(champ.title)}</span><span class="so">${esc(nameOf(champ.owner))}</span></div></div>` : '<div class="slot tbd">TBD</div>'}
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
  return `
    <section class="panel champ ${fresh ? '' : 'static'}">
      ${fresh ? confetti(60) : ''}
      <div class="trophy">🏆</div>
      <div class="clabel">CHAMPION</div>
      <div class="cart">${s.thumb ? `<img src="${esc(s.thumb)}" alt="">` : '<div class="noart">♪</div>'}</div>
      <h2 class="ctitle">${esc(s.title)}</h2>
      <p class="muted">picked by <b style="color:var(--text)">${esc(nameOf(s.owner))}</b></p>
      ${isHost() ? '<button class="btn big" data-act="restart">Start a new battle</button>' : ''}
    </section>
    <section class="panel"><h2>The whole tournament</h2>${bracketView()}</section>
    <section class="panel"><h2>Match wins</h2>
      <ul class="score">${board.map(([id, n]) => `<li><span>${esc(nameOf(id))}</span><b>${n}</b></li>`).join('')}</ul>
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

function render() {
  const snap = snapshotInputs();
  $('#top').innerHTML = topView();
  let sub = '';
  if (S && S.phase === 'battle' && !showBracket && S.cur) {
    const [r, k] = S.cur;
    const list = S.rounds[r].filter((x) => !x.bye);
    sub = `<div class="roundhead"><div class="rn">${roundName(r)}</div><div class="muted">Match ${list.indexOf(curMatch()) + 1} of ${list.length}</div></div>`;
  }
  $('#sub').innerHTML = sub;
  const app = $('#app');
  if (!S) app.innerHTML = homeView();
  else if (S.phase === 'lobby') app.innerHTML = lobbyView();
  else if (S.phase === 'battle') app.innerHTML = battleView();
  else app.innerHTML = doneView();
  restoreInputs(snap);
  updateAddLabel();
  $('#mediaWrap').hidden = !(S && S.phase === 'battle' && !showBracket && S.match && S.match.stage === 'listen');
  tick();
}

function tick() {
  if (!S || !S.match || S.phase !== 'battle') return;
  const pb = S.playback;
  const st = S.match;
  const B = S.settings.listenSeconds;
  document.querySelectorAll('[data-left]').forEach((el) => {
    const side = el.dataset.left;
    let used = st.listened[side];
    if (pb.playing && pb.song === side) used += (serverNow() - pb.at) / 1000;
    el.textContent = fmt(Math.ceil(Math.max(0, B - used)));
  });
  const p = $('[data-pos]');
  if (p) p.textContent = fmt(livePos());
}
setInterval(tick, 250);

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
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  const res = await emit('addSong', url);
  adding = false;
  errors.song = res.error || '';
  if (!res.error) Object.assign(search, { q: '', results: [], error: '', loading: false });
  render();
  if (!res.error && $('#songUrl')) { $('#songUrl').value = ''; $('#songUrl').focus(); }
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
  if (i && b && !adding) b.textContent = looksLikeLink(i.value) ? 'Add' : 'Search';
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
