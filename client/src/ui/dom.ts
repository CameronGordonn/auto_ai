// Small DOM helpers shared by the island page and its panel.

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// One formatter for every time shown: toLocaleTimeString builds a new one per call, which on a slow phone made filling
// the stream with its backlog take a good part of a second.
const timeFormat = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
export const fmtTime = (at: number) => timeFormat.format(at);
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Only https links are ever written into the page. */
export const safeUrl = (u: string | null) => (u && /^https:\/\//.test(u) ? u : null);

export function toast(text: string) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}
