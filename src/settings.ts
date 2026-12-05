import { clamp } from './core/geometry';
import type { PitchScale } from './core/pitch';

export interface Settings {
  sensitivity: number;
  scale: PitchScale;
  volume: number;
  landmarks: boolean;
  preview: boolean;
  reducedMotion: boolean;
  maxHands: 1 | 2;
  muted: boolean;
}

const key = 'camstrings-settings-v1';
const defaults: Settings = {
  sensitivity: 1,
  scale: 'continuous',
  volume: 0.66,
  landmarks: false,
  preview: true,
  reducedMotion: false,
  maxHands: 2,
  muted: false,
};

export function sanitizeSettings(input: unknown, preferReduced = false): Settings {
  const data = typeof input === 'object' && input !== null ? (input as Partial<Settings>) : {};
  const number = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
  const boolean = (value: unknown, fallback: boolean) =>
    typeof value === 'boolean' ? value : fallback;
  return {
    sensitivity: number(data.sensitivity, defaults.sensitivity, 0.5, 2),
    scale: data.scale === 'pentatonic' ? 'pentatonic' : 'continuous',
    volume: number(data.volume, defaults.volume, 0, 1),
    landmarks: boolean(data.landmarks, defaults.landmarks),
    preview: boolean(data.preview, defaults.preview),
    reducedMotion: boolean(data.reducedMotion, preferReduced),
    maxHands: data.maxHands === 1 ? 1 : 2,
    muted: boolean(data.muted, defaults.muted),
  };
}

export function loadSettings(): Settings {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    return sanitizeSettings(JSON.parse(localStorage.getItem(key) ?? 'null'), reduce);
  } catch {
    return sanitizeSettings(null, reduce);
  }
}

export function saveSettings(value: Settings) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Optional browser storage. */
  }
}
