/**
 * Renders the Open Graph card. Social platforms ignore SVG for og:image, so
 * the card has to exist as a real 1200x630 PNG.
 *
 * Kept next to the icon generator because both rasterize the same brand mark
 * from plain maths rather than depending on a headless browser or a binary
 * asset someone has to remember to re-export.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(fileURLToPath(new URL('../frontend/public', import.meta.url)));
const WIDTH = 1200;
const HEIGHT = 630;

/** 5x7 bitmap font, enough for the two lines of the card. */
const FONT = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '11110', '10001', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '11110', '10000', '10000', '10000', '11111'],
  F: ['11111', '10000', '11110', '10000', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '11111', '10001', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '01010', '00100', '00100', '00100', '01010', '10001'],
  Y: ['10001', '01010', '00100', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
};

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
  pts.push(...quad([24, 3], [9, 20.2], [9, 29.4]));
  pts.push(...quad([9, 29.4], [9, 38], [15.5, 45], 32));
  pts.push(...quad([15.5, 45], [24, 49], [32.5, 45], 32));
  pts.push(...quad([32.5, 45], [39, 38], [39, 29.4], 32));
  pts.push(...quad([39, 29.4], [39, 20.2], [24, 3], 48));
  return pts;
}

const BAND = (() => {
  // A diagonal wash behind the mark so the card is not a flat slab.
  const out = new Uint8Array(WIDTH * HEIGHT);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const t = (x / WIDTH) * 0.65 + (y / HEIGHT) * 0.35;
      out[y * WIDTH + x] = Math.max(0, Math.min(255, Math.round(t * 255)));
    }
  }
  return out;
})();

const pixels = Buffer.alloc(WIDTH * HEIGHT * 4);
const TOP = [0x14, 0xb2, 0x93];
const BOTTOM = [0x08, 0x46, 0x39];

const set = (x, y, rgb, alpha = 1) => {
  if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
  const i = (y * WIDTH + x) * 4;
  pixels[i] = Math.round(pixels[i] * (1 - alpha) + rgb[0] * alpha);
  pixels[i + 1] = Math.round(pixels[i + 1] * (1 - alpha) + rgb[1] * alpha);
  pixels[i + 2] = Math.round(pixels[i + 2] * (1 - alpha) + rgb[2] * alpha);
  pixels[i + 3] = 255;
};

for (let y = 0; y < HEIGHT; y += 1) {
  for (let x = 0; x < WIDTH; x += 1) {
    const t = BAND[y * WIDTH + x] / 255;
    const bg = [0, 1, 2].map((c) => Math.round(TOP[c] + (BOTTOM[c] - TOP[c]) * t));
    set(x, y, bg);
  }
}

// The mark, drawn large on the left.
const MARK_X = 190;
const MARK_Y = 150;
const MARK_SIZE = 330;
const shape = droplet();
for (let py = 0; py < MARK_SIZE; py += 1) {
  for (let px = 0; px < MARK_SIZE; px += 1) {
    const ux = (px / MARK_SIZE) * 48;
    const uy = (py / MARK_SIZE) * 48;
    if (!inside(shape, ux, uy)) continue;
    const t = Math.max(0, Math.min(1, (ux + uy) / 96));
    set(MARK_X + px, MARK_Y + py, [0xff, 0xff, 0xff], 0.94 - 0.35 * t);
  }
}

function drawText(text, x, y, scale, rgb) {
  let cursor = x;
  for (const char of text.toUpperCase()) {
    const glyph = FONT[char] ?? FONT[' '];
    for (const [row, bits] of glyph.entries()) {
      for (const [col, bit] of [...bits].entries()) {
        if (bit !== '1') continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            set(cursor + col * scale + dx, y + row * scale + dy, rgb, 0.96);
          }
        }
      }
    }
    cursor += 6 * scale;
  }
}

drawText('DROPLY', 620, 190, 16, [0xff, 0xff, 0xff]);
drawText('SEND FILES DIRECTLY', 620, 330, 6, [0xd8, 0xf0, 0xe9]);
drawText('BETWEEN YOUR DEVICES.', 620, 390, 6, [0xd8, 0xf0, 0xe9]);
drawText('NO UPLOADS. NO ACCOUNTS.', 620, 470, 5, [0x8f, 0xc4, 0xb6]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(WIDTH, 0);
ihdr.writeUInt32BE(HEIGHT, 4);
ihdr[8] = 8;
ihdr[9] = 2; // truecolour, no alpha channel
// The drawing buffer is RGBA; the PNG rows are RGB with a filter byte each.
const raw = Buffer.alloc(HEIGHT * (WIDTH * 3 + 1));
for (let y = 0; y < HEIGHT; y += 1) {
  const rowStart = y * (WIDTH * 3 + 1);
  raw[rowStart] = 0; // filter: none
  for (let x = 0; x < WIDTH; x += 1) {
    const src = (y * WIDTH + x) * 4;
    const dst = rowStart + 1 + x * 3;
    raw[dst] = pixels[src];
    raw[dst + 1] = pixels[src + 1];
    raw[dst + 2] = pixels[src + 2];
  }
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const file = path.join(OUT, 'og-image.png');
writeFileSync(file, png);
console.log(`og-image.png  ${WIDTH}x${HEIGHT}  ${(png.length / 1024).toFixed(1)} KiB`);