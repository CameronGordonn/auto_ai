// The shape of an HTTP route, and the lookup that app.ts dispatches with.
// Public routes (public.ts) are read-only, apart from counting clicks. Keeper routes (admin.ts) run only after
// app.ts has checked ADMIN_TOKEN, so no route checks auth itself.
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface RouteRequest {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  /** The client's address (TRUST_PROXY decides whether X-Forwarded-For counts), for per-client limits. */
  ip: string;
  /** For a RegExp route, its match: m[1] is the first group. Empty for a fixed path. */
  m: RegExpMatchArray;
}

export interface Route {
  method: 'GET' | 'POST';
  /** A fixed path, or an anchored pattern such as /^\/api\/artifacts\/(\d+)\/files$/. */
  path: string | RegExp;
  handle(r: RouteRequest): unknown;
}

const NO_MATCH = [] as unknown as RegExpMatchArray;

/** The first route for this method and path, with its match. */
export function findRoute(
  routes: readonly Route[],
  method: string | undefined,
  path: string,
): { route: Route; m: RegExpMatchArray } | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    if (typeof route.path === 'string') {
      if (route.path === path) return { route, m: NO_MATCH };
    } else {
      const m = path.match(route.path);
      if (m) return { route, m };
    }
  }
  return null;
}
