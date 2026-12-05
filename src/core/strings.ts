import {
  clamp,
  crossingSpeed,
  distance,
  midpoint,
  perpendicularSpeed,
  scale,
  sub,
  unitMetric,
} from './geometry';
import type { Metric, Point } from './geometry';
import { mapPitch } from './pitch';
import type { PitchScale } from './pitch';

export const FINGERTIPS = [4, 8, 12, 16, 20] as const;
export const TAUT_AT = 0.18;
export const COOLDOWN_SECONDS = 0.16;
const MAX_ANCHORED = 6;
const MAX_HAND_GAP = 0.25;

export interface HandFrame {
  id: string;
  points: readonly Point[];
}
export interface StringState {
  id: string;
  kind: 'adjacent' | 'cross' | 'pinch';
  a: Point;
  b: Point;
  restLength: number;
  length: number;
  tension: number;
  velocity: number;
  hz: number;
  note: string;
  taut: boolean;
  vibration: number;
  lastPluck: number;
}
export interface Pluck {
  id: string;
  kind: StringState['kind'];
  a: Point;
  b: Point;
  hz: number;
  note: string;
  strength: number;
}
interface Candidate {
  id: string;
  a: Point;
  b: Point;
  kind: StringState['kind'];
  rest?: number;
}
interface Pinch {
  a: Point;
  b: Point;
  base: number;
  maximum: number;
}
export interface StringSettings {
  sensitivity: number;
  scale: PitchScale;
  metric?: Metric;
}

export const tensionFor = (length: number, rest: number) =>
  clamp((length - rest) / Math.max(0.025, rest), 0, 2.4);
export const cooldownReady = (now: number, last: number) => now - last >= COOLDOWN_SECONDS;
const valid = (p: Point | undefined): p is Point =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

/** Two thresholds (on/off) suppress noisy retriggers during the same movement. */
export function pluckSignal(
  speed: number,
  tensionDrop: number,
  dt: number,
  sensitivity: number,
  taut: boolean,
) {
  if (dt <= 0 || dt > MAX_HAND_GAP) return 0;
  const gain = clamp(sensitivity, 0.5, 2);
  const flick = (speed * gain) / (taut ? 0.77 : 1.13);
  const release = tensionDrop >= 0.065 ? (tensionDrop * gain) / dt / 3.1 : 0;
  return Math.max(flick, release);
}

function endpoints(hands: readonly HandFrame[]) {
  const out: Candidate[] = [];
  for (const hand of hands) {
    for (let i = 1; i < FINGERTIPS.length; i++) {
      const a = hand.points[FINGERTIPS[i - 1]!];
      const b = hand.points[FINGERTIPS[i]!];
      if (valid(a) && valid(b)) out.push({ id: `${hand.id}:${i}`, a, b, kind: 'adjacent' });
    }
  }
  const [left, right] = hands;
  if (left && right) {
    for (const i of FINGERTIPS) {
      const a = left.points[i];
      const b = right.points[i];
      if (valid(a) && valid(b))
        out.push({ id: `${left.id}:${right.id}:${i}`, a, b, kind: 'cross' });
    }
  }
  return out;
}

function pinchPosition(hand: HandFrame, metric: Metric, wasPinched: boolean) {
  const thumb = hand.points[4];
  const index = hand.points[8];
  const wrist = hand.points[0];
  const knuckle = hand.points[9];
  if (!valid(thumb) || !valid(index) || !valid(wrist) || !valid(knuckle)) return;
  const palm = distance(wrist, knuckle, metric);
  if (palm < 0.018 || distance(thumb, index, metric) > palm * (wasPinched ? 0.44 : 0.27)) return;
  return midpoint(thumb, index);
}

export class StringEngine {
  private current = new Map<string, StringState>();
  private fired = new Set<string>();
  private previousTips = new Map<string, Point>();
  private anchored: Candidate[] = [];
  private sequence = 0;
  private pinch: Pinch | undefined;
  private lastFrame: number | undefined;
  strings: readonly StringState[] = [];

  reset() {
    this.current.clear();
    this.fired.clear();
    this.previousTips.clear();
    this.anchored = [];
    this.pinch = undefined;
    this.lastFrame = undefined;
    this.strings = [];
  }

  update(input: readonly HandFrame[], time: number, settings: StringSettings): Pluck[] {
    const hands = input.slice(0, 2).sort((a, b) => a.id.localeCompare(b.id));
    const metric = settings.metric ?? unitMetric;
    const elapsed = this.lastFrame === undefined ? Infinity : time - this.lastFrame;
    const dt = elapsed > 0 && elapsed <= MAX_HAND_GAP ? Math.max(1 / 100, elapsed) : 0;
    this.lastFrame = time;
    const tips = new Map<string, Point>();
    for (const hand of hands) {
      for (const i of FINGERTIPS) {
        const point = hand.points[i];
        if (valid(point)) tips.set(`${hand.id}:${i}`, point);
      }
    }
    if (dt === 0) this.pinch = undefined;
    const a = hands[0] ? pinchPosition(hands[0], metric, !!this.pinch) : undefined;
    const b = hands[1] ? pinchPosition(hands[1], metric, !!this.pinch) : undefined;
    const drafts: Candidate[] = [];
    if (a && b) {
      const length = distance(a, b, metric);
      if (!this.pinch) this.pinch = { a, b, base: length, maximum: length };
      this.pinch.a = a;
      this.pinch.b = b;
      this.pinch.maximum = Math.max(length, this.pinch.maximum);
      drafts.push({ id: 'pinch:draft', kind: 'pinch', a, b, rest: this.pinch.base });
    } else if (this.pinch) {
      const { a, b, base, maximum } = this.pinch;
      const length = distance(a, b, metric);
      if (hands.length === 2 && maximum - base >= 0.048 && length >= 0.07) {
        this.anchored.push({
          id: `pinch:${++this.sequence}`,
          kind: 'pinch',
          a,
          b,
          rest: length * 0.86,
        });
        if (this.anchored.length > MAX_ANCHORED) this.anchored.shift();
      }
      this.pinch = undefined;
    }
    const next = new Map<string, StringState>();
    const nextFired = new Set<string>();
    const plucks: Pluck[] = [];
    const candidates = [...endpoints(hands), ...this.anchored, ...drafts];
    for (const item of candidates) {
      const prev = this.current.get(item.id);
      const length = distance(item.a, item.b, metric);
      const restLength = Math.max(0.025, item.rest ?? prev?.restLength ?? length);
      const tension = tensionFor(length, restLength);
      const taut = tension >= TAUT_AT;
      let velocity = 0;
      if (prev && dt) {
        const va = scale(sub(item.a, prev.a), 1 / dt);
        const vb = scale(sub(item.b, prev.b), 1 / dt);
        velocity = Math.max(
          perpendicularSpeed(prev.a, prev.b, sub(va, vb), metric),
          perpendicularSpeed(prev.a, prev.b, va, metric) * 0.32,
          perpendicularSpeed(prev.a, prev.b, vb, metric) * 0.32,
        );
        if (item.kind === 'pinch' && item.id !== 'pinch:draft') {
          for (const [tip, now] of tips) {
            const before = this.previousTips.get(tip);
            if (before)
              velocity = Math.max(velocity, crossingSpeed(item.a, item.b, before, now, dt, metric));
          }
        }
      }
      const signal = pluckSignal(
        velocity,
        (prev?.tension ?? tension) - tension,
        dt,
        settings.sensitivity,
        taut || !!prev?.taut,
      );
      const { hz, note } = mapPitch(length, settings.scale);
      let lastPluck = prev?.lastPluck ?? -Infinity;
      let vibration = (prev?.vibration ?? 0) * Math.exp(-5.5 * (dt || 0.18));
      if (signal >= 1 && !this.fired.has(item.id) && cooldownReady(time, lastPluck)) {
        const strength = clamp(0.32 + (signal - 1) * 0.27, 0.32, 1);
        lastPluck = time;
        vibration = strength;
        plucks.push({ id: item.id, kind: item.kind, a: item.a, b: item.b, hz, note, strength });
      }
      if (signal >= 1 || (signal > 0.53 && this.fired.has(item.id))) nextFired.add(item.id);
      next.set(item.id, {
        ...item,
        restLength,
        length,
        tension,
        taut,
        velocity,
        hz,
        note,
        vibration,
        lastPluck,
      });
    }
    this.fired = nextFired;
    this.previousTips = tips;
    this.current = next;
    this.strings = [...next.values()];
    return plucks;
  }
}
