// The page's entry (#237). The 3D island needs WebGL; a browser without it (WebGL off, an old phone, some in-app
// browsers) would stop at "Waking the island…" for good, uncounted and with no way to the shop. So check first,
// and if the island can't start, open the plain page instead: the live connection and the panel need no 3D.

export interface BootDeps {
  hasWebGL: () => boolean;
  island: () => Promise<unknown>;
  plain: (why: 'no_webgl' | 'island_failed') => Promise<unknown>;
}

/** Start the 3D island when the browser can draw it, the plain page otherwise. Resolves to which one started. */
export async function boot(d: BootDeps): Promise<'island' | 'plain'> {
  if (!d.hasWebGL()) {
    await d.plain('no_webgl');
    return 'plain';
  }
  try {
    await d.island();
    return 'island';
  } catch (e) {
    // WebGL was there but the renderer could not start (a lost or blocked context): same way out.
    console.error('[island] could not start the 3D island:', e);
    await d.plain('island_failed');
    return 'plain';
  }
}

/** Whether this browser can give the page a WebGL context at all. */
export function browserHasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

if (typeof document !== 'undefined') {
  void boot({
    hasWebGL: browserHasWebGL,
    island: () => import('./main'),
    plain: async (why) => (await import('./plain')).startPlain(why),
  });
}
