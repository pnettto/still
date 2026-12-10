// STILL — export: render the music faster than real time and save it as an MP3.
// The synth renders in a Worker in one continuous pass; this page encodes as the audio arrives,
// so an hour never has to fit in memory.

(function(){
  const SR = 44100;
  const FADE_IN = 10, FADE_OUT = 28;
  const KBPS = 192;

  function loadLame(){
    if(window.lamejs) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'vendor/lame.min.js';
      s.onload = () => res(); s.onerror = () => rej(new Error('could not load the mp3 encoder'));
      document.head.appendChild(s);
    });
  }
  const idle = () => new Promise(r => setTimeout(r, 0));

  // ------------------------------------------------------------ one continuous render in a Worker
  // The synth runs straight through (no chunks, no seams) while this page encodes what it sends.
  function exportWorker(){
    self.onmessage = e => {
      const { p, total, seed, sr, nature, natOffset } = e.data;
      const S = self.StillSynth, s = new S.Synth(p, { seed, sr });
      const env = g => Math.min(1, g / FADE_IN_) * Math.min(1, Math.max(0, (total - g) / FADE_OUT_));
      s.master.setValueAtTime(env(0), 0);
      for(let t = 0.5; t <= total + 0.5; t += 0.5) s.master.linearRampToValueAtTime(env(t), t);   // shapes nature too
      if(nature) s.setNatureData(nature[0], nature[1], natOffset, 0);
      [26, 19, 12].forEach((sec, i) => { const t = total - sec; if(t >= 0) s.note('bowl', s.base + 12 + (i === 1 ? 7 : 0), t, 1); });
      const vol = Math.pow(p.volume / 0.8, 2);
      const N = Math.ceil(total * sr), STEP = S.BLOCK * 64;
      for(let f = 0; f < N; f += STEP){
        const n = Math.min(STEP, N - f), m = Math.ceil(n / S.BLOCK) * S.BLOCK;
        const L = new Float32Array(m), R = new Float32Array(m);
        s.render(L, R, m);
        for(let i = 0; i < n; i++){ L[i] = S.softClip(L[i] * vol); R[i] = S.softClip(R[i] * vol); }
        const l = L.slice(0, n), r = R.slice(0, n);
        self.postMessage({ L: l, R: r, done: f + n >= N, at: (f + n) / N }, [l.buffer, r.buffer]);
      }
    };
  }
  let workerURL;
  async function renderNew(params, minutes, onProgress, isCancelled, fixedSeed){
    await loadLame();
    const p = Object.assign({}, params, { volume: 0.8 });
    const total = minutes * 60;
    const seed = fixedSeed !== undefined ? fixedSeed : Math.floor(Math.random() * 2 ** 31);
    let nature = null, natOffset = 0;
    if(p.nature && p.nature !== 'none'){
      nature = await window.StillLive.loadNatureData(p.nature, SR);
      natOffset = (seed % 1000) / 1000 * nature[0].length / SR;
    }
    workerURL = workerURL || URL.createObjectURL(new Blob([`(${window.StillSynthModule})(self);\nconst FADE_IN_ = ${FADE_IN}, FADE_OUT_ = ${FADE_OUT};\n(${exportWorker})();`], { type: 'application/javascript' }));
    const w = new Worker(workerURL);
    const enc = new window.lamejs.Mp3Encoder(2, SR, KBPS), parts = [];
    const queue = []; let wake = null, failed = null;
    w.onmessage = e => { queue.push(e.data); if(wake){ wake(); wake = null; } };
    w.onerror = e => { failed = new Error(e.message || 'export failed'); if(wake){ wake(); wake = null; } };
    w.postMessage({ p, total, seed, sr: SR, nature, natOffset }, nature ? [nature[0].buffer, nature[1].buffer] : []);
    const l16 = new Int16Array(1152 * 40), r16 = new Int16Array(1152 * 40);
    try {
      for(;;){
        if(isCancelled()) return null;
        if(failed) throw failed;
        if(!queue.length){ await new Promise(r => { wake = r; }); continue; }
        const { L, R, done, at } = queue.shift();
        for(let i = 0; i < L.length; i += l16.length){
          const m = Math.min(l16.length, L.length - i);
          for(let j = 0; j < m; j++){
            const a = Math.max(-1, Math.min(1, L[i + j])), b = Math.max(-1, Math.min(1, R[i + j]));
            l16[j] = a < 0 ? a * 32768 : a * 32767; r16[j] = b < 0 ? b * 32768 : b * 32767;
          }
          const mp3 = enc.encodeBuffer(l16.subarray(0, m), r16.subarray(0, m));
          if(mp3.length) parts.push(new Uint8Array(mp3));
        }
        onProgress(at);
        await idle();
        if(done) break;
      }
    } finally { w.terminate(); }
    const end = enc.flush();
    if(end.length) parts.push(new Uint8Array(end));
    return new Blob(parts, { type: 'audio/mpeg' });
  }

  // params: the current settings; minutes: length; onProgress(0..1); isCancelled(); fixedSeed (optional)
  window.StillExport = { render: renderNew };
})();
