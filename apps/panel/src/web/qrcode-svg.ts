import { createElement } from "react";

interface VersionSpec {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignCenters: readonly number[];
}

// ISO/IEC 18004 Level L specifications (Versions 1-14, up to 458 UTF-8 bytes)
const VERSIONS_L: readonly VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0, alignCenters: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0, alignCenters: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0, alignCenters: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0, alignCenters: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0, alignCenters: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0, alignCenters: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0, alignCenters: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0, alignCenters: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0, alignCenters: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69, alignCenters: [6, 28, 50] },
  { version: 11, totalCodewords: 404, ecPerBlock: 20, g1Blocks: 4, g1Data: 81, g2Blocks: 0, g2Data: 0, alignCenters: [6, 30, 54] },
  { version: 12, totalCodewords: 466, ecPerBlock: 24, g1Blocks: 2, g1Data: 92, g2Blocks: 2, g2Data: 93, alignCenters: [6, 32, 58] },
  { version: 13, totalCodewords: 532, ecPerBlock: 26, g1Blocks: 4, g1Data: 107, g2Blocks: 0, g2Data: 0, alignCenters: [6, 34, 62] },
  { version: 14, totalCodewords: 581, ecPerBlock: 30, g1Blocks: 3, g1Data: 115, g2Blocks: 1, g2Data: 116, alignCenters: [6, 26, 46, 66] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly: Uint8Array<ArrayBuffer> = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i]!;
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      res[i + j] = (res[i + j] ?? 0) ^ gfMul(gen[j]!, coef);
    }
  }
  return res.slice(data.length);
}

function bchRemainder(value: number, poly: number, polyDegree: number): number {
  let shifted = value;
  const highBit = 1 << polyDegree;
  while (shifted >= highBit) {
    let shift = 0;
    while ((shifted >> (polyDegree + shift)) > 1) shift++;
    shifted ^= poly << shift;
  }
  return shifted;
}

function computeFormatBits(maskPattern: number): number {
  const data = (0b01 << 3) | (maskPattern & 0x7); // ECC L = 01
  const raw = (data << 10) | bchRemainder(data << 10, 0x537, 10);
  return raw ^ 0x5412;
}

function computeVersionBits(version: number): number {
  return (version << 12) | bchRemainder(version << 12, 0x1f25, 12);
}

function pushBits(bits: number[], value: number, width: number): void {
  for (let i = width - 1; i >= 0; i--) {
    bits.push((value >> i) & 1);
  }
}

function encodeByteCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const totalDataBits = totalData * 8;
  const countBits = spec.version <= 9 ? 8 : 16;
  const bits: number[] = [];

  pushBits(bits, 0b0100, 4); // Byte mode
  pushBits(bits, bytes.length, countBits);
  for (const byte of bytes) {
    pushBits(bits, byte, 8);
  }

  const terminator = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(totalData);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]!;
    dataBytes[i] = b;
  }

  let padToggle = 0;
  for (let i = bits.length / 8; i < totalData; i++) {
    dataBytes[i] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.g1Blocks; b++) {
    const slice = dataBytes.slice(offset, offset + spec.g1Data);
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEc(slice, spec.ecPerBlock));
    offset += spec.g1Data;
  }
  for (let b = 0; b < spec.g2Blocks; b++) {
    const slice = dataBytes.slice(offset, offset + spec.g2Data);
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEc(slice, spec.ecPerBlock));
    offset += spec.g2Data;
  }

  const out: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      out.push(block[i]!);
    }
  }
  return out;
}

function evaluatePenalty(modules: boolean[][]): number {
  const n = modules.length;
  let penalty = 0;

  // N1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < n; r++) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r]![c] === modules[r]![c - 1]) runRow++;
      else {
        if (runRow >= 5) penalty += 3 + (runRow - 5);
        runRow = 1;
      }
      if (modules[c]![r] === modules[c - 1]![r]) runCol++;
      else {
        if (runCol >= 5) penalty += 3 + (runCol - 5);
        runCol = 1;
      }
    }
    if (runRow >= 5) penalty += 3 + (runRow - 5);
    if (runCol >= 5) penalty += 3 + (runCol - 5);
  }

  // N2: 2x2 same-color blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const val = modules[r]![c];
      if (val === modules[r]![c + 1] && val === modules[r + 1]![c] && val === modules[r + 1]![c + 1]) {
        penalty += 3;
      }
    }
  }

  // N3: finder-like 1:1:3:1:1 patterns
  const matchPattern = (get: (i: number) => boolean) => {
    for (let i = 0; i <= n - 11; i++) {
      const m = (k: number) => get(i + k);
      const p1 = m(0) && !m(1) && m(2) && m(3) && m(4) && !m(5) && m(6) && !m(7) && !m(8) && !m(9) && !m(10);
      const p2 = !m(0) && !m(1) && !m(2) && !m(3) && m(4) && !m(5) && m(6) && m(7) && m(8) && !m(9) && m(10);
      if (p1 || p2) penalty += 40;
    }
  };
  for (let i = 0; i < n; i++) {
    matchPattern(c => modules[i]![c]!);
    matchPattern(r => modules[r]![i]!);
  }

  // N4: dark ratio deviation from 50%
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (modules[r]![c]) dark++;
  }
  const pct = (dark * 100) / (n * n);
  const k = Math.min(Math.abs(Math.floor(pct / 5) * 5 - 50), Math.abs(Math.ceil(pct / 5) * 5 - 50));
  penalty += (k / 5) * 10;
  return penalty;
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

export interface EncodedQrCode {
  size: number;
  version: number;
  modules: boolean[][];
  svgPath: string;
}

/** Encodes a short string (such as an otpauth:// URL) into an ISO/IEC 18004 QR Code (ECC Level L). */
export function encodeQrCode(text: string): EncodedQrCode {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSIONS_L.find(v => {
    const dataCap = v.g1Blocks * v.g1Data + v.g2Blocks * v.g2Data;
    const headerBytes = v.version <= 9 ? 2 : 3;
    return bytes.length + headerBytes <= dataCap;
  });
  if (!spec) {
    throw new Error(`Input exceeds supported QR payload capacity (${bytes.length} bytes).`);
  }

  const size = 17 + spec.version * 4;
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const base: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r]![c] = dark;
    reserved[r]![c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBorder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inBorder &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(r, c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  for (const ar of spec.alignCenters) {
    for (const ac of spec.alignCenters) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFixed(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFixed(4 * spec.version + 9, 8, true);

  // Reserve format info cells
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8]![i] = true;
      reserved[i]![8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![size - 1 - i] = true;
    if (i < 7) reserved[size - 1 - i]![8] = true;
  }

  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  const codewords = encodeByteCodewords(bytes, spec);
  const bitStream: boolean[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) bitStream.push(((cw >> b) & 1) === 1);
  }

  // Place data bits in upward/downward 2-column zig-zag
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = rightCol - dc;
        if (reserved[r]![c]) continue;
        base[r]![c] = bitIdx < bitStream.length ? bitStream[bitIdx++]! : false;
      }
    }
    upward = !upward;
  }

  let bestPenalty = Infinity;
  let bestModules = base;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (reserved[r]![c] ? val : val !== maskPredicate(mask, r, c))),
    );
    const fmt = computeFormatBits(mask);
    for (let i = 0; i < 15; i++) {
      const dark = ((fmt >> i) & 1) === 1;
      if (i < 6) candidate[8]![i] = dark;
      else if (i < 8) candidate[8]![i + 1] = dark;
      else candidate[8]![size - 15 + i] = dark;

      if (i < 8) candidate[size - 1 - i]![8] = dark;
      else if (i < 9) candidate[15 - i]![8] = dark;
      else candidate[14 - i]![8] = dark;
    }
    const score = evaluatePenalty(candidate);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestModules = candidate;
    }
  }

  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (bestModules[r]![c]) {
        parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
  }

  return {
    size,
    version: spec.version,
    modules: bestModules,
    svgPath: parts.join(""),
  };
}

export function QrCodeSvg({
  value,
  size = 176,
  label = "Authenticator QR code",
}: {
  value: string;
  size?: number;
  label?: string;
}) {
  const encoded = encodeQrCode(value);
  const quiet = 4;
  const viewBoxSize = encoded.size + quiet * 2;
  return createElement(
    "svg",
    {
      width: size,
      height: size,
      viewBox: `0 0 ${viewBoxSize} ${viewBoxSize}`,
      role: "img",
      "aria-label": label,
      shapeRendering: "crispEdges",
      style: {
        display: "block",
        background: "#ffffff",
        borderRadius: "10px",
        border: "1px solid var(--sv-border)",
      },
    },
    createElement("rect", { width: viewBoxSize, height: viewBoxSize, fill: "#ffffff" }),
    createElement(
      "g",
      { transform: `translate(${quiet}, ${quiet})` },
      createElement("path", { d: encoded.svgPath, fill: "#0f172a" }),
    ),
  );
}
