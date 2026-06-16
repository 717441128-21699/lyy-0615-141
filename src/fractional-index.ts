/**
 * Fractional Indexing
 *
 * This is the key to conflict-free ordering in collaborative environments.
 *
 * Problem: Two users both insert a card between positions 2 and 3.
 * With integer positions, both would pick position 3, causing a conflict.
 *
 * Solution: Use string-based fractional positions. Between "a" and "b",
 * we can insert "aV". Between "a" and "aV", we can insert "aG", etc.
 *
 * This approach is inspired by Figma's fractional indexing. Each card gets
 * a string position key. To insert between two cards, we generate a position
 * string that sorts lexicographically between the two neighbors. Since the
 * position space is infinite, two users inserting at the "same" spot will
 * generate different position strings, and both can coexist without conflict.
 *
 * We use Base62 characters for the position strings, giving us 62 possible
 * values per character position, which means we can always find a midpoint.
 */

const BASE62_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = 62;
const MIN_CHAR = BASE62_CHARS[0];
const MAX_CHAR = BASE62_CHARS[BASE - 1];

function charToValue(c: string): number {
  const idx = BASE62_CHARS.indexOf(c);
  if (idx === -1) throw new Error(`Invalid character in position string: ${c}`);
  return idx;
}

function valueToChar(v: number): string {
  if (v < 0 || v >= BASE) throw new Error(`Value out of range: ${v}`);
  return BASE62_CHARS[v];
}

function midpoint(a: number, b: number): [number, boolean] {
  const mid = Math.floor((a + b) / 2);
  const carry = (a + b) % 2 === 1;
  return [mid, carry];
}

export function generatePositionBetween(
  before: string | null,
  after: string | null,
  userId?: string
): string {
  if (before !== null && after !== null) {
    if (before >= after) {
      throw new Error(`Invalid order: before="${before}" must be < after="${after}"`);
    }
  }

  if (before === null && after === null) {
    return 'U';
  }

  if (before === null && after !== null) {
    const prefix = findPrefixForBefore(after);
    return prefix;
  }

  if (after === null && before !== null) {
    return before + 'U';
  }

  return generatePositionBetweenInternal(before!, after!);
}

function findPrefixForBefore(after: string): string {
  for (let i = 0; i < after.length; i++) {
    const c = charToValue(after[i]);
    if (c > 0) {
      const newChar = valueToChar(c - 1);
      return after.substring(0, i) + newChar;
    }
  }
  return after + MIN_CHAR;
}

function generatePositionBetweenInternal(before: string, after: string): string {
  let result = '';
  let carry = false;

  const maxLen = Math.max(before.length, after.length);

  for (let i = 0; i < maxLen; i++) {
    const aVal = i < before.length ? charToValue(before[i]) : 0;
    const bVal = i < after.length ? charToValue(after[i]) : BASE;

    if (carry) {
      if (aVal + 1 < bVal) {
        result += valueToChar(aVal + 1);
        return result;
      }
      result += valueToChar(aVal);
      carry = aVal + 1 >= BASE;
      continue;
    }

    if (aVal === bVal) {
      result += valueToChar(aVal);
      continue;
    }

    if (bVal - aVal > 1) {
      result += valueToChar(aVal + 1);
      return result;
    }

    result += valueToChar(aVal);
    carry = true;
  }

  if (carry) {
    result += 'U';
  }

  return result;
}

export function getInitialPositions(count: number): string[] {
  if (count <= 0) return [];

  const positions: string[] = [];
  for (let i = 0; i < count; i++) {
    const before = i > 0 ? positions[i - 1] : null;
    const after = null;
    positions.push(generatePositionBetween(before, after));
  }
  return positions;
}

export function comparePositions(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function generatePositionAfter(position: string): string {
  return generatePositionBetween(position, null);
}

export function generatePositionBefore(position: string): string {
  return generatePositionBetween(null, position);
}
