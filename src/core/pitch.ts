import { clamp } from './geometry';

export type PitchScale = 'continuous' | 'pentatonic';
export const MIN_HZ = 110;
export const MAX_HZ = 1046.5022612023945;
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const pentatonic = [0, 2, 4, 7, 9]; // C major pentatonic
export const fromMidi = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
export const toMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);

export function mapPitch(length: number, tuning: PitchScale = 'continuous') {
  const safeLength = Number.isFinite(length) ? Math.max(0, length) : 0;
  const continuous = clamp(54 / (safeLength + 0.026), MIN_HZ, MAX_HZ);
  const midi = toMidi(continuous);
  let note = Math.round(midi);
  if (tuning === 'pentatonic') {
    let best = Infinity;
    for (let candidate = 45; candidate <= 84; candidate++) {
      const difference = Math.abs(midi - candidate);
      if (pentatonic.includes(candidate % 12) && difference < best) {
        note = candidate;
        best = difference;
      }
    }
  }
  return {
    hz: tuning === 'pentatonic' ? fromMidi(note) : continuous,
    note: `${names[note % 12]}${Math.floor(note / 12) - 1}`,
  };
}
