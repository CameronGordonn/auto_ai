// The most the server takes in one top-up (server/src/routes/admin.ts: `amount > 0 && amount <= 500`).
export const MAX_AMOUNT = 500;

/** The amount typed in a money box, or null when the server would refuse it (empty, 0, negative, too big, not a number). */
export function validAmount(text: string): number | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT ? n : null;
}

export const NEED_AMOUNT = `Type an amount first (up to $${MAX_AMOUNT}).`;
