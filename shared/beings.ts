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

/** `BEING_<ID>_`: the prefix of a being's own settings (`BEING_WREN_DAILY_CAP_USD`, ...). */
export const beingPrefix = (id: BeingId): string => `BEING_${id.toUpperCase().replace(/-/g, '_')}_`;

/**
 * The beings after Murmel, as the keeper's settings list them (#266): `BEINGS=neighbour,wren`. Unset, the neighbour
 * alone, as the island has had since #187. Entries are trimmed and blanks dropped; checking them is the settings'
 * job (settingsProblems), so a bad list stops the server rather than quietly dropping a being.
 */
export function otherBeingIds(env: Record<string, string | undefined>): string[] {
  const raw = env.BEINGS?.trim();
  if (!raw) return [NEIGHBOUR];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * What a being may do beyond living in the world (#266), each a group of Murmel's tools: keeping projects, asking for
 * abilities, gifts to and memories of visitors, reshaping the island, hanging work in the gallery, a shop, and social
 * accounts. Murmel has them all.
 */
/**
 * The Gallery's walls (#266), each with three frames: Murmel's work hangs on the back wall, the next two public beings'
 * on the side walls, in the order the keeper lists them. A being without a wall has no gallery.
 */
export const GALLERY_WALLS = 3;

export const FEATURES = ['projects', 'abilities', 'visitors', 'reshape', 'gallery', 'shop', 'social'] as const;
export type Feature = (typeof FEATURES)[number];

/** `all` (the default), `none`, or a comma list of FEATURES. Throws on a name that isn't one, naming it. */
export function parseFeatures(raw: string | undefined): ReadonlySet<Feature> {
  const v = raw?.trim().toLowerCase();
  if (!v || v === 'all') return new Set(FEATURES);
  if (v === 'none') return new Set();
  const out = new Set<Feature>();
  for (const f of v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (!(FEATURES as readonly string[]).includes(f)) throw new Error(`"${f}" is not a feature (${FEATURES.join(', ')}, or all or none)`);
    out.add(f as Feature);
  }
  return out;
}
