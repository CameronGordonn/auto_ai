/**
 * A finishing mix for a 32-bit hash (MurmurHash3's): spreads its bits, so keys that differ only in their last
 * characters (consecutive slots, hours) land far apart. Unsigned 32-bit in and out.
 */
export function mix32(h: number): number {
  h = Math.imul((h >>> 0) ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
