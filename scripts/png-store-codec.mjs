/**
 * Čistě Node.js PNG kodek a generátor Chrome Web Store ikony (128x128: 96x96 + 16px okraj).
 * Zero external dependencies (pouze node:zlib).
 * Převádí libovolné 8-bit RGB/RGBA PNG (včetně filtrů None/Sub/Up/Avg/Paeth)
 * na neprůhledné 24-bit RGB PNG (colorType = 2) požadované Chrome Web Store.
 */
import zlib from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ICON_CANVAS_SIZE = 128;
const ICON_PADDING_PX = 16;
const ICON_INNER_SIZE = ICON_CANVAS_SIZE - ICON_PADDING_PX * 2;
const ICON_SUPERSAMPLE = 4;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRaw(width, height, colorType, pixelBuf) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit channel depth
  ihdr[9] = colorType; // 2 = RGB (24-bit), 6 = RGBA (32-bit)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    scanlines[y * (stride + 1)] = 0; // Filter None
    pixelBuf.copy(scanlines, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(scanlines, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0))
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function readPngMetadata(pngBuffer) {
  if (!Buffer.isBuffer(pngBuffer) || pngBuffer.length < 33) {
    throw new Error("Neplatný PNG buffer (příliš krátký).");
  }
  if (!pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Soubor nemá platnou PNG signaturu.");
  }
  const ihdrType = pngBuffer.subarray(12, 16).toString("ascii");
  if (ihdrType !== "IHDR") {
    throw new Error(`Očekáván IHDR chunk, nalezen: ${ihdrType}`);
  }
  return {
    width: pngBuffer.readUInt32BE(16),
    height: pngBuffer.readUInt32BE(20),
    bitDepth: pngBuffer[24],
    colorType: pngBuffer[25],
    compression: pngBuffer[26],
    filterMethod: pngBuffer[27],
    interlace: pngBuffer[28]
  };
}

export function convertPngToRgb24(pngBuffer) {
  const meta = readPngMetadata(pngBuffer);
  if (meta.bitDepth !== 8 || meta.interlace !== 0 || (meta.colorType !== 6 && meta.colorType !== 2)) {
    throw new Error(
      `Nepodporovaný formát PNG pro převod na RGB24 (bitDepth=${meta.bitDepth}, colorType=${meta.colorType}, interlace=${meta.interlace}).`
    );
  }

  const idatParts = [];
  let pos = 8;
  while (pos + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(pos);
    const type = pngBuffer.subarray(pos + 4, pos + 8).toString("ascii");
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) {
      throw new Error(`Poškozený PNG chunk ${type}.`);
    }
    if (type === "IDAT") {
      idatParts.push(pngBuffer.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }

  const bpp = meta.colorType === 6 ? 4 : 3;
  const stride = meta.width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const expectedLen = meta.height * (stride + 1);
  if (raw.length !== expectedLen) {
    throw new Error(`Neočekávaná délka dekomprimovaných PNG dat (${raw.length} != ${expectedLen}).`);
  }

  const recon = Buffer.alloc(meta.height * stride);
  for (let y = 0; y < meta.height; y += 1) {
    const rowIn = y * (stride + 1);
    const rowOut = y * stride;
    const filterType = raw[rowIn];

    for (let x = 0; x < stride; x += 1) {
      const rawByte = raw[rowIn + 1 + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;

      let val;
      if (filterType === 0) val = rawByte;
      else if (filterType === 1) val = (rawByte + a) & 0xff;
      else if (filterType === 2) val = (rawByte + b) & 0xff;
      else if (filterType === 3) val = (rawByte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (rawByte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Neznámý PNG filtr na řádku ${y}: ${filterType}`);

      recon[rowOut + x] = val;
    }
  }

  const rgb = Buffer.alloc(meta.width * meta.height * 3);
  if (meta.colorType === 2) {
    recon.copy(rgb);
  } else {
    const pixelCount = meta.width * meta.height;
    for (let i = 0; i < pixelCount; i += 1) {
      const srcIdx = i * 4;
      const dstIdx = i * 3;
      const alpha = recon[srcIdx + 3];
      if (alpha === 255) {
        rgb[dstIdx] = recon[srcIdx];
        rgb[dstIdx + 1] = recon[srcIdx + 1];
        rgb[dstIdx + 2] = recon[srcIdx + 2];
      } else {
        const inv = 255 - alpha;
        rgb[dstIdx] = Math.round((recon[srcIdx] * alpha + 255 * inv) / 255);
        rgb[dstIdx + 1] = Math.round((recon[srcIdx + 1] * alpha + 255 * inv) / 255);
        rgb[dstIdx + 2] = Math.round((recon[srcIdx + 2] * alpha + 255 * inv) / 255);
      }
    }
  }

  return encodePngRaw(meta.width, meta.height, 2, rgb);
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

function sampleStoreIconInner(u, v) {
  if (u < 0 || u > 1 || v < 0 || v > 1) return [0, 0, 0, 0];
  const boxDist = signedDistRoundedBox(u - 0.5, v - 0.5, 0.5, 0.5, 0.16);
  if (boxDist > 0) return [0, 0, 0, 0];

  const t = clamp(u * 0.45 + v * 0.55, 0, 1);
  let r = 37 + (23 - 37) * t;
  let g = 99 + (37 - 99) * t;
  let b = 235 + (84 - 235) * t;

  if (boxDist > -0.028 && v < 0.55) {
    r += 18;
    g += 24;
    b += 26;
  }

  const stem = distToSegment(u, v, 0.33, 0.23, 0.33, 0.77);
  const topBar = distToSegment(u, v, 0.33, 0.23, 0.54, 0.23);
  const midBar = distToSegment(u, v, 0.33, 0.53, 0.54, 0.53);

  const arcCenterX = 0.53;
  const arcCenterY = 0.38;
  const arcRadius = 0.15;
  const arcDist =
    u >= arcCenterX
      ? Math.abs(Math.hypot(u - arcCenterX, v - arcCenterY) - arcRadius)
      : Math.min(
          Math.hypot(u - arcCenterX, v - (arcCenterY - arcRadius)),
          Math.hypot(u - arcCenterX, v - (arcCenterY + arcRadius))
        );

  const letterDist = Math.min(stem, topBar, midBar, arcDist) - 0.06;
  const nibDist = Math.hypot(u - 0.68, v - 0.72) - 0.066;

  if (letterDist <= 0) return [255, 255, 255, 255];
  if (nibDist <= 0) return [96, 165, 250, 255];
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), 255];
}

export function renderStoreIcon128() {
  const rgba = Buffer.alloc(ICON_CANVAS_SIZE * ICON_CANVAS_SIZE * 4);
  const samples = ICON_SUPERSAMPLE * ICON_SUPERSAMPLE;

  for (let y = 0; y < ICON_CANVAS_SIZE; y += 1) {
    for (let x = 0; x < ICON_CANVAS_SIZE; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < ICON_SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < ICON_SUPERSAMPLE; sx += 1) {
          const px = x + (sx + 0.5) / ICON_SUPERSAMPLE;
          const py = y + (sy + 0.5) / ICON_SUPERSAMPLE;
          const u = (px - ICON_PADDING_PX) / ICON_INNER_SIZE;
          const v = (py - ICON_PADDING_PX) / ICON_INNER_SIZE;
          const [sr, sg, sb, sa] = sampleStoreIconInner(u, v);
          rSum += sr * (sa / 255);
          gSum += sg * (sa / 255);
          bSum += sb * (sa / 255);
          aSum += sa;
        }
      }

      const avgAlpha = aSum / samples;
      const idx = (y * ICON_CANVAS_SIZE + x) * 4;
      if (avgAlpha > 0.5) {
        const norm = avgAlpha / 255;
        rgba[idx] = Math.round(clamp(rSum / samples / norm, 0, 255));
        rgba[idx + 1] = Math.round(clamp(gSum / samples / norm, 0, 255));
        rgba[idx + 2] = Math.round(clamp(bSum / samples / norm, 0, 255));
        rgba[idx + 3] = Math.round(clamp(avgAlpha, 0, 255));
      }
    }
  }

  return encodePngRaw(ICON_CANVAS_SIZE, ICON_CANVAS_SIZE, 6, rgba);
}
