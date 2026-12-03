import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { createDashboardPreviewServer, dashboardFixture } from './fixture.mjs';

const fixture = dashboardFixture();
const server = await createDashboardPreviewServer({ fixture });
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const output = process.env.DASHBOARD_SCREENSHOTS || '/tmp/servus-dashboard-qa';
await mkdir(output, { recursive: true });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // 1. Monitor -> Docker Events
  await page.goto(`${base}/monitor`);
  await expect(page.getByRole('heading', { name: 'Monitor', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Docker Events', exact: true }).click();
  await expect(page.locator('.sv-stream-pill')).toContainText('Live');
  await expect(page.locator('.sv-event-tr').first()).toBeVisible();
  await expect(page.locator('.sv-event-action-pill', { hasText: 'exec_start' }).first()).toBeVisible();

  // Test Pause + buffered event counter + Resume
  const pauseBtn = page.getByRole('button', { name: 'Pause', exact: true });
  await pauseBtn.click();
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  await expect(page.locator('.sv-stream-pill')).toContainText(/\+\d+/);
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('.sv-stream-pill')).toContainText('Live');

  // Test Hide exec filter
  const hideExecCheckbox = page.getByLabel('Hide exec', { exact: true });
  await hideExecCheckbox.check();
  await expect(page.locator('.sv-event-action-pill', { hasText: /^exec_/ })).toHaveCount(0);
  await hideExecCheckbox.uncheck();
  await expect(page.locator('.sv-event-action-pill', { hasText: 'exec_start' }).first()).toBeVisible();

  // Expand an exec_start row to verify untruncated command inspection
  const execRow = page.locator('.sv-event-tr', { hasText: 'exec_start' }).first();
  await execRow.getByRole('button', { name: 'Inspect event details', exact: true }).click();
  await expect(page.locator('.sv-event-command-pre').first()).toContainText('exec_start: /bin/sh -c node -e');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${output}/monitor-events-1440.png` });

  // Test Clear
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.locator('.sv-event-tr')).toHaveCount(0);

  // 2. Monitor -> Storage
  await page.getByRole('tab', { name: 'Storage', exact: true }).click();
  await expect(page.locator('.host-storage-kpi')).toHaveCount(4);
  await expect(page.locator('.sv-storage-tr').first()).toContainText('postgres');
  await expect(page.locator('.sv-storage-table thead th').nth(2)).toHaveAttribute('aria-sort', 'descending');

  // Sort by Project ascending and back to Size descending
  await page.locator('.sv-storage-table thead th button', { hasText: 'Project' }).click();
  await expect(page.locator('.sv-storage-table thead th').nth(0)).toHaveAttribute('aria-sort', 'ascending');
  await page.locator('.sv-storage-table thead th button', { hasText: 'Size' }).click();
  await expect(page.locator('.sv-storage-table thead th').nth(2)).toHaveAttribute('aria-sort', 'descending');
  await expect(page.locator('.sv-storage-tr').first()).toContainText('postgres');

  // Search filter
  const storageSearch = page.getByRole('searchbox', { name: 'Filter service storage', exact: true });
  await storageSearch.fill('staging-db');
  await expect(page.locator('.sv-storage-tr')).toHaveCount(1);
  await storageSearch.fill('');
  await expect(page.locator('.sv-storage-tr')).toHaveCount(10);

  // Expand postgres storage paths drawer
  await page.getByRole('button', { name: 'Inspect storage paths for postgres', exact: true }).click();
  await expect(page.locator('.sv-storage-drawer')).toContainText('/var/lib/postgresql/wal');
  await page.screenshot({ path: `${output}/monitor-storage-1440.png` });

  // 3. Responsive widths (768 and 375) with zero horizontal overflow
  for (const width of [768, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('tab', { name: 'Storage', exact: true }).click();
    await expect(page.locator('.sv-storage-tr').first()).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true, `${width}: Storage tab has no horizontal overflow`);
    if (width === 375) {
      await page.screenshot({ path: `${output}/monitor-storage-375.png` });
    }

    await page.getByRole('tab', { name: 'Docker Events', exact: true }).click();
    await expect(page.locator('.sv-event-tr').first()).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true, `${width}: Docker Events tab has no horizontal overflow`);
    if (width === 375) {
      await page.screenshot({ path: `${output}/monitor-events-375.png` });
    }
  }

  // 4. Service action bar: Logs + Force rebuild
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/services/website`);
  const toolbar = page.locator('.sv-action-toolbar-top');
  await expect(toolbar.getByRole('link', { name: 'Logs', exact: true })).toBeVisible();
  const forceRebuildBtn = toolbar.getByRole('button', { name: 'Force rebuild', exact: true });
  await expect(forceRebuildBtn).toBeEnabled();
  await page.screenshot({ path: `${output}/service-toolbar-1440.png` });

  // Open Force rebuild confirmation modal and dismiss
  await forceRebuildBtn.click();
  await expect(page.getByRole('heading', { name: 'Force rebuild website?', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Click Logs button and verify ?tab=logs + active button state
  await toolbar.getByRole('link', { name: 'Logs', exact: true }).click();
  await expect(page).toHaveURL(`${base}/services/website?tab=logs`);
  await expect(toolbar.getByRole('link', { name: 'Logs', exact: true })).toHaveClass(/\bis-active\b/);

  // Image-only service: Logs visible, Force rebuild visible and disabled with explanation
  await page.goto(`${base}/services/api`);
  await expect(toolbar.getByRole('link', { name: 'Logs', exact: true })).toBeVisible();
  const disabledRebuildBtn = toolbar.getByRole('button', { name: 'Force rebuild', exact: true });
  await expect(disabledRebuildBtn).toBeDisabled();
  await expect(disabledRebuildBtn).toHaveAttribute('title', /Git, Dockerfile, and archive builds/);

  assert.deepEqual(errors, []);
  console.log('PASS: Monitor Docker Events, Storage breakdown, responsive widths, and Service Logs/Force rebuild QA');
} finally {
  await browser.close();
  await server.close();
}
