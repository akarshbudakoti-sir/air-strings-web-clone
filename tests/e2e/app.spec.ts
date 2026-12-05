import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  getGumCallCount,
  getMockStats,
  installCameraSpy,
  installMockHands,
  setMockPhase,
  setMockStartError,
} from './mock-hands';

const evidenceDir = process.env.CAMSTRINGS_EVIDENCE_DIR?.trim() || '';

function maybeSavePath(filename: string): string | null {
  if (!evidenceDir) return null;
  mkdirSync(evidenceDir, { recursive: true });
  return join(evidenceDir, filename);
}

function attachErrorGuards(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error.stack || error.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  return {
    assertClean: () => {
      expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join('\n')}`).toEqual([]);
      expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([]);
    },
  };
}

test.describe('CamStrings E2E (deterministic mocked hands & error states)', () => {
  test('start screen never requests camera or loads model before clicking Start', async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    const visionRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/vision/')) {
        visionRequests.push(req.url());
      }
    });

    await installCameraSpy(page, 'spy');
    await page.goto('/');

    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');
    await expect(page.locator('#start')).toBeVisible();
    await expect(page.locator('#start')).toHaveText('Start Camera');
    await expect(page.locator('#stage-hint')).toBeVisible();
    await expect(page.locator('#notice')).toContainText('video stays local; nothing is uploaded');
    await expect(page.locator('#hands-count')).toHaveText('0');
    await expect(page.locator('#strings-count')).toHaveText('0');
    await expect(page.locator('#latest-note')).toHaveText('—');

    await page.waitForTimeout(500);
    expect(await getGumCallCount(page)).toBe(0);
    expect(visionRequests).toEqual([]);

    const shot = maybeSavePath('desktop-1440x900-start.png');
    if (shot) {
      await page.screenshot({ path: shot, fullPage: true });
    }

    errors.assertClean();
  });

  test('tracks 0, 1, and 2 hands (0, 4, 13 strings), plucks notes with sparks, and resets on Panic', async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await installMockHands(page, { initialPhase: 'none' });
    await page.goto('/');

    expect((await getMockStats(page)).startCalls).toBe(0);

    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running');
    await expect(page.locator('#stage')).toHaveAttribute('data-tracker', 'mock');
    await expect(page.locator('#stage-hint')).toBeHidden();

    // 0 hands -> 0 strings and no-hands guidance
    await expect(page.locator('#hands-count')).toHaveText('0');
    await expect(page.locator('#strings-count')).toHaveText('0');
    await expect(page.locator('#notice')).toContainText('No hands detected');

    // 1 hand -> 4 adjacent strings
    await setMockPhase(page, 'one-hand');
    await expect(page.locator('#hands-count')).toHaveText('1');
    await expect(page.locator('#strings-count')).toHaveText('4');

    // 2 hands -> 13 strings (4 + 4 adjacent + 5 cross-hand)
    await setMockPhase(page, 'two-hands');
    await expect(page.locator('#hands-count')).toHaveText('2');
    await expect(page.locator('#strings-count')).toHaveText('13');

    // Pull strings taut, then apply a sharp perpendicular flick to pluck
    await setMockPhase(page, 'two-hands-spread');
    await page.waitForTimeout(140);
    await setMockPhase(page, 'two-hands-pluck');

    await expect
      .poll(async () => Number((await page.locator('#stage').getAttribute('data-plucks')) ?? '0'))
      .toBeGreaterThanOrEqual(1);

    await expect(page.locator('#latest-note')).toHaveText(/^[A-G]#?\d$/);

    await expect
      .poll(async () =>
        Number((await page.locator('#stage').getAttribute('data-particles')) ?? '0'),
      )
      .toBeGreaterThan(0);

    const activeShot = maybeSavePath('desktop-1440x900-active-plucked.png');
    if (activeShot) {
      // Trigger a fresh flick right before capture so traveling sparks are vivid in the screenshot
      await setMockPhase(page, 'two-hands-spread');
      await page.waitForTimeout(200);
      await setMockPhase(page, 'two-hands-pluck');
      await page.waitForTimeout(90);
      await page.screenshot({ path: activeShot, fullPage: true });
    }

    // Panic clears plucks, particles, and latest note immediately
    await page.locator('#panic').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-plucks', '0');
    await expect(page.locator('#stage')).toHaveAttribute('data-particles', '0');
    await expect(page.locator('#latest-note')).toHaveText('—');

    await page.locator('#stop').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');

    errors.assertClean();
  });

  test('persists settings across reload and enforces maxHands=1', async ({ page }) => {
    const errors = attachErrorGuards(page);
    await installMockHands(page, { initialPhase: 'two-hands' });
    await page.goto('/');

    await page.locator('#settings-button').click();
    await expect(page.locator('#settings')).toBeVisible();

    await page.locator('#sensitivity').fill('1.5');
    await page.locator('#sensitivity').dispatchEvent('input');
    await page.locator('#scale').selectOption('pentatonic');
    await page.locator('#volume').fill('0.45');
    await page.locator('#volume').dispatchEvent('input');
    await page.locator('#landmarks').check();
    await page.locator('#preview').uncheck();
    await page.locator('#reduced-motion').check();
    await page.locator('#max-hands').selectOption('1');

    const settingsShot = maybeSavePath('desktop-1440x900-settings.png');
    if (settingsShot) {
      await page.screenshot({ path: settingsShot, fullPage: true });
    }

    await page.locator('#settings button[type="submit"]').first().click();
    await expect(page.locator('#settings')).toBeHidden();

    await page.locator('#mute').click();
    await expect(page.locator('#mute')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#mute')).toHaveText('Unmute');

    await page.reload();

    await expect(page.locator('#mute')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#mute')).toHaveText('Unmute');

    await page.locator('#settings-button').click();
    await expect(page.locator('#sensitivity')).toHaveValue('1.5');
    await expect(page.locator('#scale')).toHaveValue('pentatonic');
    await expect(page.locator('#volume')).toHaveValue('0.45');
    await expect(page.locator('#landmarks')).toBeChecked();
    await expect(page.locator('#preview')).not.toBeChecked();
    await expect(page.locator('#reduced-motion')).toBeChecked();
    await expect(page.locator('#max-hands')).toHaveValue('1');
    await page.locator('#settings button[type="submit"]').first().click();

    // With maxHands=1 persisted, 2 mocked hands are capped at 1 hand / 4 strings
    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running');
    await expect(page.locator('#hands-count')).toHaveText('1');
    await expect(page.locator('#strings-count')).toHaveText('4');

    await page.locator('#stop').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');

    errors.assertClean();
  });

  test('repeated stop/start cycles clean up without duplicate loops or leaked samplers', async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await installMockHands(page, { initialPhase: 'two-hands' });
    await page.goto('/');

    for (let cycle = 1; cycle <= 3; cycle++) {
      await setMockPhase(page, 'two-hands');
      await page.locator('#start').click();
      await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running');
      await expect(page.locator('#hands-count')).toHaveText('2');
      await expect(page.locator('#strings-count')).toHaveText('13');

      if (cycle === 2) {
        await setMockPhase(page, 'two-hands-pluck');
        await expect
          .poll(async () =>
            Number((await page.locator('#stage').getAttribute('data-plucks')) ?? '0'),
          )
          .toBeGreaterThanOrEqual(1);
      }

      if (cycle === 3) {
        // Sample rate should stay bounded to one reader loop (~28 Hz, <= 24 samples per 400ms)
        const before = (await getMockStats(page)).sampleCalls;
        await page.waitForTimeout(400);
        const after = (await getMockStats(page)).sampleCalls;
        expect(after - before).toBeGreaterThan(2);
        expect(after - before).toBeLessThanOrEqual(24);
      }

      await page.locator('#stop').click();
      await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');
      await expect(page.locator('#hands-count')).toHaveText('0');
      await expect(page.locator('#strings-count')).toHaveText('0');
      await expect(page.locator('#stage')).not.toHaveAttribute('data-tracker', /.+/);

      const stoppedStats = await getMockStats(page);
      expect(stoppedStats.startCalls).toBe(cycle);
      expect(stoppedStats.stopCalls).toBe(cycle);

      // Confirm sampling has actually stopped
      await page.waitForTimeout(220);
      const afterWaitStats = await getMockStats(page);
      expect(afterWaitStats.sampleCalls).toBe(stoppedStats.sampleCalls);
    }

    errors.assertClean();
  });

  test('shows actionable error for camera permission denied', async ({ page }) => {
    const errors = attachErrorGuards(page);
    await installCameraSpy(page, 'NotAllowedError');
    await page.goto('/');

    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'error');
    await expect(page.locator('#notice')).toContainText('Camera access denied');
    await expect(page.locator('#start')).toBeVisible();
    expect(await getGumCallCount(page)).toBe(1);

    errors.assertClean();
  });

  test('shows actionable error when no camera is found', async ({ page }) => {
    const errors = attachErrorGuards(page);
    await installCameraSpy(page, 'NotFoundError');
    await page.goto('/');

    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'error');
    await expect(page.locator('#notice')).toContainText('No camera found');
    await expect(page.locator('#start')).toBeVisible();

    errors.assertClean();
  });

  test('shows actionable error when browser camera API is unsupported', async ({ page }) => {
    const errors = attachErrorGuards(page);
    await installCameraSpy(page, 'unsupported');
    await page.goto('/');

    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'error');
    await expect(page.locator('#notice')).toContainText('Couldn’t start the camera');

    errors.assertClean();
  });

  test('shows actionable error on hand-tracking model failure and recovers cleanly on retry', async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await installMockHands(page, { initialPhase: 'two-hands', startError: 'ModelError' });
    await page.goto('/');

    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'error');
    await expect(page.locator('#notice')).toContainText('hand-tracking model');

    // Clear failure and confirm clean recovery on next click
    await setMockStartError(page, null);
    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running');
    await expect(page.locator('#hands-count')).toHaveText('2');
    await expect(page.locator('#strings-count')).toHaveText('13');

    await page.locator('#stop').click();
    errors.assertClean();
  });

  test('handles visibilitychange pause/resume and mobile 390x844 resize cleanly', async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await installMockHands(page, { initialPhase: 'two-hands' });
    await page.goto('/');

    await page.locator('#start').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'running');
    await expect(page.locator('#hands-count')).toHaveText('2');
    await expect(page.locator('#strings-count')).toHaveText('13');

    // Simulate tab hidden
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(page.locator('#notice')).toContainText('Tracking paused while this tab is hidden');
    await expect(page.locator('#stage')).toHaveAttribute('data-audio', 'suspended');
    const pausedSamples = (await getMockStats(page)).sampleCalls;
    await page.waitForTimeout(220);
    expect((await getMockStats(page)).sampleCalls).toBe(pausedSamples);

    // Simulate tab visible again
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(page.locator('#hands-count')).toHaveText('2');
    await expect(page.locator('#strings-count')).toHaveText('13');

    // Resize to mobile 390x844 and verify layout + tracking + pluck
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#hands-count')).toHaveText('2');
    await expect(page.locator('#strings-count')).toHaveText('13');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);

    await setMockPhase(page, 'two-hands-spread');
    await page.waitForTimeout(160);
    await setMockPhase(page, 'two-hands-pluck');

    await expect
      .poll(async () => Number((await page.locator('#stage').getAttribute('data-plucks')) ?? '0'))
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () =>
        Number((await page.locator('#stage').getAttribute('data-particles')) ?? '0'),
      )
      .toBeGreaterThan(0);

    const mobileActiveShot = maybeSavePath('mobile-390x844-active-plucked.png');
    if (mobileActiveShot) {
      await page.waitForTimeout(60);
      await page.screenshot({ path: mobileActiveShot, fullPage: true });
    }

    await page.locator('#stop').click();
    await expect(page.locator('#stage')).toHaveAttribute('data-mode', 'idle');

    const mobileStartShot = maybeSavePath('mobile-390x844-start.png');
    if (mobileStartShot) {
      await page.screenshot({ path: mobileStartShot, fullPage: true });
    }

    errors.assertClean();
  });
});
