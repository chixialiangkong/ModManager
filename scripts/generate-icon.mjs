import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed distance to rounded box centered at (0.5, 0.5)
function sdRoundedBox(x, y, halfW, halfH, r) {
  const px = Math.abs(x - 0.5) - halfW + r;
  const py = Math.abs(y - 0.5) - halfH + r;
  const outside = Math.hypot(Math.max(px, 0), Math.max(py, 0));
  const inside = Math.min(Math.max(px, py), 0);
  return outside + inside - r;
}

// Point-in-polygon for exact StarEmblem 4-pointed star (normalized to 0..24)
const STAR_POLY = [
  [12, 3.0],
  [14.35, 9.65],
  [21.0, 12],
  [14.35, 14.35],
  [12, 21.0],
  [9.65, 14.35],
  [3.0, 12],
  [9.65, 9.65],
];

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = size <= 64 ? 4 : 2;
  const invTotal = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;

          // Sleek dark obsidian squircle tile
          const sd = sdRoundedBox(u, v, 0.46, 0.46, 0.13);
          if (sd > 0) continue;

          // Subtle top-left sheen gradient on #0D0D0D -> #1F1F24
          const grad = Math.max(0, Math.min(1, (u * 0.45 + v * 0.55)));
          let cr = 26 - grad * 13;
          let cg = 26 - grad * 13;
          let cb = 31 - grad * 18;
          let ca = 255;

          // Subtle crisp inner highlight hairline ring
          if (sd > -0.014) {
            cr += 28;
            cg += 28;
            cb += 34;
          }

          // Star emblem mapped into tile interior (padding 16%)
          const gx = ((u - 0.16) / 0.68) * 24;
          const gy = ((v - 0.16) / 0.68) * 24;

          if (pointInPoly(gx, gy, STAR_POLY)) {
            cr = 255;
            cg = 255;
            cb = 255;
          } else {
            // Companion mini star dot at top-right (18.4, 5.6)
            const distDot = Math.hypot(gx - 18.4, gy - 5.6);
            if (distDot <= 1.55) {
              // Crisp luminous silver-white companion dot
              cr = 212;
              cg = 216;
              cb = 228;
            }
          }

          rAcc += cr;
          gAcc += cg;
          bAcc += cb;
          aAcc += ca;
        }
      }

      const idx = (y * size + x) * 4;
      if (aAcc > 0) {
        buf[idx] = Math.min(255, Math.round(rAcc / (aAcc / 255)));
        buf[idx + 1] = Math.min(255, Math.round(gAcc / (aAcc / 255)));
        buf[idx + 2] = Math.min(255, Math.round(bAcc / (aAcc / 255)));
        buf[idx + 3] = Math.min(255, Math.round(aAcc * invTotal));
      }
    }
  }
  return buf;
}

function buildIco(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

const outDir = path.resolve('build');
fs.mkdirSync(outDir, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256];
const entries = sizes.map((size) => ({
  size,
  png: encodePng(size, size, renderIconRgba(size)),
}));

const png256 = entries[entries.length - 1].png;
fs.writeFileSync(path.join(outDir, 'icon.png'), png256);
fs.writeFileSync(path.join(outDir, 'icon.ico'), buildIco(entries));

console.log(
  `[Star_Modmanager] Generated build/icon.png (${png256.length} B) and build/icon.ico (${sizes.join('/')}px)`
);
