import { describe, expect, it } from 'vitest';
import {
  coverPoint,
  crossingSpeed,
  distance,
  perpendicularSpeed,
  viewportMetric,
} from '../../src/core/geometry';
import type { Point } from '../../src/core/geometry';
import { mapPitch, MAX_HZ, MIN_HZ } from '../../src/core/pitch';
import {
  cooldownReady,
  COOLDOWN_SECONDS,
  FINGERTIPS,
  pluckSignal,
  StringEngine,
  tensionFor,
} from '../../src/core/strings';
import type { HandFrame } from '../../src/core/strings';
import { sanitizeSettings } from '../../src/settings';
import { HandIdentity } from '../../src/tracking/identity';

const pt = (x: number, y: number): Point => ({ x, y });
const settings = { sensitivity: 1, scale: 'continuous' } as const;
const camera = { vw: 640, vh: 480, width: 640, height: 480 };
const hand = (id: string, x = 0.22, indexDy = 0, span = 0.05, pinched = false): HandFrame => {
  const points = Array.from({ length: 21 }, () => pt(x + 0.075, 0.51));
  points[0] = pt(x + 0.075, 0.59);
  points[9] = pt(x + 0.075, 0.46);
  for (const [i, landmark] of FINGERTIPS.entries()) {
    points[landmark] = pt(x + i * 0.05, 0.39);
  }
  points[8] = pinched ? pt(x + 0.008, 0.392) : pt(x + span, 0.39 + indexDy);
  return { id, points };
};

describe('viewport geometry', () => {
  it('matches the mirrored cover crop without clamping out-of-frame points', () => {
    expect(coverPoint(pt(0.5, 0.5), 640, 480, 390, 520)).toEqual({ x: 0.5, y: 0.5 });
    expect(coverPoint(pt(0, 0.5), 640, 480, 390, 520).x).toBeGreaterThan(1);
    expect(coverPoint(pt(0.75, 0.25), 640, 480, 640, 480)).toEqual({ x: 0.25, y: 0.25 });
  });
  it('uses physical screen units, not distorted normalized squares', () => {
    const metric = viewportMetric(800, 400);
    expect(distance(pt(0, 0), pt(0.5, 1), metric)).toBeCloseTo(Math.sqrt(0.5));
    expect(perpendicularSpeed(pt(0, 0), pt(1, 0), pt(4, 2), metric)).toBe(1);
    expect(perpendicularSpeed(pt(0, 0), pt(0, 0), pt(4, 2), metric)).toBe(0);
  });
  it('rejects parallel sweeps and crossing beyond a string end', () => {
    const a = pt(0.2, 0.5),
      b = pt(0.8, 0.5);
    expect(crossingSpeed(a, b, pt(0.5, 0.46), pt(0.5, 0.54), 0.04)).toBeCloseTo(2);
    expect(crossingSpeed(a, b, pt(0.15, 0.46), pt(0.15, 0.54), 0.04)).toBe(0);
    expect(crossingSpeed(a, b, pt(0.3, 0.46), pt(0.6, 0.46), 0.04)).toBe(0);
  });
});

describe('musical mapping', () => {
  it('is continuous and goes down as string length goes up', () => {
    expect(mapPitch(0.055).hz).toBeGreaterThan(mapPitch(0.13).hz);
    expect(mapPitch(0.17).hz).not.toEqual(mapPitch(0.171).hz);
  });
  it('clamps both ends and handles invalid lengths', () => {
    expect(mapPitch(0).hz).toBe(MAX_HZ);
    expect(mapPitch(Infinity).hz).toBe(MAX_HZ);
    expect(mapPitch(3).hz).toBe(MIN_HZ);
  });
  it('snaps to C major pentatonic without inverting the length relationship', () => {
    const notes = [0.035, 0.07, 0.09, 0.12, 0.2, 0.42, 0.9].map((len) =>
      mapPitch(len, 'pentatonic'),
    );
    expect(notes.every((pitch) => /^[CDEGA]\d$/.test(pitch.note))).toBe(true);
    expect(notes.map(({ hz }) => hz)).toEqual(notes.map(({ hz }) => hz).sort((a, b) => b - a));
  });
});

describe('real-time string engine', () => {
  it('grows 4 adjacent strings for one hand and 13 strings for two hands', () => {
    const engine = new StringEngine();
    expect(engine.update([], 0, settings)).toEqual([]);
    engine.update([hand('b', 0.56)], 0.04, settings);
    expect(engine.strings.map((string) => string.kind)).toEqual(Array(4).fill('adjacent'));
    expect(engine.update([hand('b', 0.56), hand('a')], 0.08, settings)).toEqual([]);
    expect(engine.strings.filter(({ kind }) => kind === 'cross')).toHaveLength(5);
    expect(engine.strings).toHaveLength(13);
    engine.update([], 0.12, settings);
    expect(engine.strings).toHaveLength(0);
  });
  it('calibrates rest length at appearance and increases tension only when stretched', () => {
    const engine = new StringEngine();
    expect(tensionFor(0.03, 0.05)).toBe(0);
    expect(tensionFor(0.07, 0.05)).toBeCloseTo(0.4);
    engine.update([hand('a')], 0, settings);
    engine.update([hand('a', 0.22, 0, 0.07)], 0.1, settings);
    expect(engine.strings[0]?.restLength).toBeCloseTo(0.05);
    expect(engine.strings[0]?.tension).toBeCloseTo(0.4);
    expect(engine.strings[0]?.taut).toBe(true);
  });
  it('detects a perpendicular flick without requiring a tension release', () => {
    const engine = new StringEngine();
    engine.update([hand('a')], 0, settings);
    const plucks = engine.update([hand('a', 0.22, 0.08)], 0.035, settings);
    expect(plucks.find(({ id }) => id === 'a:1')?.strength).toBeGreaterThan(0.3);
    expect(engine.strings[0]?.vibration).toBeGreaterThan(0);
  });
  it('detects release along the string even when perpendicular velocity is zero', () => {
    const engine = new StringEngine();
    engine.update([hand('a')], 0, settings);
    engine.update([hand('a', 0.22, 0, 0.106)], 0.12, settings);
    const plucks = engine.update([hand('a')], 0.16, settings);
    expect(plucks.some(({ id }) => id === 'a:1')).toBe(true);
    expect(engine.strings[0]?.velocity).toBeCloseTo(0);
  });
  it('rejects noisy release and stale frame velocities', () => {
    expect(pluckSignal(0, 0.01, 0.01, 2, true)).toBe(0);
    const engine = new StringEngine();
    engine.update([hand('a')], 1, settings);
    expect(engine.update([hand('a', 0.22, 0.2)], 1.3, settings)).toEqual([]);
  });
  it('fires once on one movement, then permits a separately timed flick', () => {
    const engine = new StringEngine();
    expect(cooldownReady(COOLDOWN_SECONDS, 0)).toBe(true);
    expect(cooldownReady(COOLDOWN_SECONDS - 0.001, 0)).toBe(false);
    engine.update([hand('a')], 0, settings);
    const first = engine.update([hand('a', 0.22, 0.075)], 0.036, settings);
    expect(first.some(({ id }) => id === 'a:1')).toBe(true);
    expect(engine.update([hand('a', 0.22, 0.15)], 0.07, settings)).toHaveLength(0);
    engine.update([hand('a', 0.22, 0.15)], 0.22, settings);
    expect(
      engine.update([hand('a', 0.22, 0.01)], 0.25, settings).some(({ id }) => id === 'a:1'),
    ).toBe(true);
  });
  it('anchors a stretched two-hand pinch, leaves it when hands go away and clears it on reset', () => {
    const engine = new StringEngine();
    engine.update([hand('a', 0.22, 0, 0.05, true), hand('b', 0.36, 0, 0.05, true)], 0, settings);
    expect(engine.strings.some(({ id }) => id === 'pinch:draft')).toBe(true);
    engine.update([hand('a', 0.16, 0, 0.05, true), hand('b', 0.45, 0, 0.05, true)], 0.07, settings);
    engine.update([hand('a', 0.16, 0, 0.08), hand('b', 0.45, 0, 0.08)], 0.1, settings);
    engine.update([], 0.15, settings);
    expect(engine.strings.map(({ kind }) => kind)).toEqual(['pinch']);
    engine.reset();
    expect(engine.strings).toHaveLength(0);
  });
});

describe('tracking identity and settings', () => {
  it('holds an identity even when the detector array order switches', () => {
    const identity = new HandIdentity();
    const left = { points: hand('left', 0.2).points, handedness: 'Left' };
    const right = { points: hand('right', 0.65).points, handedness: 'Right' };
    const first = identity.resolve([left, right], 0, 2, camera);
    const second = identity.resolve([right, left], 33, 2, camera);
    expect(second.map(({ id }) => id)).toEqual(first.map(({ id }) => id));
    expect(second[0]?.points[0]?.x).toBeCloseTo(first[0]?.points[0]?.x ?? -1);
    expect(identity.resolve([left, right], 66, 1, camera)).toHaveLength(1);
  });
  it('rejects corrupt saved settings and honors a reduced-motion preference', () => {
    expect(
      sanitizeSettings(
        { sensitivity: 9, volume: NaN, preview: 123, maxHands: 3, scale: 'bad' },
        true,
      ),
    ).toMatchObject({
      sensitivity: 2,
      volume: 0.66,
      preview: true,
      maxHands: 2,
      reducedMotion: true,
      scale: 'continuous',
    });
    expect(sanitizeSettings({ reducedMotion: false }, true).reducedMotion).toBe(false);
  });
});
