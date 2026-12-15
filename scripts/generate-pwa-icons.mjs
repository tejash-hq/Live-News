import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Precompute IEEE 802.3 CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgbaPixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth: 8-bit
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    rgbaPixels.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    PNG_SIGNATURE,
    createChunk('IHDR', ihdr),
    createChunk('IDAT', compressed),
    createChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed distance to axis-aligned rounded rectangle centered at (cx, cy)
function sdRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - radius;
}

function blendOver(bg, fg, alpha) {
  const inv = 1 - alpha;
  return [
    bg[0] * inv + fg[0] * alpha,
    bg[1] * inv + fg[1] * alpha,
    bg[2] * inv + fg[2] * alpha,
  ];
}

function smoothCoverage(dist, pixelWidth) {
  const t = Math.max(0, Math.min(1, 0.5 - dist / pixelWidth));
  return t * t * (3 - 2 * t);
}

/**
 * Renders the Live Channels pitch-black (#000000) + glowing #f91880 2x2 TV Wall
 * broadcast emblem centered cleanly within the 80% maskable safe zone.
 */
function sampleIconColor(u, v, pixelWidth) {
  // Base pitch-black canvas (#000000)
  let rgb = [0, 0, 0];

  // Subtle #f91880 radial live glow behind the top-left active broadcast tile
  const glowDist = Math.hypot(u - 0.365, v - 0.365);
  const glowIntensity = Math.max(0, 1 - glowDist / 0.44);
  if (glowIntensity > 0) {
    const softGlow = glowIntensity * glowIntensity * 0.28;
    rgb = blendOver(rgb, [249, 24, 128], softGlow);
  }

  // Outer subtle broadcast bezel inside safe zone (half-diagonal = 0.395 < 0.40)
  const bezelOuter = sdRoundedBox(u, v, 0.5, 0.5, 0.28, 0.28, 0.075);
  const bezelInner = sdRoundedBox(u, v, 0.5, 0.5, 0.268, 0.268, 0.066);
  const bezelFillCov = smoothCoverage(bezelOuter, pixelWidth);
  if (bezelFillCov > 0) {
    rgb = blendOver(rgb, [13, 14, 17], bezelFillCov);
  }
  const bezelStrokeCov = Math.max(0, bezelFillCov - smoothCoverage(bezelInner, pixelWidth));
  if (bezelStrokeCov > 0) {
    rgb = blendOver(rgb, [40, 45, 54], bezelStrokeCov);
  }

  // 2x2 TV Wall grid tiles centered cleanly inside the bezel
  const tiles = [
    { cx: 0.388, cy: 0.388, live: true },
    { cx: 0.612, cy: 0.388, live: false },
    { cx: 0.388, cy: 0.612, live: false },
    { cx: 0.612, cy: 0.612, live: false },
  ];

  const tileHalf = 0.092;
  const tileRadius = 0.032;

  for (const tile of tiles) {
    const dist = sdRoundedBox(u, v, tile.cx, tile.cy, tileHalf, tileHalf, tileRadius);
    const cov = smoothCoverage(dist, pixelWidth);
    if (cov > 0) {
      if (tile.live) {
        rgb = blendOver(rgb, [249, 24, 128], cov);
      } else {
        rgb = blendOver(rgb, [242, 244, 248], cov);
      }
    }
  }

  // Crisp white live indicator dot centered in the top-left #f91880 tile
  const dotDist = Math.hypot(u - 0.388, v - 0.388) - 0.031;
  const dotCov = smoothCoverage(dotDist, pixelWidth);
  if (dotCov > 0) {
    rgb = blendOver(rgb, [255, 255, 255], dotCov);
  }

  return rgb;
}

function renderIconBuffer(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const pixelWidth = 1.25 / size;
  const offsets = [0.25, 0.75];

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;

      // 2x2 supersampling for crisp anti-aliased edges
      for (const oy of offsets) {
        const v = (y + oy) / size;
        for (const ox of offsets) {
          const u = (x + ox) / size;
          const [sr, sg, sb] = sampleIconColor(u, v, pixelWidth);
          r += sr;
          g += sg;
          b += sb;
        }
      }

      const idx = (y * size + x) * 4;
      pixels[idx] = Math.max(0, Math.min(255, Math.round(r / 4)));
      pixels[idx + 1] = Math.max(0, Math.min(255, Math.round(g / 4)));
      pixels[idx + 2] = Math.max(0, Math.min(255, Math.round(b / 4)));
      pixels[idx + 3] = 255;
    }
  }

  return encodePngRgba(size, size, pixels);
}

fs.mkdirSync(PUBLIC_DIR, { recursive: true });

for (const size of [192, 512]) {
  const pngBuffer = renderIconBuffer(size);
  const outPath = path.join(PUBLIC_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, pngBuffer);
}

console.log('Generated PWA icons: public/icon-192.png, public/icon-512.png');
