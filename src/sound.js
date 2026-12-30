// Procedural Web Audio soundscape for open ocean (no external audio files).
// Layers:
//  - deep surf body (brown noise, lowpass, slow incommensurate swell LFOs)
//  - foam / wave wash (pink noise, swept bandpass, gentle hiss)
//  - sea breeze / night wind (bandpass pink noise, gain tied to wave height & time of day)
//  - distant seagull cries by day and at sunset (formant-filtered, convolution reverb)
//  - night / twilight distant foghorn and faint buoy bell (heavily reverberated, very quiet)
export function createOceanSound() {
  const state = { enabled: true, volume: 0.45 };

  let ctx = null;
  let master = null;
  let analyser = null;
  let comp = null;
  let reverb = null;
  let surfLP = null, surfGain = null;
  let washBP = null, washGain = null;
  let windBP = null, windGain = null;
  let started = false;

  let gullTimer = 6.0;
  let hornTimer = 14.0;
  let bellTimer = 24.0;
  let lastHornAt = -100;
  let paramTimer = 0;
  let clock = 0;

  function makeNoiseBuffer(type, seconds = 9) {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const buf = ctx.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, brown = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (type === 'brown') {
          brown = (brown + 0.02 * w) / 1.02;
          data[i] = brown * 3.5;
        } else if (type === 'pink') {
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520;
          b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
          b6 = w * 0.115926;
        } else {
          data[i] = w * 0.5;
        }
      }
      // Short crossfade at loop seam to avoid clicks
      const fade = Math.floor(sr * 0.05);
      for (let i = 0; i < fade; i++) {
        const t = i / fade;
        data[i] = data[i] * t + data[n - fade + i] * (1 - t);
      }
    }
    return buf;
  }

  function makeReverbIR(seconds = 3.4) {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const buf = ctx.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 1.55) * (1 - Math.exp(-t * 18));
        const w = (Math.random() * 2 - 1);
        lp += 0.22 * (w - lp); // progressively darker tail approximated below
        const damp = lp * (0.65 + 0.35 * Math.exp(-t * 0.9)) + w * 0.08 * Math.exp(-t * 3);
        d[i] = damp * env * 0.42;
      }
    }
    return buf;
  }

  function buildGraph() {
    master = ctx.createGain();
    master.gain.value = 0;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 32;

    const gentleLP = ctx.createBiquadFilter();
    gentleLP.type = 'lowpass';
    gentleLP.frequency.value = 8500;

    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 14;
    comp.ratio.value = 3;
    comp.attack.value = 0.02;
    comp.release.value = 0.4;

    master.connect(hp);
    hp.connect(gentleLP);
    gentleLP.connect(comp);
    comp.connect(ctx.destination);

    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    comp.connect(analyser);

    reverb = ctx.createConvolver();
    reverb.buffer = makeReverbIR(3.4);
    const revOut = ctx.createGain();
    revOut.gain.value = 0.85;
    reverb.connect(revOut);
    revOut.connect(master);

    const brownBuf = makeNoiseBuffer('brown', 11);
    const pinkBuf = makeNoiseBuffer('pink', 9);

    const startLoop = (buf, rate = 1) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.playbackRate.value = rate;
      src.start(0, Math.random() * buf.duration * 0.5);
      return src;
    };

    const addLFO = (freq, depth, target) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = depth;
      osc.connect(g);
      g.connect(target);
      osc.start();
    };

    // 1. Deep surf body (two incommensurate slow swells -> organic wave rhythm)
    const surfSrc = startLoop(brownBuf, 0.92);
    surfLP = ctx.createBiquadFilter();
    surfLP.type = 'lowpass';
    surfLP.frequency.value = 340;
    surfLP.Q.value = 0.55;
    surfGain = ctx.createGain();
    surfGain.gain.value = 0.34;
    surfSrc.connect(surfLP);
    surfLP.connect(surfGain);
    surfGain.connect(master);
    addLFO(0.088, 0.12, surfGain.gain);
    addLFO(0.131, 0.065, surfGain.gain);
    addLFO(0.088, 55, surfLP.frequency);

    // 2. Foam wash / water lapping (pink noise bandpass with breathing envelope)
    const washSrc = startLoop(pinkBuf, 1.0);
    washBP = ctx.createBiquadFilter();
    washBP.type = 'bandpass';
    washBP.frequency.value = 1350;
    washBP.Q.value = 0.75;
    washGain = ctx.createGain();
    washGain.gain.value = 0.075;
    washSrc.connect(washBP);
    washBP.connect(washGain);
    washGain.connect(master);
    addLFO(0.117, 0.042, washGain.gain);
    addLFO(0.073, 0.022, washGain.gain);
    addLFO(0.117, 340, washBP.frequency);

    // 3. Sea wind / breeze
    const windSrc = startLoop(pinkBuf, 0.74);
    windBP = ctx.createBiquadFilter();
    windBP.type = 'bandpass';
    windBP.frequency.value = 480;
    windBP.Q.value = 1.8;
    windGain = ctx.createGain();
    windGain.gain.value = 0.05;
    windSrc.connect(windBP);
    windBP.connect(windGain);
    windGain.connect(master);
    addLFO(0.061, 0.022, windGain.gain);
    addLFO(0.047, 110, windBP.frequency);

    started = true;
  }

  function targetMasterGain() {
    if (!state.enabled || document.hidden) return 0;
    return state.volume * 0.9;
  }

  function applyMaster(fast = false) {
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(targetMasterGain(), now, fast ? 0.25 : 0.6);
  }

  let unlockedOnce = false;
  function unlock() {
    if (!state.enabled) return;
    if (ctx && unlockedOnce && ctx.state === 'running') return;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        ctx = new AC();
      } catch (_) {
        ctx = null;
        return;
      }
      buildGraph();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    unlockedOnce = true;
    applyMaster();
  }

  function setEnabled(on) {
    state.enabled = !!on;
    if (state.enabled) unlock();
    applyMaster(true);
  }

  function toggle() {
    setEnabled(!state.enabled);
    return state.enabled;
  }

  function setVolume(v) {
    state.volume = Math.max(0, Math.min(1, v));
    applyMaster(true);
  }

  // ---------------- One-shot atmospheric sounds ----------------

  function panNode(pan) {
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      return p;
    }
    const g = ctx.createGain();
    return g;
  }

  function playGullCry(t0, pitchMul, level, pan) {
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const f0 = 1050 * pitchMul;
    osc.frequency.setValueAtTime(f0 * 0.82, t0);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.32, t0 + 0.065);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.96, t0 + 0.19);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.58, t0 + 0.40);

    // Subtle natural vibrato on the cry
    const vib = ctx.createOscillator();
    vib.frequency.value = 26 + Math.random() * 8;
    const vibG = ctx.createGain();
    vibG.gain.setValueAtTime(0, t0);
    vibG.gain.linearRampToValueAtTime(32 * pitchMul, t0 + 0.1);
    vibG.gain.linearRampToValueAtTime(0, t0 + 0.4);
    vib.connect(vibG);
    vibG.connect(osc.frequency);

    const form1 = ctx.createBiquadFilter();
    form1.type = 'bandpass';
    form1.frequency.value = 1650 * pitchMul;
    form1.Q.value = 3.2;

    const form2 = ctx.createBiquadFilter();
    form2.type = 'bandpass';
    form2.frequency.value = 3100 * pitchMul;
    form2.Q.value = 4.0;

    const mix1 = ctx.createGain(); mix1.gain.value = 1.0;
    const mix2 = ctx.createGain(); mix2.gain.value = 0.35;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(level, t0 + 0.035);
    env.gain.exponentialRampToValueAtTime(level * 0.45, t0 + 0.20);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.44);

    const p = panNode(pan);
    osc.connect(form1); osc.connect(form2);
    form1.connect(mix1); form2.connect(mix2);
    mix1.connect(env); mix2.connect(env);
    env.connect(p);
    p.connect(master);
    p.connect(reverb); // distant over-water reflections

    osc.start(t0); vib.start(t0);
    const stopAt = t0 + 0.48;
    osc.stop(stopAt); vib.stop(stopAt);
    osc.onended = () => {
      try { osc.disconnect(); vib.disconnect(); vibG.disconnect(); form1.disconnect(); form2.disconnect(); mix1.disconnect(); mix2.disconnect(); env.disconnect(); p.disconnect(); } catch (_) {}
    };
  }

  function playGullGroup(dayF, golden) {
    const n = dayF > 0.4 ? (2 + Math.floor(Math.random() * 3)) : (1 + Math.floor(Math.random() * 2));
    const basePan = (Math.random() * 2 - 1) * 0.75;
    const basePitch = 0.85 + Math.random() * 0.32;
    const level = (0.016 + 0.012 * dayF) * (0.75 + 0.25 * golden);
    let t = ctx.currentTime + 0.05;
    for (let i = 0; i < n; i++) {
      playGullCry(t, basePitch * (0.92 + Math.random() * 0.16), level * (i === 0 ? 1 : 0.8), basePan + (Math.random() - 0.5) * 0.2);
      t += 0.48 + Math.random() * 0.42;
    }
  }

  function playFoghorn() {
    const t0 = ctx.currentTime + 0.05;
    const dur = 4.6;
    const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 64;
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 96.5;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 185; lp.Q.value = 1.3;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(0.055, t0 + 1.3);
    env.gain.setValueAtTime(0.055, t0 + 2.7);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const dry = ctx.createGain(); dry.gain.value = 0.35;
    const wet = ctx.createGain(); wet.gain.value = 1.4;
    o1.connect(lp); o2.connect(lp);
    lp.connect(env);
    env.connect(dry); dry.connect(master);
    env.connect(wet); wet.connect(reverb);

    o1.start(t0); o2.start(t0);
    o1.stop(t0 + dur + 0.05); o2.stop(t0 + dur + 0.05);
    o1.onended = () => {
      try { o1.disconnect(); o2.disconnect(); lp.disconnect(); env.disconnect(); dry.disconnect(); wet.disconnect(); } catch (_) {}
    };
  }

  function playBuoyBell() {
    const t0 = ctx.currentTime + 0.05;
    const base = 302 + Math.random() * 18;
    const partials = [
      [1.0, 0.011, 3.4],
      [2.76, 0.0045, 1.5],
      [5.40, 0.0018, 0.65],
    ];
    const env = ctx.createGain();
    env.gain.value = 1;
    const p = panNode(-0.45 + Math.random() * 0.2);
    const wet = ctx.createGain(); wet.gain.value = 1.6;
    const dry = ctx.createGain(); dry.gain.value = 0.4;
    env.connect(dry); dry.connect(master);
    env.connect(wet); wet.connect(reverb);
    p.connect(env);

    partials.forEach(([ratio, amp, dec]) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = base * ratio;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(amp, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
      o.connect(g); g.connect(p);
      o.start(t0);
      o.stop(t0 + dec + 0.05);
      o.onended = () => { try { o.disconnect(); g.disconnect(); } catch (_) {} };
    });
    setTimeout(() => { try { p.disconnect(); env.disconnect(); dry.disconnect(); wet.disconnect(); } catch (_) {} }, 5000);
  }

  document.addEventListener('visibilitychange', () => applyMaster(false));

  function update(dt, info) {
    clock += dt;
    if (!ctx || !started) return;

    paramTimer -= dt;
    if (paramTimer <= 0) {
      paramTimer = 0.25;
      const now = ctx.currentTime;
      const ws = info.waveScale ?? 1.0;
      const dayF = info.dayF ?? 0.5;
      const nightF = info.nightF ?? 0.0;
      const waveK = 0.75 + 0.35 * Math.min(ws, 2.0);

      surfGain.gain.setTargetAtTime(0.34 * waveK, now, 0.8);
      washGain.gain.setTargetAtTime(0.075 * (0.8 + 0.3 * ws) * (0.85 + 0.15 * dayF), now, 0.8);
      windGain.gain.setTargetAtTime((0.042 + 0.028 * (ws - 1) + 0.012 * nightF) * 1.0, now, 1.0);
      windBP.frequency.setTargetAtTime(460 + 120 * nightF + 90 * (ws - 1), now, 1.2);
      surfLP.frequency.setTargetAtTime(310 + 70 * ws, now, 1.0);
    }

    if (!state.enabled || document.hidden || ctx.state !== 'running') return;
    const dayF = info.dayF ?? 0.5;
    const nightF = info.nightF ?? 0.0;
    const sunH = info.sunH ?? 0.2;
    const golden = Math.max(0, Math.min(1, (sunH + 0.04) / 0.065)) * (1 - Math.max(0, Math.min(1, (sunH - 0.05) / 0.21)));

    // Seagulls: active in daylight, a few lonely cries around sunset/sunrise, silent at night
    gullTimer -= dt;
    if (gullTimer <= 0) {
      gullTimer = (dayF > 0.35 ? 9 + Math.random() * 12 : 16 + Math.random() * 18);
      if (dayF > 0.12 || golden > 0.25) playGullGroup(dayF, golden);
    }

    // Night / late twilight: rare distant foghorn and soft buoy bell
    if (nightF > 0.45) {
      hornTimer -= dt;
      if (hornTimer <= 0) {
        hornTimer = 40 + Math.random() * 32;
        lastHornAt = clock;
        playFoghorn();
      }
      bellTimer -= dt;
      if (bellTimer <= 0) {
        bellTimer = 21 + Math.random() * 24;
        if (clock - lastHornAt > 6) playBuoyBell();
      }
    } else {
      hornTimer = Math.min(hornTimer, 14 + Math.random() * 6);
    }
  }

  function sampleRMS() {
    if (!analyser || !ctx || ctx.state !== 'running') return 0;
    const buf = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buf);
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }

  return {
    state,
    unlock,
    setEnabled,
    toggle,
    setVolume,
    update,
    sampleRMS,
    get debug() {
      return { ctxState: ctx ? ctx.state : 'none', started, enabled: state.enabled, volume: state.volume };
    },
  };
}
