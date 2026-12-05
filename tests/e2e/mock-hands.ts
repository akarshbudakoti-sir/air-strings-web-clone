import type { Page } from '@playwright/test';

export type MockPhase =
  | 'none'
  | 'one-hand'
  | 'two-hands'
  | 'two-hands-spread'
  | 'two-hands-pluck'
  | 'two-hands-pluck-low';

export type MockStartErrorKind = 'NotAllowedError' | 'NotFoundError' | 'ModelError' | null;

export interface MockHarnessStats {
  phase: MockPhase;
  startCalls: number;
  stopCalls: number;
  sampleCalls: number;
  startError: MockStartErrorKind;
}

export interface MockInitOptions {
  initialPhase?: MockPhase;
  startError?: MockStartErrorKind;
  width?: number;
  height?: number;
}

interface MockControlApi {
  setPhase: (phase: MockPhase) => void;
  setStartError: (kind: MockStartErrorKind) => void;
  getStats: () => MockHarnessStats;
}

declare global {
  interface Window {
    __CAMSTRINGS_TEST_CTRL__?: MockControlApi;
    __CAMSTRINGS_GUM_CALLS__?: number;
  }
}

/**
 * Installs `window.__CAMSTRINGS_MOCK__` (active only under Vite `--mode test`)
 * and `window.__CAMSTRINGS_TEST_CTRL__` so Playwright tests drive hand phases
 * manually without timing-dependent animation loops.
 */
export async function installMockHands(page: Page, options: MockInitOptions = {}): Promise<void> {
  const initialPhase: MockPhase = options.initialPhase ?? 'none';
  const initialStartError: MockStartErrorKind = options.startError ?? null;
  const width = options.width ?? 640;
  const height = options.height ?? 480;

  await page.addInitScript(
    ({ phase0, error0, vw, vh }) => {
      type Pt = { x: number; y: number; z?: number };
      type RawHand = { points: Pt[]; handedness?: 'Left' | 'Right' };

      let phase = phase0;
      let startError = error0;
      let startCalls = 0;
      let stopCalls = 0;
      let sampleCalls = 0;

      // Builds an anatomically ordered 21-point hand in unmirrored [0..1] video space.
      // Because coverPoint mirrors X (1 - x), cx > 0.5 renders on the left half of the stage.
      function buildHand(
        cx: number,
        cy: number,
        handedness: 'Left' | 'Right',
        spread = 1,
        tipDy = 0,
      ): RawHand {
        const dir = handedness === 'Left' ? -1 : 1; // thumb points inward toward center
        const s = spread;
        const wrist: Pt = { x: cx, y: cy + 0.21, z: 0 };

        // Thumb (1..4): kept far enough from index tip (8) to avoid accidental pinch.
        const thumb: Pt[] = [
          { x: cx + dir * 0.045 * s, y: cy + 0.16, z: -0.01 },
          { x: cx + dir * 0.085 * s, y: cy + 0.1, z: -0.02 },
          { x: cx + dir * 0.118 * s, y: cy + 0.04, z: -0.02 },
          { x: cx + dir * 0.142 * s, y: cy - 0.015 + tipDy, z: -0.03 },
        ];

        // Index (5..8)
        const index: Pt[] = [
          { x: cx + dir * 0.045 * s, y: cy + 0.04, z: 0 },
          { x: cx + dir * 0.052 * s, y: cy - 0.04, z: -0.01 },
          { x: cx + dir * 0.056 * s, y: cy - 0.1, z: -0.01 },
          { x: cx + dir * 0.06 * s, y: cy - 0.155 + tipDy, z: -0.02 },
        ];

        // Middle (9..12)
        const middle: Pt[] = [
          { x: cx + dir * 0.005 * s, y: cy + 0.025, z: 0 },
          { x: cx + dir * 0.004 * s, y: cy - 0.06, z: -0.01 },
          { x: cx + dir * 0.003 * s, y: cy - 0.13, z: -0.01 },
          { x: cx + dir * 0.002 * s, y: cy - 0.19 + tipDy, z: -0.02 },
        ];

        // Ring (13..16)
        const ring: Pt[] = [
          { x: cx - dir * 0.035 * s, y: cy + 0.04, z: 0 },
          { x: cx - dir * 0.042 * s, y: cy - 0.035, z: -0.01 },
          { x: cx - dir * 0.048 * s, y: cy - 0.095, z: -0.01 },
          { x: cx - dir * 0.054 * s, y: cy - 0.15 + tipDy, z: -0.02 },
        ];

        // Pinky (17..20)
        const pinky: Pt[] = [
          { x: cx - dir * 0.072 * s, y: cy + 0.065, z: 0 },
          { x: cx - dir * 0.088 * s, y: cy + 0.005, z: -0.01 },
          { x: cx - dir * 0.102 * s, y: cy - 0.045, z: -0.01 },
          { x: cx - dir * 0.116 * s, y: cy - 0.095 + tipDy, z: -0.02 },
        ];

        return {
          handedness,
          points: [wrist, ...thumb, ...index, ...middle, ...ring, ...pinky],
        };
      }

      function handsForPhase(current: typeof phase): RawHand[] {
        switch (current) {
          case 'none':
            return [];
          case 'one-hand':
            return [buildHand(0.68, 0.56, 'Left', 1.0, 0)];
          case 'two-hands':
            return [buildHand(0.71, 0.56, 'Left', 1.0, 0), buildHand(0.29, 0.56, 'Right', 1.0, 0)];
          case 'two-hands-spread':
            return [
              buildHand(0.79, 0.56, 'Left', 1.24, 0),
              buildHand(0.21, 0.56, 'Right', 1.24, 0),
            ];
          case 'two-hands-pluck':
            // Sharp vertical fingertip displacement perpendicular to the horizontal cross strings
            return [
              buildHand(0.79, 0.56, 'Left', 1.24, 0.06),
              buildHand(0.21, 0.56, 'Right', 1.24, -0.22),
            ];
          case 'two-hands-pluck-low':
            return [
              buildHand(0.79, 0.56, 'Left', 1.24, -0.06),
              buildHand(0.21, 0.56, 'Right', 1.24, 0.22),
            ];
          default:
            return [];
        }
      }

      const w = window as unknown as {
        __CAMSTRINGS_MOCK__?: {
          start?: () => Promise<void>;
          sample: (timestampMs: number) => RawHand[];
          stop?: () => void;
          width?: number;
          height?: number;
        };
        __CAMSTRINGS_TEST_CTRL__?: MockControlApi;
      };

      w.__CAMSTRINGS_MOCK__ = {
        width: vw,
        height: vh,
        start: async () => {
          startCalls += 1;
          if (startError === 'NotAllowedError') {
            throw new DOMException('Camera permission denied by test', 'NotAllowedError');
          }
          if (startError === 'NotFoundError') {
            throw new DOMException('No webcam found in test', 'NotFoundError');
          }
          if (startError === 'ModelError') {
            throw new Error('Failed to load hand-tracking model in test');
          }
        },
        sample: () => {
          sampleCalls += 1;
          return handsForPhase(phase);
        },
        stop: () => {
          stopCalls += 1;
        },
      };

      w.__CAMSTRINGS_TEST_CTRL__ = {
        setPhase: (next) => {
          phase = next;
        },
        setStartError: (kind) => {
          startError = kind;
        },
        getStats: () => ({
          phase,
          startCalls,
          stopCalls,
          sampleCalls,
          startError,
        }),
      };
    },
    { phase0: initialPhase, error0: initialStartError, vw: width, vh: height },
  );
}

export async function setMockPhase(page: Page, phase: MockPhase): Promise<void> {
  await page.evaluate((next) => {
    window.__CAMSTRINGS_TEST_CTRL__?.setPhase(next);
  }, phase);
}

export async function setMockStartError(page: Page, kind: MockStartErrorKind): Promise<void> {
  await page.evaluate((next) => {
    window.__CAMSTRINGS_TEST_CTRL__?.setStartError(next);
  }, kind);
}

export async function getMockStats(page: Page): Promise<MockHarnessStats> {
  return page.evaluate(() => {
    const stats = window.__CAMSTRINGS_TEST_CTRL__?.getStats();
    if (!stats) throw new Error('Mock harness not installed on window');
    return stats;
  });
}

/**
 * Installs a spy on `navigator.mediaDevices.getUserMedia` to verify camera access
 * is never requested before Start, or to inject deterministic camera errors.
 */
export async function installCameraSpy(
  page: Page,
  mode: 'spy' | 'NotAllowedError' | 'NotFoundError' | 'unsupported' = 'spy',
): Promise<void> {
  await page.addInitScript((spyMode) => {
    const w = window as unknown as { __CAMSTRINGS_GUM_CALLS__?: number };
    w.__CAMSTRINGS_GUM_CALLS__ = 0;

    if (spyMode === 'unsupported') {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: undefined,
      });
      return;
    }

    const existing = navigator.mediaDevices;
    const original = existing?.getUserMedia?.bind(existing);
    const wrapped = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
      w.__CAMSTRINGS_GUM_CALLS__ = (w.__CAMSTRINGS_GUM_CALLS__ ?? 0) + 1;
      if (spyMode === 'NotAllowedError') {
        throw new DOMException('Permission denied', 'NotAllowedError');
      }
      if (spyMode === 'NotFoundError') {
        throw new DOMException('Requested device not found', 'NotFoundError');
      }
      if (!original) {
        throw new Error('No underlying getUserMedia');
      }
      return original(constraints);
    };

    if (existing) {
      Object.defineProperty(existing, 'getUserMedia', {
        configurable: true,
        value: wrapped,
      });
    } else {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: wrapped },
      });
    }
  }, mode);
}

export async function getGumCallCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__CAMSTRINGS_GUM_CALLS__ ?? 0);
}
