// A QR code for a short text (Ava's address, opened on the phone during the setup). Written here rather than with a
// library: one mode (bytes), one correction level (M: up to 15 % of the drawing can be hidden) and versions 1 to 10,
// so 213 bytes at most. The steps are those of ISO/IEC 18004.

/** Per version: all the codewords, the correction codewords of each block, the number of blocks (level M). */
const VERSIONS = [
  [26, 10, 1], [44, 16, 1], [70, 26, 1], [100, 18, 2], [134, 24, 2], [172, 16, 4], [196, 18, 4], [242, 22, 4], [292, 22, 5], [346, 26, 5],
] as const;
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

/** Multiplication in GF(256), polynomial 0x11D. */
function multiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) z = (z << 1) ^ ((z >>> 7) * 0x11d) ^ (((y >>> i) & 1) * x);
  return z;
}

/** The Reed-Solomon correction codewords of a block. */
function correction(data: number[], degree: number): number[] {
  // The generator polynomial: the product of (x - 2^i), without its first coefficient, always 1.
  const generator = new Array<number>(degree).fill(0);
  generator[degree - 1] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2)) {
    for (let j = 0; j < degree; j++) generator[j] = multiply(generator[j]!, root) ^ (generator[j + 1] ?? 0);
  }
  const rest = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    generator.forEach((coefficient, i) => (rest[i]! ^= multiply(coefficient, factor)));
  }
  return rest;
}

/** The text in codewords: its mode, its length, its bytes, the padding, then the blocks interleaved. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const [total, perBlock, blocks] = VERSIONS[version - 1]!;
  const capacity = total - perBlock * blocks;
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(4, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((value, bit) => value * 2 + bit, 0));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // The last blocks have one more data codeword when the count is not even.
  const short = blocks - (capacity % blocks);
  const size = Math.floor(capacity / blocks);
  let start = 0;
  const parts = Array.from({ length: blocks }, (_, i) => {
    const part = data.slice(start, (start += size + (i < short ? 0 : 1)));
    return { part, check: correction(part, perBlock) };
  });
  const result: number[] = [];
  for (let i = 0; i <= size; i++) for (const { part } of parts) if (i < part.length) result.push(part[i]!);
  for (let i = 0; i < perBlock; i++) for (const { check } of parts) result.push(check[i]!);
  return result;
}

const MASKS: Array<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a drawing is to read (the four rules of the standard): the mask with the lowest score is kept. */
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;
  let dark = 0;
  const lines = [...grid, ...grid.map((_, x) => grid.map((row) => row[x]!))];
  for (const line of lines) {
    for (let i = 0, run = 1; i < size; i++, run++) {
      if (line[i] === line[i + 1]) continue;
      if (run >= 5) score += run - 2;
      run = 0;
    }
    const text = line.map((cell) => (cell ? '1' : '0')).join('');
    // Looks like a corner square, with a light margin on one side.
    for (const lure of ['10111010000', '00001011101']) for (let i = text.indexOf(lure); i >= 0; i = text.indexOf(lure, i + 1)) score += 40;
  }
  grid.forEach((row, y) =>
    row.forEach((cell, x) => {
      if (cell) dark++;
      if (x + 1 < size && y + 1 < size && cell === row[x + 1] && cell === grid[y + 1]![x] && cell === grid[y + 1]![x + 1]) score += 3;
    }),
  );
  return score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
}

/** The code, line by line: true for a dark cell. Without its light margin (4 cells), left to the caller. */
export function qrCode(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = VERSIONS.findIndex(([total, perBlock, blocks], i) => bytes.length + (i < 9 ? 2 : 3) <= total - perBlock * blocks) + 1;
  if (version === 0) throw new Error(`Too long for a QR code: ${bytes.length} bytes`);
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y]![x] = dark;
    fixed[y]![x] = true;
  };

  // The dotted lines, the three corner squares and their margins, then the small squares.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
    }
  }
  const centers = ALIGNMENT[version - 1]!;
  const last = centers.length - 1;
  centers.forEach((cy, i) =>
    centers.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }),
  );

  /** The level and the mask, written twice (level M is 0). */
  const format = (mask: number) => {
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // The codewords, two columns at a time, up then down, starting from the bottom right.
  const words = codewords(bytes, version);
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        if (fixed[y]![x] || i >= words.length * 8) continue;
        grid[y]![x] = ((words[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }

  const drawn = MASKS.map((mask, index) => {
    format(index);
    const cells = grid.map((row, y) => row.map((cell, x) => (fixed[y]![x] ? cell : cell !== mask(x, y))));
    return { cells, score: penalty(cells) };
  });
  return drawn.reduce((best, next) => (next.score < best.score ? next : best)).cells;
}
