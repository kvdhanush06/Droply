#!/usr/bin/env node
/**
 * Droply transfer benchmark.
 *
 * Drives two real Chromium pages through the production build over loopback
 * and measures end-to-end throughput, plus how much the receiver's JS heap
 * grew while the file arrived.
 *
 * Two honest caveats about the heap figure, both of which are why it is
 * reported next to the timing rather than instead of it. JSHeapUsedSize
 * counts JS objects and not ArrayBuffer backing stores, and the in-memory
 * receive path holds every chunk in an ArrayBuffer - so the number measures
 * the overhead of the transfer machinery, not the payload. And the receive
 * path buffers until the file is complete, which is exactly the constraint
 * the disk-streaming option exists to remove.
 *
 * Prerequisites:
 *   npm install && npm run build
 *   npx playwright install chromium        (first use)
 *
 * Usage:
 *   npm run benchmark -- --sizes 10,100,500 --runs 3
 *   npm run benchmark -- --keep-open       (leave the server up to poke at)
 *
 * Sizes are megabytes. Results print to standard output as a table and JSON.
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function arg(name, fallback) {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback;
}
const flag = (name) => argv.includes(name);

const PORT = Number.parseInt(arg('--port', '8091'), 10);
const BASE = `http://127.0.0.1:${PORT}`;
const SIZES_MB = (arg('--sizes', '10,100,500') ?? '10,100,500').split(',').map((n) => Number.parseInt(n, 10));
const RUNS = Number.parseInt(arg('--runs', '3'), 10);

if (!SIZES_MB.every((n) => Number.isFinite(n) && n > 0) || !Number.isFinite(RUNS) || RUNS < 1) {
  console.error('Usage: npm run benchmark -- [--sizes 10,100,500] [--runs 3] [--port 8091] [--keep-open]');
  exit(1);
}

if (!existsSync(path.join(ROOT, 'backend', 'dist', 'server.js'))) {
  console.error('backend/dist is missing. Run `npm run build` first.');
  exit(1);
}

/** A repeating pattern keeps the payload incompressible, so nothing is measured twice. */
function makePattern(sizeBytes) {
  const seed = Buffer.from(
    'Droply benchmark payload. Not compressed, so throughput measures the wire and not the codec. ',
    'utf8',
  );
  const block = Buffer.alloc(64 * 1024);
  for (let i = 0; i < block.length; i += 1) block[i] = seed[i % seed.length] ^ ((i * 31 + 7) & 0xff);
  const out = Buffer.alloc(sizeBytes);
  for (let offset = 0; offset < sizeBytes; offset += block.length) {
    block.copy(out, offset, 0, Math.min(block.length, sizeBytes - offset));
  }
  return out;
}

/**
 * Materializes the payload once per size and reuses it across runs, so the
 * benchmark is not mostly waiting on a 500 MB file write.
 */
const payloadFiles = new Map();

function payloadPath(sizeBytes) {
  const cached = payloadFiles.get(sizeBytes);
  if (cached) return cached;
  const dir = mkdtempSync(path.join(tmpdir(), 'droply-bench-'));
  const file = path.join(dir, `payload-${Math.round(sizeBytes / (1024 * 1024))}mb.bin`);
  writeFileSync(file, makePattern(sizeBytes));
  payloadFiles.set(sizeBytes, file);
  return file;
}

// NOTE: JSHeapUsedSize counts JS objects, not ArrayBuffer backing stores. The
// in-memory receive path holds every chunk in an ArrayBuffer, so this figure
// will read far lower than the real footprint - it measures the overhead of
// the transfer machinery, not the payload. That gap is the argument for the
// disk-streaming receive path, and it is why the two are reported separately.
async function jsHeapUsedMb(page) {
  const client = await page.context().newCDPSession(page);
  const metrics = await client.send('Performance.getMetrics');
  await client.detach();
  const used = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
  return used / (1024 * 1024);
}

/**
 * Starts the production server and waits for it to answer /health, so the
 * benchmark measures the real build rather than a dev server with HMR
 * overhead and unminified sources.
 */
async function startServer() {
  const child = spawn(process.execPath, ['backend/dist/server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return child;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  child.kill();
  throw new Error('the server did not come up; run `npm run build` first');
}

/** Reads the byte count the receiver actually holds, not what we offered. */
async function receivedBytes(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('.transfer-item[data-direction="incoming"]')];
    const row = rows[rows.length - 1];
    const text = row?.querySelector('.transfer-stats')?.textContent ?? '';
    const match = /([\d.,]+)\s*(B|KB|MB|GB)/i.exec(text);
    if (!match) return 0;
    const value = Number.parseFloat(match[1].replace(/,/g, ''));
    const unit = match[2].toLowerCase();
    const scale = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[unit] ?? 1;
    return value * scale;
  });
}

async function runOnce(browser, sizeMb) {
  const sizeBytes = sizeMb * 1024 * 1024;
  const pages = [];
  let elapsedMs = 0;

  try {
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    pages.push(pageA, pageB);

    await pageA.goto(BASE);
    await pageA.getByLabel(/this device.s name/i).first().fill('Bench A');
    await pageA.getByRole('button', { name: /create a room/i }).click();
    await pageA.locator('#room-heading').waitFor({ timeout: 20_000 });
    await pageA.waitForURL(/#invite=[A-Za-z0-9_-]{43}$/, { timeout: 20_000 });

    await pageB.goto(pageA.url());
    await pageB.getByLabel(/this device.s name/i).first().fill('Bench B');
    // Two-step join on some flows: the name gate saves the name, the
    // interstitial's "Join as <name>" then commits the join.
    const gate = pageB.getByRole('button', { name: /save.*join the room/i });
    if (await gate.count()) await gate.click();
    const joinAs = pageB.getByRole('button', { name: /join as /i });
    if (await joinAs.count()) await joinAs.click();
    await pageB.locator('#room-heading').waitFor({ timeout: 20_000 });

    // Ready on both sides, not just "a badge somewhere on the page".
    for (const page of [pageA, pageB]) {
      await page.locator('[role="status"][data-status="ready"]').waitFor({ timeout: 60_000 });
    }
    await pageA.locator('.peer-list').getByText('Bench B').waitFor({ timeout: 60_000 });

    const heapBefore = await jsHeapUsedMb(pageB);

    // Drive the hidden input directly. Clicking the drop zone would open
    // showOpenFilePicker on Chromium, which Playwright does not surface as a
    // filechooser event and which cannot be dismissed from a script.
    //
    // Anything over 50 MB has to go through a file on disk: Playwright refuses
    // to inject a larger buffer over the protocol, and passing the path is
    // also closer to what a real pick does.
    const payloadFile = payloadPath(sizeBytes);
    await pageA.locator('.dropzone input[type="file"][multiple]:not([webkitdirectory])').setInputFiles(payloadFile);

    await pageB.getByText(/wants to send you/i).waitFor({ timeout: 60_000 });

    const started = performance.now();
    await pageB.getByRole('button', { name: /accept all/i }).click();
    await pageB
      .locator('.transfer-item[data-direction="incoming"]')
      .last()
      .locator('.badge-success')
      .waitFor({ timeout: Math.max(180_000, (sizeMb / 2) * 60_000) });
    elapsedMs = performance.now() - started;

    const received = await receivedBytes(pageB);
    const heapAfter = await jsHeapUsedMb(pageB);

    return {
      sizeMb,
      elapsedMs: Math.round(elapsedMs),
      // Measured against what actually arrived, so a truncated transfer cannot
      // be reported as a fast one.
      throughputMbps: Number((((received * 8) / (elapsedMs / 1000) / 1e6)).toFixed(3)),
      receivedMb: Number((received / (1024 * 1024)).toFixed(1)),
      jsHeapGrowthMb: Number((heapAfter - heapBefore).toFixed(1)),
    };
  } finally {
    await Promise.all(pages.map((page) => page.close().catch(() => undefined)));
  }
}

function summarise(rows) {
  const bySize = new Map();
  for (const row of rows) {
    if (!bySize.has(row.sizeMb)) bySize.set(row.sizeMb, []);
    bySize.get(row.sizeMb).push(row);
  }
  return [...bySize.entries()].map(([sizeMb, runs]) => {
    const elapsedTimes = runs.map((run) => run.elapsedMs).sort((left, right) => left - right);
    const transferSpeeds = runs.map((run) => run.throughputMbps);
    const heapGrowthValues = runs.map((run) => run.jsHeapGrowthMb);
    const medianTime = elapsedTimes[Math.floor(elapsedTimes.length / 2)];
    return {
      sizeMb,
      runs: runs.length,
      medianMs: medianTime,
      minMbit: Math.min(...transferSpeeds),
      maxMbit: Math.max(...transferSpeeds),
      medianJsHeapMb: heapGrowthValues.sort((left, right) => left - right)[Math.floor(heapGrowthValues.length / 2)],
      receivedMb: runs[0].receivedMb,
    };
  });
}

const server = await startServer();
const browser = await chromium.launch();
const results = [];

try {
  for (const sizeMb of SIZES_MB) {
    for (let run = 1; run <= RUNS; run += 1) {
      process.stdout.write(`  ${sizeMb} MB, run ${run}/${RUNS} … `);
      const result = await runOnce(browser, sizeMb);
      results.push(result);
      console.log(
        `${result.elapsedMs} ms · ${result.throughputMbps} Mbit/s · JS heap +${result.jsHeapGrowthMb} MB`,
      );
    }
  }
} finally {
  await browser.close();
  if (!flag('--keep-open')) server.kill();
}

const summary = summarise(results);
console.log('\nMedian across runs:\n');
console.table(
  summary.map((s) => ({
    size: `${s.sizeMb} MB`,
    'median ms': s.medianMs,
    'Mbit/s (min)': s.minMbit,
    'Mbit/s (max)': s.maxMbit,
    'JS heap +MB': s.medianJsHeapMb,
  })),
);

console.log(JSON.stringify({ base: BASE, date: new Date().toISOString(), summary, results }, null, 2));
for (const dir of payloadFiles.values()) rmSync(path.dirname(dir), { recursive: true, force: true });
if (flag('--keep-open')) console.log(`Server still running at ${BASE} — stop it yourself.`);
