import type { VehicleTelemetry } from '../types';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private hornOsc1: OscillatorNode | null = null;
  private hornOsc2: OscillatorNode | null = null;
  private hornGain: GainNode | null = null;

  muted = false;
  private initialized = false;
  private lastStarterCrankSound = 0;

  unlock(): void {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.32;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Engine synth (sawtooth + triangle sub through lowpass)
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 260;
      engFilter.Q.value = 2.2;

      const engGain = ctx.createGain();
      engGain.gain.value = 0.0;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 42;

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 84;

      osc1.connect(engFilter);
      osc2.connect(engFilter);
      engFilter.connect(engGain);
      engGain.connect(master);
      osc1.start();
      osc2.start();

      this.engineOsc1 = osc1;
      this.engineOsc2 = osc2;
      this.engineFilter = engFilter;
      this.engineGain = engGain;

      // Tire / mud / gravel noise channel
      const bufSize = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 480;
      tireFilter.Q.value = 0.9;

      const tireGain = ctx.createGain();
      tireGain.gain.value = 0;

      noiseSrc.connect(tireFilter);
      tireFilter.connect(tireGain);
      tireGain.connect(master);
      noiseSrc.start();

      this.tireFilter = tireFilter;
      this.tireGain = tireGain;

      // Dual-tone horn
      const hGain = ctx.createGain();
      hGain.gain.value = 0;
      const h1 = ctx.createOscillator();
      h1.type = 'sawtooth';
      h1.frequency.value = 392;
      const h2 = ctx.createOscillator();
      h2.type = 'sawtooth';
      h2.frequency.value = 493.88;
      h1.connect(hGain);
      h2.connect(hGain);
      hGain.connect(master);
      h1.start();
      h2.start();
      this.hornOsc1 = h1;
      this.hornOsc2 = h2;
      this.hornGain = hGain;

      this.initialized = true;
    } catch {
      // AudioContext unavailable in headless environment
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.32, this.ctx.currentTime, 0.04);
    }
    return this.muted;
  }

  playMechanicalClunk(pitchHz = 145): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitchHz, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.09);
    g.gain.setValueAtTime(0.35, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  update(t: VehicleTelemetry, throttle: number, hornHeld: boolean): void {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (t.stalled) {
      this.engineGain?.gain.setTargetAtTime(0, now, 0.05);
      if (t.starterCranking && now - this.lastStarterCrankSound > 0.14) {
        this.lastStarterCrankSound = now;
        this.playMechanicalClunk(195);
      }
    } else {
      const baseFreq = 26 + (t.rpm / 5400) * 112;
      this.engineOsc1?.frequency.setTargetAtTime(baseFreq, now, 0.03);
      this.engineOsc2?.frequency.setTargetAtTime(baseFreq * 1.5, now, 0.03);
      this.engineFilter?.frequency.setTargetAtTime(190 + throttle * 650 + (t.rpm / 5400) * 420, now, 0.05);
      this.engineGain?.gain.setTargetAtTime(0.14 + throttle * 0.14, now, 0.04);
    }

    // Tire scrub / rolling sound
    const maxSlip = t.wheels.reduce((m, w) => Math.max(m, w.grounded ? w.slipRatio : 0), 0);
    const speedFactor = Math.min(1, t.speedKmh / 45);
    const scrubVol = Math.min(0.24, speedFactor * 0.09 + maxSlip * 0.16);
    this.tireGain?.gain.setTargetAtTime(scrubVol, now, 0.05);
    this.tireFilter?.frequency.setTargetAtTime(
      t.activeSurface === 'deep_mud' || t.activeSurface === 'shallow_water' ? 320 : 620,
      now,
      0.06
    );

    // Horn
    this.hornGain?.gain.setTargetAtTime(hornHeld ? 0.2 : 0, now, 0.02);
  }
}
