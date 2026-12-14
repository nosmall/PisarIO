/**
 * Bez-závislostní generátor PNG ikon pro rozšíření PísařIO (16x16, 48x48, 128x128).
 * Používá výhradně standardní moduly Node.js (node:fs, node:path, node:zlib).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const ICON_SIZES = [16, 48, 128];
const SUPERSAMPLE = 4;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "../pisario-extension/icons");

// Předpočítaná CRC32 tabulka pro PNG chunky
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lengthBuf, typeBytes, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // Filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0))
  ]);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function signedDistRoundedBox(px, py, halfW, halfH, radius) {
  const qx = Math.abs(px) - (halfW - radius);
  const qy = Math.abs(py) - (halfH - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - radius;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp((pax * bax + pay * bay) / denom, 0, 1) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/**
 * Vykreslí jeden vzorek v normalizovaných souřadnicích u, v in [0, 1].
 * Motiv: zaoblený modrý štít s čistým bílým monogramem "P" a akcentní tečkou/špičkou pera.
 */
function sampleIcon(u, v) {
  const cx = u - 0.5;
  const cy = v - 0.5;

  // Vnější zaoblený čtverec
  const boxDist = signedDistRoundedBox(cx, cy, 0.46, 0.46, 0.14);
  if (boxDist > 0) {
    return [0, 0, 0, 0];
  }

  // Diagonální tmavě modrý gradient (#2563EB -> #172554)
  const t = clamp(u * 0.45 + v * 0.55, 0, 1);
  let r = 37 + (23 - 37) * t;
  let g = 99 + (37 - 99) * t;
  let b = 235 + (84 - 235) * t;

  // Jemný světlý horní lem uvnitř ikony
  if (boxDist > -0.025 && v < 0.55) {
    r += 18;
    g += 24;
    b += 26;
  }

  // Geometrické písmeno "P" (čitelné od 16px do 128px)
  const stem = distToSegment(u, v, 0.34, 0.25, 0.34, 0.76);
  const topBar = distToSegment(u, v, 0.34, 0.25, 0.54, 0.25);
  const midBar = distToSegment(u, v, 0.34, 0.53, 0.54, 0.53);

  // Pravý půlkruh bříška písmene P
  const arcCenterX = 0.53;
  const arcCenterY = 0.39;
  const arcRadius = 0.14;
  let arcDist = 1;
  if (u >= arcCenterX) {
    arcDist = Math.abs(Math.hypot(u - arcCenterX, v - arcCenterY) - arcRadius);
  } else {
    const dTop = Math.hypot(u - arcCenterX, v - (arcCenterY - arcRadius));
    const dBot = Math.hypot(u - arcCenterX, v - (arcCenterY + arcRadius));
    arcDist = Math.min(dTop, dBot);
  }

  const strokeRadius = 0.056;
  const letterDist = Math.min(stem, topBar, midBar, arcDist) - strokeRadius;

  // Akcentní tečka / špička pera vpravo dole ("Písař.io")
  const nibDist = Math.hypot(u - 0.67, v - 0.71) - 0.062;

  if (letterDist <= 0) {
    return [255, 255, 255, 255];
  }
  if (nibDist <= 0) {
    return [96, 165, 250, 255]; // #60A5FA světle modrý akcent
  }

  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), 255];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = SUPERSAMPLE * SUPERSAMPLE;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const u = (x + (sx + 0.5) / SUPERSAMPLE) / size;
          const v = (y + (sy + 0.5) / SUPERSAMPLE) / size;
          const [sr, sg, sb, sa] = sampleIcon(u, v);
          rSum += sr * (sa / 255);
          gSum += sg * (sa / 255);
          bSum += sb * (sa / 255);
          aSum += sa;
        }
      }

      const avgAlpha = aSum / samples;
      const idx = (y * size + x) * 4;
      if (avgAlpha > 0.5) {
        const norm = avgAlpha / 255;
        rgba[idx] = Math.round(clamp((rSum / samples) / norm, 0, 255));
        rgba[idx + 1] = Math.round(clamp((gSum / samples) / norm, 0, 255));
        rgba[idx + 2] = Math.round(clamp((bSum / samples) / norm, 0, 255));
        rgba[idx + 3] = Math.round(clamp(avgAlpha, 0, 255));
      }
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of ICON_SIZES) {
  const png = renderIcon(size);
  const targetPath = path.join(ICONS_DIR, `icon${size}.png`);
  fs.writeFileSync(targetPath, png);
  console.log(`Vygenerováno: ${targetPath} (${png.length} B)`);
}
