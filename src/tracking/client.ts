import type { FrameReader, RawHand, VisionInput, VisionOutput } from './types';

type Pending = { resolve: (output: VisionOutput) => void; reject: (reason: Error) => void };
const stopped = () => new DOMException('Tracking stopped', 'AbortError');

class WorkerReader implements FrameReader {
  readonly intervalMs = 1000 / 28;
  private pending: Pending | undefined;
  private closed = false;
  private worker: Worker;

  constructor(assets: string) {
    this.worker = new Worker(new URL('frame-worker.js', assets));
    this.worker.addEventListener('message', (event: MessageEvent<VisionOutput>) => {
      const request = this.pending;
      this.pending = undefined;
      if (event.data.type === 'error') request?.reject(new Error(event.data.message));
      else request?.resolve(event.data);
    });
    this.worker.addEventListener('error', (event) => {
      event.preventDefault();
      this.fail(new Error(event.message || 'Hand tracking worker failed'));
    });
  }

  private fail(error: Error) {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    this.pending?.reject(error);
    this.pending = undefined;
  }

  private call(message: VisionInput, transfer: Transferable[] = [], timeoutMs = 14_000) {
    return new Promise<VisionOutput>((resolve, reject) => {
      if (this.closed) {
        reject(stopped());
        return;
      }
      if (this.pending) {
        reject(new Error('Hand tracking is already reading a frame'));
        return;
      }
      const timer = window.setTimeout(
        () => this.fail(new Error('Hand tracking timed out')),
        timeoutMs,
      );
      this.pending = {
        resolve: (data) => {
          window.clearTimeout(timer);
          resolve(data);
        },
        reject: (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
      };
      try {
        this.worker.postMessage(message, transfer);
      } catch (error) {
        if (message.type === 'frame') message.bitmap.close();
        this.fail(error instanceof Error ? error : new Error('Frame transfer failed'));
      }
    });
  }

  async init(assets: string) {
    await this.call({ type: 'init', assets }, [], 45_000);
  }

  async read(video: HTMLVideoElement, timestamp: number): Promise<readonly RawHand[]> {
    if (this.closed) throw stopped();
    const bitmap = await createImageBitmap(video, {
      resizeWidth: Math.min(video.videoWidth, 512),
      resizeQuality: 'low',
    });
    if (this.closed) {
      bitmap.close();
      throw stopped();
    }
    const result = await this.call({ type: 'frame', bitmap, timestamp }, [bitmap]);
    return result.type === 'result' ? result.hands : [];
  }

  close() {
    this.fail(stopped());
  }
}

async function openWorker(assets: string, signal: AbortSignal) {
  const reader = new WorkerReader(assets);
  const abort = () => reader.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await reader.init(assets);
    return reader;
  } catch (error) {
    reader.close();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function openMain(assets: string, signal: AbortSignal): Promise<FrameReader> {
  const { createLandmarker, unpack } = await import('./mediapipe');
  signal.throwIfAborted();
  const tracker = await createLandmarker(assets);
  if (signal.aborted) {
    tracker.close();
    throw stopped();
  }
  return {
    intervalMs: 1000 / 18,
    read: async (video, time) => unpack(tracker.detectForVideo(video, time)),
    close: () => tracker.close(),
  };
}

export async function openReader(assets: string, signal: AbortSignal, forceMain = false) {
  signal.throwIfAborted();
  if (
    !forceMain &&
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof createImageBitmap === 'function'
  ) {
    try {
      return await openWorker(assets, signal);
    } catch {
      signal.throwIfAborted();
    }
  }
  return openMain(assets, signal);
}
