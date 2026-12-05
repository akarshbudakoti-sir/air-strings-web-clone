import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { getGumCallCount, installCameraSpy } from './mock-hands';

const hasRealHandVideoFixture = Boolean(process.env.CAMSTRINGS_FAKE_VIDEO?.trim());
const evidenceDir = process.env.CAMSTRINGS_EVIDENCE_DIR?.trim() || '';
const BENIGN_TFLITE_XNNPACK_INFO = /^INFO:\s*Created TensorFlow Lite XNNPACK delegate for CPU\.?$/;

test.describe('CamStrings real MediaPipe smoke (Chromium fake video stream)', () => {
  test.setTimeout(90_000);

  test('loads real HandLandmarker on click, processes live video frames, and stops/restarts cleanly', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const benignTfliteInfo: string[] = [];
    const visionRequests: string[] = [];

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
    page.on('request', (req) => {
      if (req.url().includes('/vision/')) {
        visionRequests.push(req.url());
      }
    });

    await installCameraSpy(page, 'spy');
    await page.goto('/');

    // Before clicking Start: zero camera requests and zero MediaPipe asset requests
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');
    await page.waitForTimeout(400);
    expect(await getGumCallCount(page)).toBe(0);
    expect(visionRequests).toEqual([]);

    // Start real camera + MediaPipe HandLandmarker (no __CAMSTRINGS_MOCK__)
    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running', {
      timeout: 45_000,
    });
    await expect(page.locator('#stage')).toHaveAttribute('data-tracker', /^(worker|main)$/);
    expect(await getGumCallCount(page)).toBe(1);
    expect(visionRequests.length).toBeGreaterThan(0);

    // Confirm real video frames are flowing into <video id="camera">
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const video = document.getElementById('camera') as HTMLVideoElement | null;
            return video
              ? { ready: video.readyState, w: video.videoWidth, h: video.videoHeight }
              : null;
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({ ready: expect.any(Number), w: expect.any(Number), h: expect.any(Number) });

    const videoInfo = await page.evaluate(() => {
      const video = document.getElementById('camera') as HTMLVideoElement;
      return { ready: video.readyState, w: video.videoWidth, h: video.videoHeight };
    });
    expect(videoInfo.ready).toBeGreaterThanOrEqual(2);
    expect(videoInfo.w).toBeGreaterThan(0);
    expect(videoInfo.h).toBeGreaterThan(0);

    if (hasRealHandVideoFixture) {
      // With a real hand photo/video fixture, verify real MediaPipe detects >= 1 hand and >= 4 strings
      await expect
        .poll(async () => Number((await page.locator('#hands-count').textContent()) ?? '0'), {
          timeout: 20_000,
        })
        .toBeGreaterThanOrEqual(1);
      await expect
        .poll(async () => Number((await page.locator('#strings-count').textContent()) ?? '0'), {
          timeout: 15_000,
        })
        .toBeGreaterThanOrEqual(4);

      if (evidenceDir) {
        mkdirSync(evidenceDir, { recursive: true });
        await page.screenshot({
          path: join(evidenceDir, 'desktop-1440x900-mediapipe-real-hand.png'),
          fullPage: true,
        });
      }
    } else {
      // Default Chromium fake device shows a synthetic test pattern (no hands) -> graceful no-hands state
      await expect(page.locator('#notice')).toContainText('No hands detected', { timeout: 15_000 });
    }

    // Stop cleanly and verify stream detachment
    await page.locator('#stop').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');
    const detachedAfterStop = await page.evaluate(() => {
      const video = document.getElementById('camera') as HTMLVideoElement;
      return video.srcObject === null;
    });
    expect(detachedAfterStop).toBe(true);

    // Restart once more to verify MediaPipe + stream re-initialization works cleanly
    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running', {
      timeout: 45_000,
    });
    await expect(page.locator('#stage')).toHaveAttribute('data-tracker', /^(worker|main)$/);
    expect(await getGumCallCount(page)).toBe(2);

    await page.waitForTimeout(800);
    await page.locator('#stop').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');

    // Note: TFLite WASM emits a benign INFO line via stderr on init; report separately, never hide real errors.
    if (benignTfliteInfo.length > 0) {
      test.info().annotations.push({
        type: 'tflite-info',
        description: `${benignTfliteInfo.length}x "${benignTfliteInfo[0]}"`,
      });
    }

    expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([]);
  });
});
