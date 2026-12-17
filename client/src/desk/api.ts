// How the desk talks to the server: the keeper's token and the one fetch helper every action uses.

let token = '';
try {
  token = sessionStorage.getItem('adminToken') ?? '';
} catch {
  /* storage blocked */
}

export const hasToken = () => !!token;

/** Remember the token the keeper typed, for this tab only. */
export function setToken(t: string) {
  token = t;
  try {
    sessionStorage.setItem('adminToken', token);
  } catch {
    /* storage blocked */
  }
}

/** Signed in: from now on the island doesn't count this browser's visits or clicks (see client/src/main.ts). */
export function markKeeperDevice() {
  try {
    localStorage.setItem('keeper', '1');
  } catch {
    /* storage blocked */
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data as T;
}

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
