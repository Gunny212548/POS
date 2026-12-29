// Minimal browser-safe QR Code generator (Byte mode, Error Correction Level M, Versions 1..8).
// Covers up to 152 UTF-8 bytes — plenty for PromptPay EMVCo payloads (~65 bytes) and table URLs.

interface VersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  align: number[];
}

// Level M parameters from ISO/IEC 18004 (Versions 1..8).
// Versions 1..4 & 6 have uniform block sizes; V5/V7/V8 have 2 blocks of identical size in Level M except V8 (2+2).
// To keep Reed-Solomon interleaving simple and exact, we record block group counts (g1Count, g1Data, g2Count, g2Data).
interface BlockSpec extends VersionSpec {
  g1Count: number;
  g1Data: number;
  g2Count: number;
  g2Data: number;
}

const VERSIONS: BlockSpec[] = [
  {
    version: 1,
    size: 21,
    dataCodewords: 16,
    ecPerBlock: 10,
    blocks: 1,
    g1Count: 1,
    g1Data: 16,
    g2Count: 0,
    g2Data: 0,
    align: [],
  },
  {
    version: 2,
    size: 25,
    dataCodewords: 28,
    ecPerBlock: 16,
    blocks: 1,
    g1Count: 1,
    g1Data: 28,
    g2Count: 0,
    g2Data: 0,
    align: [6, 18],
  },
  {
    version: 3,
    size: 29,
    dataCodewords: 44,
    ecPerBlock: 26,
    blocks: 1,
    g1Count: 1,
    g1Data: 44,
    g2Count: 0,
    g2Data: 0,
    align: [6, 22],
  },
  {
    version: 4,
    size: 33,
    dataCodewords: 64,
    ecPerBlock: 18,
    blocks: 2,
    g1Count: 2,
    g1Data: 32,
    g2Count: 0,
    g2Data: 0,
    align: [6, 26],
  },
  {
    version: 5,
    size: 37,
    dataCodewords: 86,
    ecPerBlock: 24,
    blocks: 2,
    g1Count: 2,
    g1Data: 43,
    g2Count: 0,
    g2Data: 0,
    align: [6, 30],
  },
  {
    version: 6,
    size: 41,
    dataCodewords: 108,
    ecPerBlock: 16,
    blocks: 4,
    g1Count: 4,
    g1Data: 27,
    g2Count: 0,
    g2Data: 0,
    align: [6, 34],
  },
  {
    version: 7,
    size: 45,
    dataCodewords: 124,
    ecPerBlock: 18,
    blocks: 4,
    g1Count: 4,
    g1Data: 31,
    g2Count: 0,
    g2Data: 0,
    align: [6, 22, 38],
  },
  {
    version: 8,
    size: 49,
    dataCodewords: 154,
    ecPerBlock: 22,
    blocks: 4,
    g1Count: 2,
    g1Data: 38,
    g2Count: 2,
    g2Data: 39,
    align: [6, 24, 42],
  },
];

// Version information bitstrings for versions 7 and 8 (18-bit BCH(18,6)).
const VERSION_INFO: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
};

// Format information bitstrings for EC Level M (00) and mask 0..7, pre-XORed with 0x5412.
const FORMAT_INFO_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];

// GF(256) with primitive polynomial 0x11d.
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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly: number[] = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(ecCount);
  for (const b of data) {
    const factor = b ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      res[j] = res[j]! ^ gfMul(gen[j + 1]!, factor);
    }
  }
  return res;
}

function encodeData(bytes: Uint8Array, spec: BlockSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100) + 8-bit char count (versions 1..9 use 8 bits).
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const capBits = spec.dataCodewords * 8;
  const term = Math.min(4, capBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!;
    out[i] = v;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p ^= 1) {
    out[i] = padBytes[p]!;
  }
  return out;
}

function interleave(data: Uint8Array, spec: BlockSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Count; i++) {
    const blk = data.subarray(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Count; i++) {
    const blk = data.subarray(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, spec.ecPerBlock));
  }

  const out: number[] = [];
  const maxData = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxData; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]!);
  }
  return Uint8Array.from(out);
}

function placeFunctionPatterns(size: number, spec: BlockSpec): { modules: boolean[][]; isFunction: boolean[][] } {
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = dark;
    isFunction[r]![c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFn(r, c, inside && (inBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (isFunction[r]![c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(r + dr, c + dc, dist !== 1);
        }
      }
    }
  }

  // Dark module + reserve format info areas
  setFn(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunction[8]![i] = true;
      isFunction[i]![8] = true;
    }
  }
  for (let i = size - 8; i < size; i++) {
    isFunction[8]![i] = true;
    isFunction[i]![8] = true;
  }

  // Version info for V7+
  const vInfo = VERSION_INFO[spec.version];
  if (vInfo !== undefined) {
    for (let i = 0; i < 18; i++) {
      const bit = ((vInfo >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { modules, isFunction };
}

function drawFormatInfo(modules: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = FORMAT_INFO_M[mask]!;
  // Around top-left finder
  for (let i = 0; i <= 5; i++) modules[8]![i] = ((bits >>> (14 - i)) & 1) === 1;
  modules[8]![7] = ((bits >>> 8) & 1) === 1;
  modules[8]![8] = ((bits >>> 7) & 1) === 1;
  modules[7]![8] = ((bits >>> 6) & 1) === 1;
  for (let i = 0; i <= 5; i++) modules[5 - i]![8] = ((bits >>> (5 - i)) & 1) === 1;
  // Top-right & bottom-left
  for (let i = 0; i <= 7; i++) modules[8]![size - 1 - i] = ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 6; i++) modules[size - 1 - i]![8] = ((bits >>> (14 - i)) & 1) === 1;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penalty(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;
  let dark = 0;
  for (let r = 0; r < n; r++) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 0; c < n; c++) {
      if (modules[r]![c]) dark++;
      if (c > 0) {
        if (modules[r]![c] === modules[r]![c - 1]) runRow++;
        else {
          if (runRow >= 5) score += runRow - 2;
          runRow = 1;
        }
        if (modules[c]![r] === modules[c - 1]![r]) runCol++;
        else {
          if (runCol >= 5) score += runCol - 2;
          runCol = 1;
        }
      }
      if (r < n - 1 && c < n - 1) {
        const v = modules[r]![c];
        if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) score += 3;
      }
    }
    if (runRow >= 5) score += runRow - 2;
    if (runCol >= 5) score += runCol - 2;
  }
  const ratio = Math.abs(Math.floor((dark * 100) / (n * n)) - 50);
  score += Math.floor(ratio / 5) * 10;
  return score;
}

export function encodeQrMatrix(text: string): boolean[][] {
  if (typeof text !== 'string' || text.length > 152) {
    throw new RangeError(`QR payload too long (${typeof text === 'string' ? text.length : 0} chars)`);
  }
  const bytes = new TextEncoder().encode(text);
  // Byte mode overhead: 4 bits mode + 8 bits length = 12 bits -> 2 bytes minimum overhead.
  const spec = VERSIONS.find((v) => bytes.length + 2 <= v.dataCodewords);
  if (!spec) throw new RangeError(`QR payload too long (${bytes.length} bytes)`);

  const codewords = interleave(encodeData(bytes, spec), spec);
  const { modules: base, isFunction } = placeFunctionPatterns(spec.size, spec);

  // Place data bits in zig-zag columns from right to left.
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = spec.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < spec.size; step++) {
      const r = upward ? spec.size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunction[r]![c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) === 1;
        }
        base[r]![c] = dark;
        bitIdx++;
      }
    }
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = base;
  for (let mask = 0; mask < 8; mask++) {
    const grid = base.map((row, r) => row.map((val, c) => (isFunction[r]![c] ? val : val !== maskBit(mask, r, c))));
    drawFormatInfo(grid, mask);
    const s = penalty(grid);
    if (s < bestScore) {
      bestScore = s;
      bestMask = mask;
      bestGrid = grid;
    }
  }
  void bestMask;
  return bestGrid;
}
