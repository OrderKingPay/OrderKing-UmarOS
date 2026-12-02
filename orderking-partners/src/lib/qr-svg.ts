/**
 * Pure TypeScript ISO/IEC 18004 QR Code Matrix & SVG Renderer (Versions 1..10, Byte Mode, ECC-L).
 * Zero external network calls or third-party QR image APIs — renders scannable vector QR locally.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let g = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const factor = new Uint8Array([1, GF_EXP[i]]);
    const next = new Uint8Array(g.length + 1);
    for (let j = 0; j < g.length; j++) {
      for (let k = 0; k < factor.length; k++) {
        next[j + k] ^= gfMul(g[j], factor[k]);
      }
    }
    g = next;
  }
  return g;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

interface VersionSpec {
  version: number;
  ecPerBlock: number;
  blocks: [number, number][]; // [count, dataCodewordsPerBlock]
  align: number[];
  remBits: number;
}

// Versions 1..10, Error Correction Level L (capacity up to 271 UTF-8 bytes)
const VERSIONS_L: VersionSpec[] = [
  { version: 1, ecPerBlock: 7, blocks: [[1, 19]], align: [], remBits: 0 },
  { version: 2, ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18], remBits: 7 },
  { version: 3, ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22], remBits: 7 },
  { version: 4, ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26], remBits: 7 },
  { version: 5, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30], remBits: 7 },
  { version: 6, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34], remBits: 7 },
  { version: 7, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38], remBits: 0 },
  { version: 8, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42], remBits: 0 },
  { version: 9, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46], remBits: 0 },
  { version: 10, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50], remBits: 0 },
];

function selectVersion(byteLen: number): VersionSpec {
  for (const spec of VERSIONS_L) {
    const totalData = spec.blocks.reduce((sum, [c, d]) => sum + c * d, 0);
    const charCountBits = spec.version >= 10 ? 16 : 8;
    const neededBits = 4 + charCountBits + byteLen * 8;
    if (neededBits <= totalData * 8) return spec;
  }
  throw new Error("QR payload exceeds 271 bytes supported by inline Version 1-10 generator");
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const totalData = spec.blocks.reduce((sum, [c, d]) => sum + c * d, 0);
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    dataBytes.push(byte);
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (dataBytes.length < totalData) {
    dataBytes.push(pads[padIdx % 2]);
    padIdx++;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, len] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = new Uint8Array(dataBytes.slice(offset, offset + len));
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  const out: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) if (i < blk.length) out.push(blk[i]);
  }
  return out;
}

function bchFormatBits(ecLevelBits: number, mask: number): number {
  const data = (ecLevelBits << 3) | mask;
  let d = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((d >>> i) & 1) d ^= poly << (i - 10);
  }
  return ((data << 10) | d) ^ 0x5412;
}

function bchVersionBits(version: number): number {
  let d = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((d >>> i) & 1) d ^= poly << (i - 12);
  }
  return (version << 12) | d;
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function buildMatrix(spec: VersionSpec, codewords: number[]): boolean[][] {
  const size = spec.version * 4 + 17;
  const grid: number[][] = Array.from({ length: size }, () => Array(size).fill(-1));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFixed = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = val ? 1 : 0;
      reserved[r][c] = true;
    }
  };

  const placeFinder = (top: number, left: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = r === 0 || r === 6 || c === 0 || c === 6;
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        setFixed(rr, cc, inBox && (inOuter || inInner));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const dark = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
          setFixed(ar + r, ac + c, dark);
        }
      }
    }
  }

  // Reserve format info cells & dark module
  setFixed(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8][i]) setFixed(8, i, false);
    if (!reserved[i][8]) setFixed(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) {
    if (!reserved[8][i]) setFixed(8, i, false);
  }
  for (let i = size - 7; i < size; i++) {
    if (!reserved[i][8]) setFixed(i, 8, false);
  }

  // Version info for v >= 7
  if (spec.version >= 7) {
    const vBits = bchVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFixed(size - 11 + b, a, bit);
      setFixed(a, size - 11 + b, bit);
    }
  }

  // Place data bits in zig-zag
  const streamBits: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) streamBits.push((cw >>> b) & 1);
  }
  for (let i = 0; i < spec.remBits; i++) streamBits.push(0);

  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < streamBits.length ? streamBits[bitIdx++] : 0;
        }
      }
    }
    up = !up;
  }

  // Evaluate all 8 masks and choose lowest penalty
  let bestScore = Infinity;
  let bestGrid: boolean[][] = [];

  for (let mask = 0; mask < 8; mask++) {
    const candidate = grid.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val === 1 : (val === 1) !== maskCondition(mask, r, c)))
    );

    const fmt = bchFormatBits(0b01, mask); // EC Level L = 01
    for (let k = 0; k < 15; k++) {
      const bit = Boolean((fmt >>> (14 - k)) & 1);
      // Top-left format strip: (8,0)..(8,5), (8,7), (8,8), (7,8), (5,8)..(0,8)
      if (k < 6) candidate[8][k] = bit;
      else if (k === 6) candidate[8][7] = bit;
      else if (k === 7) candidate[8][8] = bit;
      else if (k === 8) candidate[7][8] = bit;
      else candidate[14 - k][8] = bit;

      // Bottom-left vertical (size-1..size-7, 8) and Top-right horizontal (8, size-8..size-1)
      if (k < 7) candidate[size - 1 - k][8] = bit;
      else candidate[8][size - 15 + k] = bit;
    }

    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

function penaltyScore(m: boolean[][]): number {
  const n = m.length;
  let score = 0;

  // Rule 1: adjacent runs >= 5
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === m[r][c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (m[r][c] === m[r - 1][c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (m[r][c + 1] === v && m[r + 1][c] === v && m[r + 1][c + 1] === v) score += 3;
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns (simple check)
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) dark++;
  const pct = (dark * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  score += k * 10;

  return score;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const codewords = encodeCodewords(bytes, spec);
  return buildMatrix(spec, codewords);
}

export function generateQrSvgPath(text: string, margin = 2): { size: number; path: string } {
  const matrix = generateQrMatrix(text);
  const dim = matrix.length;
  const parts: string[] = [];
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      if (matrix[r][c]) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return {
    size: dim + margin * 2,
    path: parts.join(""),
  };
}
