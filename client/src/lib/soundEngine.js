/**
 * Gerçekçi Maç Ses Motoru (Web Audio API + Opsiyonel /sfx/*.mp3|.wav Yükleyici)
 *
 * - 8-bit/retro ses yok: filtrelenmiş pink/brown gürültü, zarf ve frekans modülasyonu kullanır.
 * - Varsayılan kapalı başlar; kullanıcı tek tıkla açtığında AudioContext başlatılır.
 * - /client/public/sfx/ içine özel ses dosyaları eklenirse sentez yerine onlar çalınır.
 */

const CUSTOM_SFX_NAMES = ['whistle', 'kick', 'goal', 'save', 'tick', 'ambience', 'losing_chant'];

class MatchSoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.masterGain = null;
    this.pinkNoiseBuffer = null;
    this.brownNoiseBuffer = null;
    this.customBuffers = new Map();
    this.customLoaded = false;
    this.loadPromise = null;

    this.ambienceNode = null;
    this.ambienceGain = null;
    this.ambienceBaseVol = 0.56;

    this.chantNode = null;
    this.chantGain = null;
    this.chantNodesToClean = [];
    this.chantTargetVol = 0.42;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.82;
      this.masterGain.connect(this.ctx.destination);

      this.pinkNoiseBuffer = this.createPinkNoiseBuffer(3.0);
      this.brownNoiseBuffer = this.createBrownNoiseBuffer(4.0);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }

  createPinkNoiseBuffer(seconds) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * seconds);
    const buffer = this.ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const out = buffer.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.09;
        b6 = white * 0.115926;
      }
    }
    return buffer;
  }

  createBrownNoiseBuffer(seconds) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * seconds);
    const buffer = this.ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const out = buffer.getChannelData(ch);
      let lastOut = 0.0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        out[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = out[i];
        out[i] *= 2.6;
      }
    }
    return buffer;
  }

  async loadCustomSfxOnce() {
    if (this.customLoaded || !this.ctx) return;
    if (this.loadPromise) return this.loadPromise;

    this.loadPromise = (async () => {
      await Promise.all(
        CUSTOM_SFX_NAMES.map(async (name) => {
          for (const ext of ['wav', 'mp3']) {
            try {
              const res = await fetch(`/sfx/${name}.${ext}`, { method: 'GET' });
              if (!res.ok) continue;
              const ct = res.headers.get('content-type') || '';
              if (ct.includes('text/html')) continue;
              const arr = await res.arrayBuffer();
              const decoded = await this.ctx.decodeAudioData(arr);
              this.customBuffers.set(name, decoded);
              break;
            } catch {
              // Dosya yoksa sessizce sentezlenmiş sese düş
            }
          }
        })
      );
      this.customLoaded = true;
    })();

    return this.loadPromise;
  }

  async setEnabled(nextEnabled) {
    this.enabled = Boolean(nextEnabled);
    if (this.enabled) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      await this.loadCustomSfxOnce();
      this.startAmbience();
    } else {
      this.stopAmbience();
      this.stopLosingChant(0.2);
    }
  }

  playCustomBuffer(name, volume = 0.85, loop = false) {
    const buf = this.customBuffers.get(name);
    if (!buf || !this.ctx) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain);
    gain.connect(this.masterGain);
    src.start();
    return { src, gain };
  }

  duckAmbience(durationSec = 2.0) {
    if (!this.ambienceGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    const base = this.customBuffers.has('ambience') ? this.ambienceBaseVol : 0.055;
    this.ambienceGain.gain.cancelScheduledValues(now);
    this.ambienceGain.gain.setValueAtTime(this.ambienceGain.gain.value, now);
    this.ambienceGain.gain.linearRampToValueAtTime(base * 0.45, now + 0.15);
    this.ambienceGain.gain.linearRampToValueAtTime(base, now + durationSec);
  }

  /**
   * Çok kısık gece stadyumu ortam uğultusu
   */
  startAmbience() {
    if (!this.enabled || !this.ctx || this.ambienceNode) return;

    const buf = this.customBuffers.get('ambience');
    if (buf) {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, this.ctx.currentTime);
      gain.gain.linearRampToValueAtTime(this.ambienceBaseVol, this.ctx.currentTime + 1.2);
      src.connect(gain);
      gain.connect(this.masterGain);
      src.start();
      this.ambienceNode = src;
      this.ambienceGain = gain;
      return;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = this.brownNoiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 320;
    filter.Q.value = 0.65;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, this.ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.055, this.ctx.currentTime + 1.2);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start();

    this.ambienceNode = src;
    this.ambienceGain = gain;
  }

  stopAmbience() {
    if (this.ambienceNode) {
      try {
        this.ambienceNode.stop();
        this.ambienceNode.disconnect();
      } catch {
        // yoksay
      }
      this.ambienceNode = null;
      this.ambienceGain = null;
    }
  }

  /**
   * Kaleci yenilirken tribünden gelen tezahürat ("Yönetim istifa") — açık stadyum stereo uzamsallaştırması
   */
  startLosingChant(targetVol = 0.42) {
    if (!this.enabled || !this.ctx) return;
    const buf = this.customBuffers.get('losing_chant');
    if (!buf) return;

    this.chantTargetVol = targetVol;
    const now = this.ctx.currentTime;

    if (this.chantNode && this.chantGain) {
      this.chantGain.gain.cancelScheduledValues(now);
      this.chantGain.gain.setValueAtTime(this.chantGain.gain.value, now);
      this.chantGain.gain.linearRampToValueAtTime(targetVol, now + 0.55);
      return;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(targetVol, now + 1.15);

    const dryGain = this.ctx.createGain();
    dryGain.gain.value = 0.68;

    // Sol ve sağ tribün sekme gecikmeleriyle geniş açık alan stereo hissi
    const delayL = this.ctx.createDelay(0.1);
    delayL.delayTime.value = 0.019;
    const lpL = this.ctx.createBiquadFilter();
    lpL.type = 'lowpass';
    lpL.frequency.value = 2400;
    const panL = this.ctx.createStereoPanner();
    panL.pan.value = -0.82;
    const gL = this.ctx.createGain();
    gL.gain.value = 0.42;

    const delayR = this.ctx.createDelay(0.1);
    delayR.delayTime.value = 0.031;
    const lpR = this.ctx.createBiquadFilter();
    lpR.type = 'lowpass';
    lpR.frequency.value = 2100;
    const panR = this.ctx.createStereoPanner();
    panR.pan.value = 0.85;
    const gR = this.ctx.createGain();
    gR.gain.value = 0.4;

    src.connect(dryGain);
    dryGain.connect(gain);

    src.connect(delayL);
    delayL.connect(lpL);
    lpL.connect(panL);
    panL.connect(gL);
    gL.connect(gain);

    src.connect(delayR);
    delayR.connect(lpR);
    lpR.connect(panR);
    panR.connect(gR);
    gR.connect(gain);

    gain.connect(this.masterGain);
    src.start(now);

    this.chantNode = src;
    this.chantGain = gain;
    this.chantNodesToClean = [src, dryGain, delayL, lpL, panL, gL, delayR, lpR, panR, gR, gain];
  }

  stopLosingChant(fadeSec = 0.85) {
    if (!this.chantNode || !this.ctx) return;
    const node = this.chantNode;
    const gain = this.chantGain;
    const nodes = this.chantNodesToClean;
    this.chantNode = null;
    this.chantGain = null;
    this.chantNodesToClean = [];

    const now = this.ctx.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // yoksay
    }
    setTimeout(() => {
      try {
        node.stop();
      } catch {
        // yoksay
      }
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          // yoksay
        }
      }
    }, Math.ceil((fadeSec + 0.08) * 1000));
  }

  duckChant(durationSec = 1.6, depth = 0.35) {
    if (!this.chantGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.chantGain.gain.cancelScheduledValues(now);
    this.chantGain.gain.setValueAtTime(this.chantGain.gain.value, now);
    this.chantGain.gain.linearRampToValueAtTime(this.chantTargetVol * depth, now + 0.12);
    this.chantGain.gain.linearRampToValueAtTime(this.chantTargetVol, now + durationSec);
  }

  /**
   * Modüle edilmiş çift tonlu gerçekçi hakem düdüğü
   */
  playWhistle() {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.playCustomBuffer('whistle', 0.48)) {
      this.duckChant(1.0, 0.45);
      return;
    }

    const now = ctx.currentTime;
    const duration = 0.46;

    const mainGain = ctx.createGain();
    mainGain.gain.setValueAtTime(0.001, now);
    mainGain.gain.linearRampToValueAtTime(0.24, now + 0.03);
    mainGain.gain.setValueAtTime(0.22, now + duration - 0.09);
    mainGain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    // Çift harmonik ton + bezelye (pea) titreşim modülasyonu
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(2740, now);
    osc1.frequency.linearRampToValueAtTime(2810, now + 0.1);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(2955, now);

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 30;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 65;
    lfo.connect(lfoGain);
    lfoGain.connect(osc1.frequency);
    lfoGain.connect(osc2.frequency);

    // Nefes hava hışırtısı
    const air = ctx.createBufferSource();
    air.buffer = this.pinkNoiseBuffer;
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 3200;
    airFilter.Q.value = 3.0;
    const airGain = ctx.createGain();
    airGain.gain.value = 0.18;
    air.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(mainGain);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.32;

    osc1.connect(mainGain);
    osc2.connect(osc2Gain);
    osc2Gain.connect(mainGain);
    mainGain.connect(this.masterGain);

    osc1.start(now);
    osc2.start(now);
    lfo.start(now);
    air.start(now);

    osc1.stop(now + duration + 0.02);
    osc2.stop(now + duration + 0.02);
    lfo.stop(now + duration + 0.02);
    air.stop(now + duration + 0.02);
  }

  /**
   * Tok alt-frekans şut darbesi + kısa deri sürtünmesi
   */
  playKick() {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.playCustomBuffer('kick', 0.92)) {
      this.duckChant(0.8, 0.5);
      return;
    }

    const now = ctx.currentTime;

    // Tok bas darbe (thump)
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(40, now + 0.13);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.65, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);

    // Deri sürtünmesi / krampon teması
    const brush = ctx.createBufferSource();
    brush.buffer = this.pinkNoiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 950;
    filter.Q.value = 1.4;

    const brushGain = ctx.createGain();
    brushGain.gain.setValueAtTime(0.32, now);
    brushGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

    brush.connect(filter);
    filter.connect(brushGain);
    brushGain.connect(this.masterGain);
    brush.start(now);
    brush.stop(now + 0.08);
  }

  /**
   * File hışırtısı (swish) + yükselen tribün tezahüratı dalgası
   */
  playGoal() {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.playCustomBuffer('goal', 0.84)) {
      this.duckAmbience(2.8);
      this.duckChant(2.3, 0.22);
      return;
    }

    const now = ctx.currentTime;

    // 1) File hışırtısı
    const net = ctx.createBufferSource();
    net.buffer = this.pinkNoiseBuffer;
    const netFilter = ctx.createBiquadFilter();
    netFilter.type = 'bandpass';
    netFilter.frequency.setValueAtTime(2400, now);
    netFilter.frequency.exponentialRampToValueAtTime(1100, now + 0.28);
    netFilter.Q.value = 1.2;

    const netGain = ctx.createGain();
    netGain.gain.setValueAtTime(0.001, now);
    netGain.gain.linearRampToValueAtTime(0.42, now + 0.03);
    netGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    net.connect(netFilter);
    netFilter.connect(netGain);
    netGain.connect(this.masterGain);
    net.start(now);
    net.stop(now + 0.36);

    // 2) Yükselen tribün tezahüratı
    const crowd = ctx.createBufferSource();
    crowd.buffer = this.pinkNoiseBuffer;
    crowd.loop = true;

    const crowdBand = ctx.createBiquadFilter();
    crowdBand.type = 'bandpass';
    crowdBand.frequency.setValueAtTime(520, now + 0.05);
    crowdBand.frequency.exponentialRampToValueAtTime(1150, now + 0.75);
    crowdBand.frequency.exponentialRampToValueAtTime(680, now + 2.6);
    crowdBand.Q.value = 0.85;

    const crowdGain = ctx.createGain();
    crowdGain.gain.setValueAtTime(0.001, now + 0.04);
    crowdGain.gain.linearRampToValueAtTime(0.46, now + 0.45);
    crowdGain.gain.setValueAtTime(0.38, now + 1.5);
    crowdGain.gain.exponentialRampToValueAtTime(0.001, now + 2.75);

    crowd.connect(crowdBand);
    crowdBand.connect(crowdGain);
    crowdGain.connect(this.masterGain);
    crowd.start(now + 0.04);
    crowd.stop(now + 2.8);
  }

  /**
   * Tok eldiven darbesi + kısa tribün "oooh" tepkisi / alkış
   */
  playSave(isParry = false) {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.playCustomBuffer('save', 0.92)) {
      this.duckAmbience(2.1);
      this.duckChant(1.9, 0.28);
      return;
    }

    const now = ctx.currentTime;

    // 1) Eldiven darbe sesi
    const thud = ctx.createOscillator();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(isParry ? 150 : 105, now);
    thud.frequency.exponentialRampToValueAtTime(42, now + 0.11);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.55, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    thud.connect(thudGain);
    thudGain.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.14);

    // Eldiven lateks teması
    const slap = ctx.createBufferSource();
    slap.buffer = this.pinkNoiseBuffer;
    const slapFilter = ctx.createBiquadFilter();
    slapFilter.type = 'bandpass';
    slapFilter.frequency.value = isParry ? 1900 : 1300;
    slapFilter.Q.value = 1.6;
    const slapGain = ctx.createGain();
    slapGain.gain.setValueAtTime(0.4, now);
    slapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    slap.connect(slapFilter);
    slapFilter.connect(slapGain);
    slapGain.connect(this.masterGain);
    slap.start(now);
    slap.stop(now + 0.09);

    // 2) Kısa tribün "oooh" tepkisi
    const crowd = ctx.createBufferSource();
    crowd.buffer = this.pinkNoiseBuffer;
    crowd.loop = true;

    const crowdFilter = ctx.createBiquadFilter();
    crowdFilter.type = 'bandpass';
    crowdFilter.frequency.setValueAtTime(640, now + 0.06);
    crowdFilter.frequency.exponentialRampToValueAtTime(410, now + 0.85);
    crowdFilter.Q.value = 1.9;

    const crowdGain = ctx.createGain();
    crowdGain.gain.setValueAtTime(0.001, now + 0.06);
    crowdGain.gain.linearRampToValueAtTime(0.28, now + 0.25);
    crowdGain.gain.exponentialRampToValueAtTime(0.001, now + 1.55);

    crowd.connect(crowdFilter);
    crowdFilter.connect(crowdGain);
    crowdGain.connect(this.masterGain);
    crowd.start(now + 0.06);
    crowd.stop(now + 1.6);
  }

  /**
   * Son 3 saniye yumuşak modern TV yayın sayacı tıkı
   */
  playTick() {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.playCustomBuffer('tick', 0.36)) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(840, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.055);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.07);
  }
}

export const soundEngine = new MatchSoundEngine();
