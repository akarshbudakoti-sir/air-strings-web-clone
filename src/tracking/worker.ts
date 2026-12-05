import { createLandmarker, unpack } from './mediapipe';
import type { VisionInput, VisionOutput } from './types';

let tracker: Awaited<ReturnType<typeof createLandmarker>> | undefined;
const respond = (message: VisionOutput) => self.postMessage(message);
self.addEventListener('message', async (event: MessageEvent<VisionInput>) => {
  const message = event.data;
  try {
    if (message.type === 'init') {
      tracker = await createLandmarker(message.assets);
      respond({ type: 'ready' });
      return;
    }
    try {
      if (!tracker) throw new Error('Hand tracker not started');
      respond({
        type: 'result',
        hands: unpack(tracker.detectForVideo(message.bitmap, message.timestamp)),
      });
    } finally {
      message.bitmap.close();
    }
  } catch (error) {
    respond({
      type: 'error',
      message: error instanceof Error ? error.message : 'Hand tracker failed',
    });
  }
});
