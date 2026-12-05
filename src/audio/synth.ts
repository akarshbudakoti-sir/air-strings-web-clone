import { clamp } from '../core/geometry';
import type { Pluck } from '../core/strings';

const MAX_VOICES = 20;
interface Voice {
  stop: () => void;
}
type LegacyWindow = Window & { webkitAudioContext?: typeof AudioContext };

export class HarpSynth {
  private context: AudioContext | undefined;
  private output: GainNode | undefined;
  private mix: GainNode | undefined;
  private wet: GainNode | undefined;
  private reverb: ConvolverNode | undefined;
  private impulse: AudioBuffer | undefined;
  private voices = new Set<Voice>();
  private volume = 0.66;
  private muted = false;

  constructor(private readonly onStateChange: () => void) {}

  get ready() {
    return this.context?.state === 'running';
  }
  get available() {
    return !!(window.AudioContext || (window as LegacyWindow).webkitAudioContext);
  }

  /** Only call directly from a button or keyboard click. */
  async enable() {
    const Audio = window.AudioContext || (window as LegacyWindow).webkitAudioContext;
    if (!Audio) return false;
    try {
      if (!this.context || this.context.state === 'closed')
        this.connect(new Audio({ latencyHint: 'interactive' }));
      if (this.context?.state !== 'running') await this.context?.resume();
      return this.ready;
    } catch {
      return false;
    } finally {
      this.onStateChange();
    }
  }

  private connect(ctx: AudioContext) {
    this.context = ctx;
    ctx.addEventListener('statechange', this.onStateChange);
    this.mix = ctx.createGain();
    this.output = ctx.createGain();
    this.wet = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -13;
    limiter.knee.value = 8;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.13;
    this.output.gain.value = this.muted ? 0 : this.volume * 0.63;
    this.wet.gain.value = 0.14;
    this.mix.connect(this.output);
    this.wet.connect(this.output);
    this.output.connect(limiter).connect(ctx.destination);
    const length = Math.floor(ctx.sampleRate * 0.64);
    this.impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    let seed = 2647;
    for (let channel = 0; channel < 2; channel++) {
      const samples = this.impulse.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        samples[i] = ((seed / 0x100000000) * 2 - 1) * (1 - i / samples.length) ** 3.2;
      }
    }
    this.refreshReverb();
  }

  private refreshReverb() {
    const { context: ctx, mix, wet, impulse } = this;
    if (!ctx || !mix || !wet || !impulse) return;
    if (this.reverb) {
      mix.disconnect(this.reverb);
      this.reverb.disconnect();
    }
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = impulse;
    mix.connect(this.reverb).connect(wet);
  }

  setLevels(volume: number, muted: boolean) {
    this.volume = clamp(volume, 0, 1);
    if (muted && !this.muted) this.panic();
    this.muted = muted;
    if (!this.context || !this.output) return;
    const time = this.context.currentTime;
    this.output.gain.cancelScheduledValues(time);
    this.output.gain.setTargetAtTime(muted ? 0 : this.volume * 0.63, time, 0.015);
  }

  play(pluck: Pluck) {
    const { context: ctx, mix } = this;
    if (!ctx || !mix || !this.ready || this.muted || this.volume <= 0) return;
    if (this.voices.size >= MAX_VOICES) this.voices.values().next().value?.stop();
    const time = ctx.currentTime;
    const envelope = ctx.createGain();
    const tone = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const glint = ctx.createGain();
    const lowpass = ctx.createBiquadFilter();
    const strength = clamp(pluck.strength, 0, 1);
    const decay = 0.32 + 0.45 * (1 - strength * 0.45);
    tone.type = 'triangle';
    tone.frequency.value = pluck.hz;
    tone.detune.value = -2;
    overtone.type = 'sine';
    overtone.frequency.value = pluck.hz * 2.003;
    overtone.detune.value = 3.5;
    glint.gain.value = 0.22;
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(clamp(pluck.hz * (7 + strength * 4), 800, 8500), time);
    lowpass.frequency.exponentialRampToValueAtTime(Math.max(600, pluck.hz * 2), time + decay);
    envelope.gain.setValueAtTime(0.0001, time);
    envelope.gain.exponentialRampToValueAtTime(0.075 + strength * 0.14, time + 0.009);
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + decay);
    tone.connect(lowpass);
    overtone.connect(glint).connect(lowpass);
    lowpass.connect(envelope).connect(mix);
    let disposed = false;
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      for (const node of [tone, overtone, glint, lowpass, envelope]) node.disconnect();
      this.voices.delete(voice);
    };
    const voice: Voice = {
      stop: () => {
        if (disposed) return;
        tone.stop();
        overtone.stop();
        cleanup();
      },
    };
    this.voices.add(voice);
    tone.addEventListener('ended', cleanup, { once: true });
    tone.start(time);
    overtone.start(time);
    tone.stop(time + decay + 0.025);
    overtone.stop(time + decay + 0.025);
  }

  panic() {
    for (const voice of this.voices) voice.stop();
    this.refreshReverb();
  }

  async suspend() {
    this.panic();
    // Call suspend even during a pending resume so Stop/visibility wins the race.
    if (this.context && this.context.state !== 'closed') {
      try {
        await this.context.suspend();
      } catch {
        /* Closing or unsupported browser. */
      }
    }
  }
}
