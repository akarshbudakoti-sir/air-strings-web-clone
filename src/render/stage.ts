import type { HandFrame, Pluck, StringState } from '../core/strings';

export interface RenderOptions {
  landmarks: boolean;
  reducedMotion: boolean;
}

interface Spark {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  t: number;
  vt: number;
  offset: number;
  vOffset: number;
  size: number;
  r: number;
  g: number;
  b: number;
  life: number;
  maxLife: number;
  traveler: boolean;
}

interface PluckFlash {
  x: number;
  y: number;
  note: string;
  strength: number;
  r: number;
  g: number;
  b: number;
  life: number;
  maxLife: number;
}

const FINGERTIP_INDICES = [4, 8, 12, 16, 20] as const;

const HAND_CONNECTIONS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
];

const MAX_PARTICLES = 240;
const MAX_FLASHES = 24;
const PARTICLE_CAP_BY_QUALITY = [48, 120, 220] as const;
const SEGMENTS_BY_QUALITY = [8, 14, 24] as const;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function stringSeed(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 1000) / 1000;
}

function tensionRgb(
  tension: number,
  vibration: number,
  kind: StringState['kind'],
): readonly [number, number, number] {
  const energy = clamp(tension * 0.85 + vibration * 0.65, 0, 1.35);

  if (kind === 'pinch') {
    const t = clamp(energy, 0, 1);
    return [
      Math.round(lerp(130, 255, t)),
      Math.round(lerp(220, 175, t)),
      Math.round(lerp(255, 238, t)),
    ];
  }

  if (energy < 0.5) {
    const t = energy / 0.5;
    // Electric cyan (#00e5ff) -> luminous violet-indigo (#9d7bff)
    return [
      Math.round(lerp(0, 157, t)),
      Math.round(lerp(229, 123, t)),
      Math.round(lerp(255, 255, t)),
    ];
  }

  if (energy < 1.0) {
    const t = (energy - 0.5) / 0.5;
    // Violet-indigo (#9d7bff) -> neon magenta (#ff2fb9)
    return [
      Math.round(lerp(157, 255, t)),
      Math.round(lerp(123, 47, t)),
      Math.round(lerp(255, 185, t)),
    ];
  }

  const t = clamp((energy - 1.0) / 0.35, 0, 1);
  // Neon magenta -> hot incandescent pink-white
  return [255, Math.round(lerp(47, 210, t)), Math.round(lerp(185, 245, t))];
}

function createSpark(): Spark {
  return {
    ax: 0,
    ay: 0,
    bx: 0,
    by: 0,
    t: 0.5,
    vt: 0,
    offset: 0,
    vOffset: 0,
    size: 2,
    r: 0,
    g: 229,
    b: 255,
    life: 0,
    maxLife: 0.4,
    traveler: true,
  };
}

function createFlash(): PluckFlash {
  return {
    x: 0,
    y: 0,
    note: '',
    strength: 0,
    r: 0,
    g: 229,
    b: 255,
    life: 0,
    maxLife: 0.65,
  };
}

export class StageRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly sparks: Spark[];
  private readonly flashes: PluckFlash[];

  private activeSparks = 0;
  private activeFlashes = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private elapsed = 0;

  // Rolling FPS tracking for graceful visual degradation.
  private avgDt = 1 / 60;
  private lowFpsTimer = 0;
  private highFpsTimer = 0;
  private quality: 0 | 1 | 2 = 2;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.sparks = Array.from({ length: MAX_PARTICLES }, createSpark);
    this.flashes = Array.from({ length: MAX_FLASHES }, createFlash);
    this.resize();
  }

  get particleCount(): number {
    return this.activeSparks;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.round(this.canvas.clientWidth || rect.width || 640));
    const cssHeight = Math.max(1, Math.round(this.canvas.clientHeight || rect.height || 360));
    const maxDpr = this.quality === 0 ? 1 : 2;
    const nextDpr = clamp(window.devicePixelRatio || 1, 1, maxDpr);

    if (cssWidth === this.width && cssHeight === this.height && nextDpr === this.dpr) {
      return;
    }

    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = nextDpr;
    this.canvas.width = Math.max(1, Math.round(cssWidth * nextDpr));
    this.canvas.height = Math.max(1, Math.round(cssHeight * nextDpr));

    if (this.ctx) {
      this.ctx.setTransform(nextDpr, 0, 0, nextDpr, 0, 0);
    }
  }

  reset(): void {
    this.activeSparks = 0;
    this.activeFlashes = 0;
    this.elapsed = 0;
    this.lowFpsTimer = 0;
    this.highFpsTimer = 0;

    if (this.ctx) {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.ctx.clearRect(0, 0, this.width, this.height);
    }
  }

  render(
    hands: readonly HandFrame[],
    strings: readonly StringState[],
    plucks: readonly Pluck[],
    dt: number,
    options: RenderOptions,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.width <= 1 || this.height <= 1) {
      this.resize();
    }

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    this.elapsed += safeDt;
    this.updateQuality(safeDt);

    if (!options.reducedMotion && plucks.length > 0) {
      for (const pluck of plucks) {
        this.spawnPluckEffects(pluck);
      }
    } else if (options.reducedMotion && plucks.length > 0) {
      for (const pluck of plucks) {
        this.spawnFlashOnly(pluck);
      }
    }

    this.stepParticles(safeDt, options.reducedMotion);
    this.stepFlashes(safeDt);

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    this.drawStageBackdrop(ctx, strings.length > 0 || hands.length > 0);

    if (options.landmarks && hands.length > 0) {
      this.drawLandmarks(ctx, hands);
    }

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    if (strings.length > 0) {
      this.drawStrings(ctx, strings, options.reducedMotion);
    }

    if (hands.length > 0) {
      this.drawFingertipHalos(ctx, hands, strings, options.reducedMotion);
    }

    if (this.activeSparks > 0) {
      this.drawSparks(ctx);
    }

    if (this.activeFlashes > 0) {
      this.drawFlashes(ctx, options.reducedMotion);
    }

    ctx.restore();
  }

  private updateQuality(dt: number): void {
    this.avgDt = this.avgDt * 0.9 + dt * 0.1;
    const fps = 1 / Math.max(0.004, this.avgDt);

    if (this.quality === 2 && fps < 45) {
      this.lowFpsTimer += dt;
      this.highFpsTimer = 0;
      if (this.lowFpsTimer >= 0.65) {
        this.quality = 1;
        this.lowFpsTimer = 0;
      }
    } else if (this.quality === 1 && fps < 32) {
      this.lowFpsTimer += dt;
      this.highFpsTimer = 0;
      if (this.lowFpsTimer >= 0.65) {
        this.quality = 0;
        this.lowFpsTimer = 0;
      }
    } else if (this.quality === 0 && fps > 48) {
      this.highFpsTimer += dt;
      this.lowFpsTimer = 0;
      if (this.highFpsTimer >= 1.6) {
        this.quality = 1;
        this.highFpsTimer = 0;
      }
    } else if (this.quality === 1 && fps > 55) {
      this.highFpsTimer += dt;
      this.lowFpsTimer = 0;
      if (this.highFpsTimer >= 1.8) {
        this.quality = 2;
        this.highFpsTimer = 0;
      }
    } else {
      this.lowFpsTimer = Math.max(0, this.lowFpsTimer - dt * 0.5);
      this.highFpsTimer = Math.max(0, this.highFpsTimer - dt * 0.5);
    }
  }

  private allocateSpark(): Spark | null {
    const cap = PARTICLE_CAP_BY_QUALITY[this.quality];
    if (this.activeSparks < cap && this.activeSparks < MAX_PARTICLES) {
      const spark = this.sparks[this.activeSparks];
      if (!spark) return null;
      this.activeSparks++;
      return spark;
    }

    // Recycle oldest spark cleanly so memory remains strictly bounded.
    let oldestIndex = -1;
    let maxRatio = -1;
    for (let i = 0; i < this.activeSparks; i++) {
      const s = this.sparks[i];
      if (!s) continue;
      const ratio = s.life / Math.max(0.05, s.maxLife);
      if (ratio > maxRatio) {
        maxRatio = ratio;
        oldestIndex = i;
      }
    }
    return oldestIndex >= 0 ? (this.sparks[oldestIndex] ?? null) : null;
  }

  private spawnPluckEffects(pluck: Pluck): void {
    const ax = pluck.a.x * this.width;
    const ay = pluck.a.y * this.height;
    const bx = pluck.b.x * this.width;
    const by = pluck.b.y * this.height;
    const strength = clamp(pluck.strength, 0.25, 1.5);
    const [r, g, b] = tensionRgb(0.85, strength, pluck.kind);

    this.spawnFlashOnly(pluck);

    // Two primary traveling sparks racing from the pluck center toward both ends.
    const originT = 0.4 + Math.random() * 0.2;
    const directions = [-1, 1] as const;
    for (const dir of directions) {
      const s = this.allocateSpark();
      if (!s) break;
      s.ax = ax;
      s.ay = ay;
      s.bx = bx;
      s.by = by;
      s.t = originT;
      s.vt = dir * (1.55 + strength * 0.95);
      s.offset = 0;
      s.vOffset = (Math.random() - 0.5) * 14;
      s.size = 2.6 + strength * 1.4;
      s.r = 255;
      s.g = Math.round(lerp(g, 240, 0.45));
      s.b = Math.round(lerp(b, 255, 0.45));
      s.life = 0;
      s.maxLife = 0.34 + Math.random() * 0.14;
      s.traveler = true;
    }

    // Trailing harmonic embers scattering gently off the vibrating string.
    const emberCount = this.quality === 2 ? 12 : this.quality === 1 ? 7 : 3;
    for (let i = 0; i < emberCount; i++) {
      const s = this.allocateSpark();
      if (!s) break;
      const cyanMix = i % 3 === 0;
      s.ax = ax;
      s.ay = ay;
      s.bx = bx;
      s.by = by;
      s.t = 0.12 + Math.random() * 0.76;
      s.vt = (Math.random() - 0.5) * 0.95;
      s.offset = (Math.random() - 0.5) * 6;
      s.vOffset = (Math.random() - 0.5) * (46 + strength * 38);
      s.size = 1.2 + Math.random() * 2.1;
      s.r = cyanMix ? 64 : r;
      s.g = cyanMix ? 232 : g;
      s.b = cyanMix ? 255 : b;
      s.life = 0;
      s.maxLife = 0.38 + Math.random() * 0.38;
      s.traveler = false;
    }
  }

  private spawnFlashOnly(pluck: Pluck): void {
    const mx = (pluck.a.x + pluck.b.x) * 0.5 * this.width;
    const my = (pluck.a.y + pluck.b.y) * 0.5 * this.height;
    const strength = clamp(pluck.strength, 0.25, 1.5);
    const [r, g, b] = tensionRgb(0.85, strength, pluck.kind);

    let flash: PluckFlash | undefined;
    if (this.activeFlashes < MAX_FLASHES) {
      flash = this.flashes[this.activeFlashes];
      if (flash) this.activeFlashes++;
    } else {
      flash = this.flashes[0];
    }

    if (!flash) return;
    flash.x = mx;
    flash.y = my;
    flash.note = pluck.note;
    flash.strength = strength;
    flash.r = r;
    flash.g = g;
    flash.b = b;
    flash.life = 0;
    flash.maxLife = 0.72;
  }

  private stepParticles(dt: number, reducedMotion: boolean): void {
    const lifeScale = reducedMotion ? 3.5 : 1;
    let i = 0;
    while (i < this.activeSparks) {
      const s = this.sparks[i];
      if (!s) break;
      s.life += dt * lifeScale;
      s.t += s.vt * dt;
      s.offset += s.vOffset * dt;
      s.vOffset *= Math.pow(0.18, dt);

      const outOfBounds = s.traveler && (s.t < -0.02 || s.t > 1.02);
      if (s.life >= s.maxLife || outOfBounds) {
        const lastIndex = this.activeSparks - 1;
        const last = this.sparks[lastIndex];
        if (last && i !== lastIndex) {
          this.sparks[i] = last;
          this.sparks[lastIndex] = s;
        }
        this.activeSparks--;
      } else {
        i++;
      }
    }
  }

  private stepFlashes(dt: number): void {
    let i = 0;
    while (i < this.activeFlashes) {
      const f = this.flashes[i];
      if (!f) break;
      f.life += dt;
      if (f.life >= f.maxLife) {
        const lastIndex = this.activeFlashes - 1;
        const last = this.flashes[lastIndex];
        if (last && i !== lastIndex) {
          this.flashes[i] = last;
          this.flashes[lastIndex] = f;
        }
        this.activeFlashes--;
      } else {
        i++;
      }
    }
  }

  private drawStageBackdrop(ctx: CanvasRenderingContext2D, active: boolean): void {
    const w = this.width;
    const h = this.height;

    // Subtle dark stage vignette so glowing strings pop cleanly over camera video.
    const cx = w * 0.5;
    const cy = h * 0.5;
    const outerRadius = Math.hypot(w, h) * 0.58;
    const vignette = ctx.createRadialGradient(cx, cy, Math.min(w, h) * 0.16, cx, cy, outerRadius);
    vignette.addColorStop(0, active ? 'rgba(5, 10, 22, 0.08)' : 'rgba(6, 12, 26, 0.24)');
    vignette.addColorStop(1, active ? 'rgba(2, 5, 12, 0.56)' : 'rgba(2, 4, 10, 0.72)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);

    // Subtle precision optical-harp reference hairlines.
    ctx.save();
    ctx.strokeStyle = active ? 'rgba(56, 189, 248, 0.055)' : 'rgba(56, 189, 248, 0.075)';
    ctx.lineWidth = 1;
    const stepY = h / 6;
    ctx.beginPath();
    for (let i = 1; i < 6; i++) {
      const y = Math.round(stepY * i) + 0.5;
      ctx.moveTo(22, y);
      ctx.lineTo(36, y);
      ctx.moveTo(w - 36, y);
      ctx.lineTo(w - 22, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawLandmarks(ctx: CanvasRenderingContext2D, hands: readonly HandFrame[]): void {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const hand of hands) {
      const pts = hand.points;
      if (pts.length === 0) continue;

      ctx.strokeStyle = 'rgba(125, 211, 252, 0.36)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
        const a = pts[startIdx];
        const b = pts[endIdx];
        if (!a || !b) continue;
        ctx.moveTo(a.x * this.width, a.y * this.height);
        ctx.lineTo(b.x * this.width, b.y * this.height);
      }
      ctx.stroke();

      ctx.fillStyle = 'rgba(186, 230, 253, 0.62)';
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (!p) continue;
        ctx.beginPath();
        ctx.arc(p.x * this.width, p.y * this.height, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private drawStrings(
    ctx: CanvasRenderingContext2D,
    strings: readonly StringState[],
    reducedMotion: boolean,
  ): void {
    const segments = SEGMENTS_BY_QUALITY[this.quality];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const str of strings) {
      const ax = str.a.x * this.width;
      const ay = str.a.y * this.height;
      const bx = str.b.x * this.width;
      const by = str.b.y * this.height;
      const dx = bx - ax;
      const dy = by - ay;
      const pixelLen = Math.hypot(dx, dy);
      if (pixelLen < 2) continue;

      const nx = -dy / pixelLen;
      const ny = dx / pixelLen;

      const [r, g, b] = tensionRgb(str.tension, str.vibration, str.kind);
      const tautBoost = str.taut ? 1 : 0;
      const vib = clamp(str.vibration, 0, 1.6);
      const tensionNorm = clamp(str.tension, 0, 1.5);
      const baseWidth = 1.5 + tensionNorm * 1.45 + tautBoost * 0.9 + vib * 1.3;

      const amplitude = reducedMotion
        ? 0
        : Math.min(28, vib * (10 + Math.min(pixelLen * 0.045, 16)));
      const seed = stringSeed(str.id);
      const visualFreq = 26 + clamp((str.hz - 110) / 900, 0, 1) * 34;
      const wavePhase = this.elapsed * visualFreq + seed * Math.PI * 2;
      const waveOsc = Math.sin(wavePhase);
      const overtoneOsc = Math.sin(wavePhase * 2.03 + 1.1) * 0.28;

      const tracePath = () => {
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        if (amplitude < 0.35) {
          ctx.lineTo(bx, by);
          return;
        }
        for (let s = 1; s < segments; s++) {
          const u = s / segments;
          const env = Math.sin(u * Math.PI);
          const harmonic = env * waveOsc + Math.sin(u * Math.PI * 2) * env * overtoneOsc;
          const disp = harmonic * amplitude;
          ctx.lineTo(ax + dx * u + nx * disp, ay + dy * u + ny * disp);
        }
        ctx.lineTo(bx, by);
      };

      const makeStroke = (alpha: number): string | CanvasGradient => {
        if (str.kind === 'cross' && this.quality >= 1) {
          const grad = ctx.createLinearGradient(ax, ay, bx, by);
          grad.addColorStop(0, `rgba(0, 229, 255, ${alpha.toFixed(3)})`);
          grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`);
          grad.addColorStop(1, `rgba(244, 63, 151, ${alpha.toFixed(3)})`);
          return grad;
        }
        return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
      };

      // Pass 1: Wide cheap additive bloom (high quality only).
      if (this.quality === 2) {
        tracePath();
        ctx.strokeStyle = makeStroke(0.14 + tautBoost * 0.08 + vib * 0.1);
        ctx.lineWidth = baseWidth * 4.6;
        ctx.stroke();
      }

      // Pass 2: Mid neon aura (high & medium quality).
      if (this.quality >= 1) {
        tracePath();
        ctx.strokeStyle = makeStroke(0.32 + tautBoost * 0.18 + vib * 0.16);
        ctx.lineWidth = baseWidth * 2.25;
        ctx.stroke();
      }

      // Pass 3: Primary luminous beam.
      tracePath();
      ctx.strokeStyle = makeStroke(0.76 + tautBoost * 0.16 + vib * 0.08);
      ctx.lineWidth = baseWidth;
      ctx.stroke();

      // Pass 4: Incandescent core filament.
      tracePath();
      const coreAlpha = clamp(0.45 + tensionNorm * 0.25 + tautBoost * 0.18 + vib * 0.24, 0, 1);
      ctx.strokeStyle = `rgba(245, 250, 255, ${coreAlpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(0.9, baseWidth * 0.34);
      ctx.stroke();

      // Anchored pinch strings receive luminous spatial pin nodes at both ends.
      if (str.kind === 'pinch') {
        this.drawAnchorNode(ctx, ax, ay, r, g, b, tautBoost + vib);
        this.drawAnchorNode(ctx, bx, by, r, g, b, tautBoost + vib);
      }
    }
  }

  private drawAnchorNode(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
    energy: number,
  ): void {
    const radius = 5.5 + clamp(energy, 0, 1.5) * 2.5;
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.72)`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawFingertipHalos(
    ctx: CanvasRenderingContext2D,
    hands: readonly HandFrame[],
    strings: readonly StringState[],
    reducedMotion: boolean,
  ): void {
    const pulse = reducedMotion ? 1 : 0.94 + Math.sin(this.elapsed * 4.5) * 0.06;

    for (const hand of hands) {
      for (let idx = 0; idx < FINGERTIP_INDICES.length; idx++) {
        const landmarkIndex = FINGERTIP_INDICES[idx];
        if (landmarkIndex === undefined) continue;
        const point = hand.points[landmarkIndex];
        if (!point) continue;

        const x = point.x * this.width;
        const y = point.y * this.height;

        // Check if any taut or vibrating string meets this fingertip for warm magenta accenting.
        let hot = 0;
        for (const str of strings) {
          const nearA = Math.abs(str.a.x - point.x) < 0.015 && Math.abs(str.a.y - point.y) < 0.015;
          const nearB = Math.abs(str.b.x - point.x) < 0.015 && Math.abs(str.b.y - point.y) < 0.015;
          if (nearA || nearB) {
            const level = (str.taut ? 0.55 : 0) + str.vibration * 0.7 + str.tension * 0.25;
            if (level > hot) hot = level;
          }
        }
        const heat = clamp(hot, 0, 1);
        const r = Math.round(lerp(0, 244, heat));
        const g = Math.round(lerp(229, 63, heat));
        const b = Math.round(lerp(255, 151, heat));

        // Soft outer radial bloom.
        const auraRadius = (16 + heat * 8) * pulse;
        if (this.quality >= 1) {
          const glow = ctx.createRadialGradient(x, y, 1, x, y, auraRadius);
          glow.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.45 + heat * 0.25).toFixed(3)})`);
          glow.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.12)`);
          glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(x, y, auraRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        // Signature double concentric neon fingertip rings (homage to CamStrings icon).
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.72 + heat * 0.24).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, y, (8.5 + heat * 2.5) * pulse, 0, Math.PI * 2);
        ctx.stroke();

        if (this.quality >= 1) {
          ctx.strokeStyle = `rgba(224, 247, 255, ${(0.52 + heat * 0.25).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(x, y, (5.2 + heat * 1.4) * pulse, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Crisp luminous core dot.
        ctx.fillStyle = 'rgba(245, 252, 255, 0.92)';
        ctx.beginPath();
        ctx.arc(x, y, 2.3 + heat * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawSparks(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < this.activeSparks; i++) {
      const s = this.sparks[i];
      if (!s) continue;

      const progress = clamp(s.life / Math.max(0.05, s.maxLife), 0, 1);
      const alpha = (1 - progress) * (1 - progress);
      if (alpha <= 0.01) continue;

      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;

      const x = s.ax + dx * s.t + nx * s.offset;
      const y = s.ay + dy * s.t + ny * s.offset;
      const radius = Math.max(0.8, s.size * (1 - progress * 0.45));

      if (s.traveler) {
        // Elongated luminous streak along the string direction.
        const trailLen = Math.min(22, len * 0.12);
        const dir = s.vt >= 0 ? -1 : 1;
        const tx = x + (dx / len) * trailLen * dir;
        const ty = y + (dy / len) * trailLen * dir;

        ctx.strokeStyle = `rgba(${s.r}, ${s.g}, ${s.b}, ${(alpha * 0.85).toFixed(3)})`;
        ctx.lineWidth = radius * 1.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, radius * 0.9, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(${s.r}, ${s.g}, ${s.b}, ${(alpha * 0.9).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawFlashes(ctx: CanvasRenderingContext2D, reducedMotion: boolean): void {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 12px "JetBrains Mono", ui-monospace, Menlo, monospace';

    for (let i = 0; i < this.activeFlashes; i++) {
      const f = this.flashes[i];
      if (!f) continue;

      const progress = clamp(f.life / Math.max(0.05, f.maxLife), 0, 1);
      const alpha = (1 - progress) * (1 - progress);
      if (alpha <= 0.02) continue;

      if (!reducedMotion) {
        const ringRadius = 10 + progress * (28 + f.strength * 18);
        ctx.strokeStyle = `rgba(${f.r}, ${f.g}, ${f.b}, ${(alpha * 0.55).toFixed(3)})`;
        ctx.lineWidth = 1.6 * (1 - progress * 0.5);
        ctx.beginPath();
        ctx.arc(f.x, f.y, ringRadius, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (f.note) {
        const rise = reducedMotion ? 0 : progress * 22;
        ctx.fillStyle = `rgba(238, 246, 255, ${(alpha * 0.9).toFixed(3)})`;
        ctx.fillText(f.note, f.x, f.y - 12 - rise);
      }
    }
  }
}
