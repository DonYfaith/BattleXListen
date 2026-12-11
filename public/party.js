'use strict';
/* Party beat for the main menu and lobby.
   An original house groove generated live with the Web Audio API: no audio files.
   Kick, claps, hi-hats, a bassline and chord stabs that "pump" with the kick. */
(function () {
  const BPM = 124;
  const STEP = 60 / BPM / 4; // one 16th note
  const VOLUME = 0.5;
  const CHORDS = [[57, 60, 64, 69], [53, 57, 60, 65], [48, 52, 55, 60], [55, 59, 62, 67]]; // Am F C G
  const BASS = [45, 41, 36, 43];
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

  let ctx = null; let master; let comp; let duck; let drums; let noise;
  let timer = null; let nextTime = 0; let step = 0; let stopToken = 0;
  let wanted = false;     // the current screen wants music
  let unlocked = false;   // browsers allow sound only after a tap or key press
  let enabled = localStorage.getItem('bxl-party') !== 'off';
  let btn = null;

  function setup() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    ctx = new Ctx();
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    master = ctx.createGain(); master.gain.value = 0;
    comp.connect(master); master.connect(ctx.destination);
    duck = ctx.createGain(); duck.connect(comp);              // music bus, ducks on every kick
    drums = ctx.createGain(); drums.gain.value = 0.9; drums.connect(comp);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return true;
  }

  // ---------- instruments ----------
  function kick(t) {
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.setValueAtTime(165, t);
    o.frequency.exponentialRampToValueAtTime(43, t + 0.13);
    g.gain.setValueAtTime(1.15, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.connect(g); g.connect(drums); o.start(t); o.stop(t + 0.5);
    // sidechain "pump"
    duck.gain.cancelScheduledValues(t);
    duck.gain.setValueAtTime(0.22, t);
    duck.gain.linearRampToValueAtTime(1, t + 0.24);
    setTimeout(pulse, Math.max(0, (t - ctx.currentTime) * 1000));
  }
  function hit(t, { freq, q = 1, type = 'highpass', dur, vol }) {
    const s = ctx.createBufferSource(); s.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(drums);
    s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
  }
  function clap(t, vol = 0.55) {
    hit(t, { freq: 1500, q: 0.9, type: 'bandpass', dur: 0.03, vol });
    hit(t + 0.012, { freq: 1500, q: 0.9, type: 'bandpass', dur: 0.03, vol });
    hit(t + 0.024, { freq: 1400, q: 0.8, type: 'bandpass', dur: 0.2, vol });
  }
  function synth(t, freq, { type = 'sawtooth', dur, vol, cutoff, q = 4, detune = 0, dest = duck }) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.detune.value = detune;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = q;
    f.frequency.setValueAtTime(cutoff * 2.2, t);
    f.frequency.exponentialRampToValueAtTime(cutoff, t + dur * 0.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); f.connect(g); g.connect(dest);
    o.start(t); o.stop(t + dur + 0.05);
  }
  function stab(t, notes) {
    notes.forEach((n) => {
      synth(t, mtof(n), { dur: STEP * 1.9, vol: 0.045, cutoff: 1500, detune: -9 });
      synth(t, mtof(n), { dur: STEP * 1.9, vol: 0.045, cutoff: 1500, detune: 9 });
    });
  }

  // ---------- the groove (4-bar loop, a build-up every 8 bars) ----------
  function schedule(n, t) {
    const s = n % 16;
    const bar = Math.floor(n / 16);
    const chord = bar % 4;
    const fill = bar % 8 === 7 && s >= 8;
    if (s % 4 === 0 && !(fill && s >= 12)) kick(t);
    if (s === 4 || s === 12) clap(t);
    if (fill) clap(t, 0.12 + (s - 8) * 0.06);
    if (s % 4 === 2) hit(t, { freq: 7000, dur: 0.16, vol: 0.2 });           // open hat on the offbeat
    else hit(t, { freq: 9000, dur: 0.035, vol: s % 2 ? 0.07 : 0.11 });       // closed hats
    if (s % 4 === 2 || s === 15) {
      const root = BASS[chord] + (s === 15 ? 12 : 0);
      synth(t, mtof(root), { dur: STEP * 1.6, vol: 0.32, cutoff: 380, q: 7 });
      synth(t, mtof(root - 12), { type: 'sine', dur: STEP * 1.8, vol: 0.4, cutoff: 200, q: 1 });
    }
    if (s === 2 || s === 6 || s === 10 || (s === 13 && bar % 2)) stab(t, CHORDS[chord]);
  }
  function loop() {
    while (nextTime < ctx.currentTime + 0.12) {
      schedule(step, nextTime);
      nextTime += STEP;
      step++;
    }
  }

  // ---------- on/off ----------
  function start() {
    if (!ctx && !setup()) return;
    stopToken++;
    ctx.resume();
    if (!timer) { nextTime = ctx.currentTime + 0.06; step = 0; timer = setInterval(loop, 25); }
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(master.gain.value, ctx.currentTime);
    master.gain.linearRampToValueAtTime(VOLUME, ctx.currentTime + 1.2);
  }
  function stop() {
    if (!ctx || !timer) return;
    const token = ++stopToken;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(master.gain.value, ctx.currentTime);
    master.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.8);
    setTimeout(() => {
      if (token !== stopToken) return;
      clearInterval(timer); timer = null;
      ctx.suspend();
    }, 900);
  }
  function update() {
    if (wanted && enabled && unlocked) start(); else stop();
    drawButton();
  }

  // ---------- things on screen that bump with the kick ----------
  function pulse() {
    if (!timer || document.hidden) return;
    const bump = [{ scale: 1.07 }, { scale: 1 }];
    document.querySelectorAll('.hero .logo, .topbar .logo, .hero .badge-ico, .partybtn').forEach((el) => {
      el.animate(bump, { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
    });
    const eq = document.querySelector('.eqbar');
    if (eq) eq.animate([{ scale: '1 1.35' }, { scale: '1 1' }], { duration: 300, easing: 'ease-out' });
    const bg = document.querySelector('.bg');
    if (bg) bg.animate([{ filter: 'brightness(1.35)' }, { filter: 'brightness(1)' }], { duration: 320, easing: 'ease-out' });
  }

  function drawButton() {
    if (!btn) {
      btn = document.createElement('button');
      btn.className = 'partybtn';
      btn.type = 'button';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!unlocked) { unlocked = true; enabled = true; } else enabled = !enabled;
        localStorage.setItem('bxl-party', enabled ? 'on' : 'off');
        update();
      });
      document.body.appendChild(btn);
    }
    btn.hidden = !wanted;
    const playing = enabled && unlocked;
    btn.classList.toggle('on', playing);
    btn.classList.toggle('waiting', enabled && !unlocked);
    const ico = typeof icon === 'function' ? icon('speaker') : '';
    btn.innerHTML = `${ico}<span>${playing ? 'Party sound on' : enabled ? 'Tap to start the party' : 'Party sound off'}</span>`;
    btn.title = playing ? 'Turn the party music off' : 'Turn the party music on';
  }

  // The first tap or key press anywhere lets the browser play sound.
  function unlock(e) {
    if (unlocked) return;
    if (e && e.target && e.target.closest && e.target.closest('.partybtn')) return; // the button handles its own click
    unlocked = true;
    update();
  }
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });

  window.Party = {
    setActive(want) {
      if (want === wanted && btn) return;
      wanted = want;
      update();
    },
  };
}());
