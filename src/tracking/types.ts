import type { Point } from '../core/geometry';

export interface RawHand {
  points: readonly Point[];
  handedness?: string;
}
export interface FrameReader {
  readonly intervalMs: number;
  read(video: HTMLVideoElement, timestamp: number): Promise<readonly RawHand[]>;
  close(): void;
}
export type VisionInput =
  | { type: 'init'; assets: string }
  | { type: 'frame'; bitmap: ImageBitmap; timestamp: number };
export type VisionOutput =
  | { type: 'ready' }
  | { type: 'result'; hands: RawHand[] }
  | { type: 'error'; message: string };
