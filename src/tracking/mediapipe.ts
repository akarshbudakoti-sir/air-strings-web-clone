import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { RawHand } from './types';

export async function createLandmarker(assets: string) {
  const wasm = await FilesetResolver.forVisionTasks(
    new URL('wasm/', assets).href.replace(/\/$/, ''),
  );
  return HandLandmarker.createFromOptions(wasm, {
    baseOptions: { modelAssetPath: new URL('hand_landmarker.task', assets).href, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.52,
    minHandPresenceConfidence: 0.52,
    minTrackingConfidence: 0.55,
  });
}

export function unpack(result: HandLandmarkerResult): RawHand[] {
  return result.landmarks.map((points, index) => ({
    points,
    handedness: result.handedness[index]?.[0]?.categoryName,
  }));
}
