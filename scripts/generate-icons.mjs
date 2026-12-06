/**
 * Renders the Droply mark to the PNG sizes the web app manifest and iOS
 * need, straight from the same geometry the SVG uses.
 *
 * Doing it here rather than committing a design tool's export keeps one
 * source of truth for the shape: change the path below and re-run
 * `npm run icons`, and the favicon, the install icons and the social card
 * all move together.
 *
 * Output: frontend/public/icon-192.png, icon-512.png, icon-maskable-512.png,
 * apple-touch-icon.png and favicon.ico.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(fileURLToPath(new URL('../frontend/public', import.meta.url)));

const LIGHT = [0x12, 0xa3, 0x87];
const DARK = [0x0b, 0x6b, 0x5b];
const WHITE = [0xff, 0xff, 0xff];
const BG = [0x0d, 0x15, 0x12];

/** Quadratic bezier, sampled into a polyline. */
function quad(p0, p1, p2, steps = 48) {
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

/** Even-odd test against a closed polyline. */
function inside(points, x, y) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function droplet() {
  const pts = [];
  // Right half, top tip down to the bottom centre, then mirrored back up.
  pts.push(...quad([24, 3], [9, 20.2], [9, 29.4]));
  pts.push(...quad([9, 29.4], [9, 38], [15.5, 45], 32));
  pts.push(...quad([15.5, 45], [24, 49], [32.5, 45], 32));
  pts.push(...quad([32.5, 45], [39, 38], [39, 29.4], 32));
  pts.push(...quad([39, 29.4], [39, 20.2], [24, 3], 48));
  return pts;
}

function highlight() {
  const pts = [];
  pts.push(...quad([24, 12.5], [31.6, 18.1], [31.6, 29.1], 40));
  pts.push(...quad([31.6, 29.1], [31.6, 34], [28.3, 37.5], 24));
  pts.push(...quad([28.3, 37.5], [24, 39.2], [19.7, 37.5], 24));
  pts.push(...quad([19.7, 37.5], [16.4, 34], [16.4, 29.1], 24));
  pts.push(...quad([16.4, 29.1], [16.4, 18.1], [24, 12.5], 40));
  return pts;
}

/** The two-way arrow, drawn as thick round-capped segments. */
const SEGMENTS = [
  { a: [17.5, 27.5], b: [24, 34] },
  { a: [24, 34], b: [30.5, 27.5] },
  { a: [24, 33], b: [24, 21] },
];
const ARROW_W = 3.2;

function onArrow(x, y) {
  for (const { a, b } of SEGMENTS) {
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const lenSq = vx * vx + vy * vy;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / lenSq));
    const dx = x - (a[0] + t * vx);
    const dy = y - (a[1] + t * vy);
    if (dx * dx + dy * dy <= (ARROW_W / 2) ** 2) return true;
  }
  return false;
}

const lerp = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

/**
 * @param size    output pixel size
 * @param inset   shrinks the artwork inside the canvas, as a fraction
 * @param bleed   fills the whole canvas with BG (maskable icons must be)
 * @param samples supersampling grid per axis
 */
function render(size, { inset = 0, bleed = false, samples = 4 } = {}) {
  const pixels = Buffer.alloc(size * size * 4);
  // Pixels per art unit, and where art-space origin 0 lands on the canvas.
  const scale = (size * (1 - 2 * inset)) / 48;
  const offset = size * inset;
  const shape = droplet();
  const gloss = highlight();

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let covered = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const ux = (px + (sx + 0.5) / samples - offset) / scale;
          const uy = (py + (sy + 0.5) / samples - offset) / scale;
          let colour = null;
          if (bleed) colour = BG; // full-bleed backing for maskable
          if (!bleed || inside(shape, ux, uy)) {
            // Diagonal gradient, matching the SVG's linearGradient.
            const t = Math.max(0, Math.min(1, (ux + uy) / 96));
            const drop = lerp(LIGHT, DARK, t);
            if (inside(gloss, ux, uy)) colour = drop.map((c) => Math.round(c + (255 - c) * 0.78));
            else if (onArrow(ux, uy)) colour = WHITE;
            else if (bleed) colour = BG;
            else colour = drop;
          }
          if (!colour) continue;
          sr += colour[0];
          sg += colour[1];
          sb += colour[2];
          covered += 1;
        }
      }
      const i = (py * size + px) * 4;
      const alpha = covered / (samples * samples);
      if (covered === 0) continue;
      // Average over the covered samples only: the antialiased edge keeps
      // the droplet's colour and carries the coverage in the alpha channel,
      // which is what the browser composites against the page background.
      pixels[i] = Math.round(sr / covered);
      pixels[i + 1] = Math.round(sg / covered);
      pixels[i + 2] = Math.round(sb / covered);
      pixels[i + 3] = Math.round(alpha * 255);
    }
  }
  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ICO container holding PNG-compressed images (supported since Vista). */
function ico(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  let offset = 6 + entries.length * 16;
  const dir = [];
  for (const { size, data } of entries) {
    const directoryEntry = Buffer.alloc(16);
    directoryEntry[0] = size >= 256 ? 0 : size;
    directoryEntry[1] = size >= 256 ? 0 : size;
    directoryEntry[2] = 0; // palette
    directoryEntry[3] = 0; // reserved
    directoryEntry.writeUInt16LE(1, 4); // colour planes
    directoryEntry.writeUInt16LE(32, 6); // bits per pixel
    directoryEntry.writeUInt32LE(data.length, 8);
    directoryEntry.writeUInt32LE(offset, 12);
    offset += data.length;
    dir.push(directoryEntry);
  }
  return Buffer.concat([header, ...dir, ...entries.map((entry) => entry.data)]);
}

const jobs = [
  { file: 'icon-192.png', size: 192, options: {} },
  { file: 'icon-512.png', size: 512, options: {} },
  // Maskable icons get cropped to a circle by the launcher, so the artwork is
  // pushed into the safe zone and the rest is filled with the brand dark.
  { file: 'icon-maskable-192.png', size: 192, options: { inset: 0.14, bleed: true } },
  { file: 'icon-maskable-512.png', size: 512, options: { inset: 0.14, bleed: true } },
  // iOS does not round or mask; it just wants an opaque square.
  { file: 'apple-touch-icon.png', size: 180, options: {} },
];

const written = [];
for (const job of jobs) {
  const data = png(job.size, render(job.size, job.options));
  writeFileSync(path.join(OUT, job.file), data);
  written.push([job.file, data.length]);
}

const icoSizes = [16, 32, 48];
const icoData = icoSizes.map((size) => ({ size, data: png(size, render(size)) }));
const faviconBytes = icoData.reduce((totalBytes, entry) => totalBytes + entry.data.length, 0);
writeFileSync(path.join(OUT, 'favicon.ico'), faviconBytes && ico(icoData));
written.push(['favicon.ico', faviconBytes]);

for (const [file, bytes] of written) console.log(`${file.padEnd(26)} ${(bytes / 1024).toFixed(1)} KiB`);
