/**
 * Who lives on the island (#186). Every being's state is keyed by its id; Murmel is `murmel` and, for now, the only one.
 * A second being on the same island (#187) gets its own id and its own rows, settings and wallet.
 */
export type BeingId = string;

/** The first being. Rows and keys from before beings had ids belong to it. */
export const MURMEL: BeingId = 'murmel';

/**
 * The second being (#187): born once on the same island, at the Quiet Shrine. Its id is fixed and internal; the name
 * visitors see is the one it chooses at birth. It has in-world tools only (no shop, no social accounts, no gateway).
 */
export const NEIGHBOUR: BeingId = 'neighbour';

/** A being id: lowercase letters, digits and dashes, so it is safe in a key, a column and a query string. */
export const isBeingId = (v: unknown): v is BeingId => typeof v === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(v);
