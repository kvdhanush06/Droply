#!/usr/bin/env node
/**
 * Droply transfer benchmark.
 *
 * Drives two real Chromium pages through the production build over loopback
 * and measures end-to-end throughput for each payload size, plus the
 * receiver's JS heap growth (in-memory receive path).
 *
 * Prerequisites:
 *   npm run build            # both workspaces (backend/dist + frontend/dist)
 *   npx playwright install chromium   # once
 *
 * Usage (from the repo root):
 *   node scripts/benchmark.mjs [--base http://127.0.0.1:8091] [--sizes 10,100] [--runs 3]
 *
 * Sizes are megabytes. Results are printed as a table and written to
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { argv, exit } from 'node:process';

function arg(name, fallback) {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback;
}

const BASE = arg('--base', 'http://127.0.0.1:8091');
const SIZES_MB = (arg('--sizes', '10,100') ?? '10,100').split(',').map((n) => Number.parseInt(n, 10));
const RUNS = Number.parseInt(arg('--runs', '3'), 10);

if (!SIZES_MB.every((n) => Number.isFinite(n) && n > 0) || !Number.isFinite(RUNS)) {
  console.error('Invalid arguments.');
  exit(1);
}

const results = [];

function chunkPayload(pattern, sizeBytes) {
  const repetitions = Math.ceil(sizeBytes / pattern.length);
  let out = pattern.repeat(repetitions);
  if (out.length > sizeBytes) out = out.slice(0, sizeBytes);
  return out;
}

async function heapGrowthMb(page) {
  const client = await page.context().newCDPSession(page);
  const metrics = await client.send('Performance.getMetrics');
  await client.detach();
  const jsHeap = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
  return jsHeap / (1024 * 1024);
}

async function runOnce(browser, sizeMb) {
  const sizeBytes = sizeMb * 1024 * 1024;
  const payload = chunkPayload('droply-benchmark:'.repeat(8), sizeBytes);

  const pageA = await browser.newPage();
  const pageB = await browser.newPage();

  await pageA.goto(BASE);
  await pageA.getByLabel(/this device.s name/i).first().fill('Bench A');
  await pageA.getByRole('button', { name: /create a room/i }).click();
  await pageA.locator('#room-heading').waitFor({ timeout: 15000 });

  await pageB.goto(pageA.url());
  await pageB.getByLabel(/this device.s name/i).first().fill('Bench B');
  // Two-step join: the name gate saves the device name, the interstitial's
  // "Join as <name>" button then confirms the join.
  const gate = pageB.getByRole('button', { name: /save.*join the room/i });
  if (await gate.count()) await gate.click();
  const joinAs = pageB.getByRole('button', { name: /join as /i });
  try {
    await joinAs.waitFor({ state: 'visible', timeout: 10000 });
  } catch {
    /* the gate may have joined directly */
  }
  if (await joinAs.count()) await joinAs.click();
  await pageB.locator('#room-heading').waitFor({ timeout: 15000 });
  await pageB.locator('.badge-success').first().waitFor({ timeout: 60000 }).catch(() => undefined);

  await pageA.locator('.peer-list').getByText('Bench B').waitFor({ timeout: 60000 });
  await pageA.locator('.badge-success').waitFor({ timeout: 60000 });

  const heapBefore = await heapGrowthMb(pageB);

  const file = { name: `bench-${sizeMb}mb.bin`, mimeType: 'application/octet-stream', buffer: Buffer.from(payload, 'utf8') };
  const [chooser] = await Promise.all([
    pageA.waitForEvent('filechooser', { timeout: 10000 }),
    pageA.locator('.dropzone').click(),
  ]);
  await chooser.setFiles(file);

  await pageB.getByText(/wants to send you/i).waitFor({ timeout: 30000 });
  const started = performance.now();
  await pageB.getByRole('button', { name: /accept all/i }).click();
  await pageB.locator('a[download], .transfer-item[data-direction="incoming"][data-active="false"] .badge-success').first().waitFor({
    timeout: Math.max(120_000, (sizeMb / 5) * 60_000),
  });
  const elapsedMs = performance.now() - started;
  const heapAfter = await heapGrowthMb(pageB);

  await pageA.close();
  await pageB.close();

  return {
    sizeMb,
    elapsedMs: Math.round(elapsedMs),
    throughputMbps: Number(((sizeMb * 8) / (elapsedMs / 1000) / 1000).toFixed(3)),
    heapGrowthMb: Number((heapAfter - heapBefore).toFixed(1)),
  };
}

const browser = await chromium.launch();
try {
  for (const sizeMb of SIZES_MB) {
    for (let run = 1; run <= RUNS; run += 1) {
      process.stdout.write(`Benchmarking ${sizeMb} MB (run ${run}/${RUNS})…\n`);
      const result = await runOnce(browser, sizeMb);
      results.push(result);
      console.log(`  ${result.elapsedMs} ms  ·  ${result.throughputMbps} Mbit/s  ·  heap +${result.heapGrowthMb} MB`);
    }
  }
} finally {
  await browser.close();
}

console.table(results.map((r) => ({ size: `${r.sizeMb} MB`, 'time (ms)': r.elapsedMs, 'Mbit/s': r.throughputMbps, 'heap growth (MB)': r.heapGrowthMb })));
mkdirSync('docs', { recursive: true });
