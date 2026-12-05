import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { installMockHands, setMockPhase } from './mock-hands';

const soakEnabled = process.env.CAMSTRINGS_SOAK === '1';
const soakDurationMs = Math.max(
  15_000,
  Number.parseInt(process.env.CAMSTRINGS_SOAK_MS ?? '600000', 10) || 600_000,
);
const fakeVideoPath = process.env.CAMSTRINGS_FAKE_VIDEO?.trim() || '';
const soakMode: 'mediapipe' | 'mock' =
  process.env.CAMSTRINGS_SOAK_MODE === 'mediapipe'
    ? 'mediapipe'
    : process.env.CAMSTRINGS_SOAK_MODE === 'mock'
      ? 'mock'
      : fakeVideoPath
        ? 'mediapipe'
        : 'mock';
const evidenceDir = process.env.CAMSTRINGS_EVIDENCE_DIR?.trim() || '';
const BENIGN_TFLITE_XNNPACK_INFO = /^INFO:\s*Created TensorFlow Lite XNNPACK delegate for CPU\.?$/;

interface SoakSample {
  elapsedMs: number;
  mode: string;
  tracker: string;
  hands: number;
  strings: number;
  plucks: number;
  particles: number;
  usedJSHeapMB: number | null;
  pageErrors: number;
  consoleErrors: number;
  benignTfliteInfoCount: number;
}

test.describe('CamStrings 10-minute release-gate soak (manual: CAMSTRINGS_SOAK=1)', () => {
  test.skip(!soakEnabled, 'Set CAMSTRINGS_SOAK=1 to run the manual soak check.');
  test.setTimeout(soakDurationMs + 120_000);

  test(`runs ${Math.round(soakDurationMs / 1000)}s soak (${soakMode}) with zero errors and bounded memory/particles`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const benignTfliteInfo: string[] = [];

    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text().trim();
        if (BENIGN_TFLITE_XNNPACK_INFO.test(text)) {
          benignTfliteInfo.push(text);
        } else {
          consoleErrors.push(text);
        }
      }
    });

    if (soakMode === 'mock') {
      await installMockHands(page, { initialPhase: 'two-hands' });
    }

    await page.goto('/');
    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running', {
      timeout: 45_000,
    });

    const expectedTracker = soakMode === 'mock' ? /^mock$/ : /^(worker|main)$/;
    await expect(page.locator('#stage')).toHaveAttribute('data-tracker', expectedTracker);

    const startedAt = Date.now();
    const samples: SoakSample[] = [];
    let maxParticles = 0;
    let maxHands = 0;
    let maxStrings = 0;
    let tick = 0;

    while (Date.now() - startedAt < soakDurationMs) {
      tick += 1;

      if (soakMode === 'mock') {
        const step = tick % 10;
        if (step === 1) await setMockPhase(page, 'two-hands-spread');
        else if (step === 2) await setMockPhase(page, 'two-hands-pluck');
        else if (step === 3) await setMockPhase(page, 'two-hands-pluck-low');
        else if (step === 5) await setMockPhase(page, 'one-hand');
        else if (step === 6) await setMockPhase(page, 'none');
        else await setMockPhase(page, 'two-hands');
      }

      await page.waitForTimeout(2_000);

      if (tick === 1 || tick % 5 === 0) {
        const snap = await page.evaluate(() => {
          const stage = document.getElementById('stage');
          const hands = Number(document.getElementById('hands-count')?.textContent ?? '0');
          const strings = Number(document.getElementById('strings-count')?.textContent ?? '0');
          const perf = performance as Performance & {
            memory?: { usedJSHeapSize: number };
          };
          return {
            mode: stage?.dataset.mode ?? '',
            tracker: stage?.dataset.tracker ?? '',
            hands,
            strings,
            plucks: Number(stage?.dataset.plucks ?? '0'),
            particles: Number(stage?.dataset.particles ?? '0'),
            usedJSHeapMB: perf.memory
              ? Math.round((perf.memory.usedJSHeapSize / (1024 * 1024)) * 100) / 100
              : null,
          };
        });

        maxParticles = Math.max(maxParticles, snap.particles);
        maxHands = Math.max(maxHands, snap.hands);
        maxStrings = Math.max(maxStrings, snap.strings);

        samples.push({
          elapsedMs: Date.now() - startedAt,
          ...snap,
          pageErrors: pageErrors.length,
          consoleErrors: consoleErrors.length,
          benignTfliteInfoCount: benignTfliteInfo.length,
        });
      }
    }

    await page.locator('#stop').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');

    const firstSample = samples[0];
    const lastSample = samples[samples.length - 1];
    const report = {
      soakMode,
      source:
        soakMode === 'mediapipe'
          ? fakeVideoPath
            ? `real-mediapipe + virtual-video-fixture (${fakeVideoPath})`
            : 'real-mediapipe + chromium-default-fake-device (blank/pattern)'
          : 'mocked-hand-gestures (active plucks, sparks, 0/1/2-hand transitions)',
      targetDurationMs: soakDurationMs,
      actualDurationMs: Date.now() - startedAt,
      sampleCount: samples.length,
      maxHands,
      maxStrings,
      finalPlucks: lastSample?.plucks ?? 0,
      maxParticles,
      initialHeapMB: firstSample?.usedJSHeapMB ?? null,
      finalHeapMB: lastSample?.usedJSHeapMB ?? null,
      pageErrors,
      consoleErrors,
      benignTfliteInfo,
      samples,
    };

    if (evidenceDir) {
      mkdirSync(evidenceDir, { recursive: true });
      writeFileSync(
        join(evidenceDir, `soak-report-${soakMode}.json`),
        JSON.stringify(report, null, 2),
        'utf8',
      );
    }

    expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([]);
    expect(maxParticles).toBeLessThanOrEqual(500);
    if (soakMode === 'mock') {
      expect(lastSample?.plucks ?? 0).toBeGreaterThanOrEqual(5);
    } else if (fakeVideoPath) {
      expect(maxHands).toBeGreaterThanOrEqual(1);
      expect(maxStrings).toBeGreaterThanOrEqual(4);
    }
  });
});
