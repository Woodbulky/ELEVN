import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PUBLIC_DIR = path.join(process.cwd(), 'public');
const ICONS_DIR = path.join(PUBLIC_DIR, 'icons');

fs.mkdirSync(ICONS_DIR, { recursive: true });

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function wrapPngAsIco(width, height, pngBuffer) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(1, 4); // count = 1

  const entry = Buffer.alloc(16);
  entry[0] = width >= 256 ? 0 : width;
  entry[1] = height >= 256 ? 0 : height;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(pngBuffer.length, 8);
  entry.writeUInt32LE(22, 12); // offset after 6 + 16 header bytes

  return Buffer.concat([header, entry, pngBuffer]);
}

function roundedRectContains(nx, ny, x0, y0, x1, y1, r) {
  if (nx < x0 || nx > x1 || ny < y0 || ny > y1) return false;
  const cx = Math.min(Math.max(nx, x0 + r), x1 - r);
  const cy = Math.min(Math.max(ny, y0 + r), y1 - r);
  const dx = nx - cx;
  const dy = ny - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * Renders the ELEVN monochrome geometric obsidian mark ("E" + subtle #FF5C67 telemetry bar)
 * using 4x4 supersampled anti-aliasing and pure ELEVN CSS palette colors.
 */
function renderElevnIcon(size, opts = { maskable: false, roundedTile: false }) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling
  const scale = opts.maskable ? 0.64 : 0.78;

  const samplePixel = (nx, ny) => {
    // Colors (R, G, B)
    let r = 7;
    let g = 7;
    let b = 9; // --surface-base #070709

    if (opts.roundedTile) {
      const inOuter = roundedRectContains(nx, ny, 0.04, 0.04, 0.96, 0.96, 0.18);
      const inInner = roundedRectContains(nx, ny, 0.052, 0.052, 0.948, 0.948, 0.168);
      if (inOuter && !inInner) {
        // subtle border #262933
        r = 38;
        g = 41;
        b = 51;
      } else if (inInner) {
        // card surface #111216
        r = 17;
        g = 18;
        b = 22;
      }
    }

    // Center normalized coordinate into mark space [-0.5, 0.5]
    const mx = (nx - 0.5) / scale + 0.5;
    const my = (ny - 0.5) / scale + 0.5;

    // Geometric uppercase "E" monogram centered horizontally with crisp #FF5C67 telemetry underline
    const inEStem = mx >= 0.27 && mx <= 0.4 && my >= 0.19 && my <= 0.72;
    const inETop = mx >= 0.27 && mx <= 0.73 && my >= 0.19 && my <= 0.305;
    const inEMid = mx >= 0.27 && mx <= 0.65 && my >= 0.405 && my <= 0.505;
    const inEBot = mx >= 0.27 && mx <= 0.73 && my >= 0.605 && my <= 0.72;

    // Subtle horizontal performance baseline bar (--brand-accent #FF5C67)
    const inAccent = mx >= 0.27 && mx <= 0.73 && my >= 0.785 && my <= 0.835;

    if (inEStem || inETop || inEMid || inEBot) {
      r = 255;
      g = 255;
      b = 255;
    } else if (inAccent) {
      r = 255;
      g = 92;
      b = 103;
    }

    return [r, g, b];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = (x + (sx + 0.5) / ss) / size;
          const ny = (y + (sy + 0.5) / ss) / size;
          const [r, g, b] = samplePixel(nx, ny);
          sr += r;
          sg += g;
          sb += b;
        }
      }
      const samples = ss * ss;
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(sr / samples);
      rgba[idx + 1] = Math.round(sg / samples);
      rgba[idx + 2] = Math.round(sb / samples);
      rgba[idx + 3] = 255;
    }
  }

  return encodePng(size, size, rgba);
}

const targets = [
  { file: path.join(ICONS_DIR, 'icon-192x192.png'), size: 192, maskable: false, roundedTile: true },
  { file: path.join(ICONS_DIR, 'icon-512x512.png'), size: 512, maskable: false, roundedTile: true },
  { file: path.join(ICONS_DIR, 'icon-maskable-512x512.png'), size: 512, maskable: true, roundedTile: false },
  { file: path.join(PUBLIC_DIR, 'apple-touch-icon.png'), size: 180, maskable: false, roundedTile: false },
];

for (const t of targets) {
  const png = renderElevnIcon(t.size, { maskable: t.maskable, roundedTile: t.roundedTile });
  fs.writeFileSync(t.file, png);
  console.log(`Generated ${path.relative(process.cwd(), t.file)} (${png.length} bytes)`);
}

const faviconPng = renderElevnIcon(32, { maskable: false, roundedTile: true });
const faviconIco = wrapPngAsIco(32, 32, faviconPng);
fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), faviconIco);
console.log(`Generated public/favicon.ico (${faviconIco.length} bytes)`);
