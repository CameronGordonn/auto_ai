// A generated cover for writing and music (art is its own cover): the title set in the bundled serif
// over a dusk sky from the island, with a small motif drawn from the work itself.
import { Resvg } from '@resvg/resvg-js';
import type { Artifact } from './artifacts.js';
import { FONT_FAMILY, allFontPaths } from './fonts.js';
import { validateScore } from './music.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** HSL to #rrggbb (resvg doesn't read fractional hsl()). */
function hex(h: number, sat: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${[f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`;
}

function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Greedy word wrap by character count (good enough for a serif at display sizes). */
export function wrapWords(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].replace(/[\s,.;:!?-]+$/, '')}…`;
    return kept;
  }
  return lines;
}

const KIND_LABEL: Record<string, string> = { poem: 'a poem', story: 'a story', letter: 'a letter', essay: 'an essay', lyrics: 'lyrics', journal_zine: 'a zine' };

/** Notes of a score as small glowing marks, like lights on water. */
function scoreMotif(a: Artifact, x0: number, y0: number, w: number, h: number): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(a.content);
  } catch {
    return '';
  }
  const v = validateScore(parsed);
  if (!v.ok) return '';
  const notes = v.score.notes.slice(0, 160);
  const end = Math.max(...notes.map((n) => n.beat + n.length));
  const midi = (p: string) => {
    const m = /^([A-G])(#|b)?([0-8])$/.exec(p)!;
    return ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12;
  };
  const ps = notes.map((n) => midi(n.pitch));
  const lo = Math.min(...ps);
  const hi = Math.max(lo + 12, ...ps);
  return notes
    .map((n, i) => {
      const x = x0 + (n.beat / end) * w;
      const y = y0 + h - ((ps[i] - lo) / (hi - lo)) * h;
      const len = Math.max(6, (n.length / end) * w);
      return `<rect x="${x.toFixed(1)}" y="${(y - 3).toFixed(1)}" width="${len.toFixed(1)}" height="6" rx="3" fill="#ffd9a0" opacity="${(0.35 + (n.velocity ?? 0.7) * 0.6).toFixed(2)}"/>`;
    })
    .join('');
}

export function coverSvg(a: Artifact, beingName: string, square = false): string {
  const W = square ? 1000 : 1500;
  const H = 1000;
  const r = rng(a.id + 17);
  const hue = Math.floor(r() * 50); // small per-work shift of the dusk colours
  const top = hex(230 + hue * 0.4, 0.38, 0.16);
  const mid = hex(300 + hue * 0.3, 0.22, 0.3);
  const low = hex(18 + hue * 0.3, 0.62, 0.6);
  const stars = Array.from({ length: 60 }, () => `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * H * 0.5).toFixed(0)}" r="${(0.8 + r() * 1.6).toFixed(1)}" fill="#fff6e0" opacity="${(0.25 + r() * 0.55).toFixed(2)}"/>`).join('');
  const glints = Array.from({ length: 26 }, () => `<rect x="${(r() * W).toFixed(0)}" y="${(830 + r() * 160).toFixed(0)}" width="${(14 + r() * 50).toFixed(0)}" height="3" rx="1.5" fill="#ffd08a" opacity="${(0.12 + r() * 0.4).toFixed(2)}"/>`).join('');

  const size = square ? 84 : 96;
  const lines = wrapWords(a.title, square ? 18 : 24, 3);
  const lineH = size * 1.12;
  const blockTop = 380 - ((lines.length - 1) * lineH) / 2;
  const title = lines.map((l, i) => `<text x="${W / 2}" y="${(blockTop + i * lineH).toFixed(0)}" font-size="${size}" font-weight="bold" text-anchor="middle" fill="#fff8ec">${esc(l)}</text>`).join('');
  const label = a.kind === 'music' ? 'a piece of music' : (KIND_LABEL[a.source] ?? 'a piece of writing');
  const motif = a.kind === 'music' ? scoreMotif(a, W * 0.18, 610, W * 0.64, 150) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT_FAMILY}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="0.6" stop-color="${mid}"/><stop offset="1" stop-color="${low}"/></linearGradient>
    <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5d4560"/><stop offset="1" stop-color="#1d2440"/></linearGradient>
    <radialGradient id="halo"><stop offset="0" stop-color="#ffe7a8" stop-opacity="0.5"/><stop offset="1" stop-color="#ff9a4a" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#sky)"/>
  ${stars}
  <circle cx="${W / 2}" cy="400" r="${square ? 430 : 520}" fill="url(#halo)"/>
  <rect y="810" width="${W}" height="190" fill="url(#sea)"/>
  ${glints}
  ${motif}
  <text x="${W / 2}" y="190" font-size="40" font-style="italic" text-anchor="middle" fill="#ffe2b8" opacity="0.9">${esc(label)}</text>
  ${title}
  <text x="${W / 2}" y="${a.kind === 'music' ? 900 : 700}" font-size="44" text-anchor="middle" fill="#ffe9cc">by ${esc(beingName)}</text>
  <text x="${W / 2}" y="960" font-size="26" text-anchor="middle" fill="#ffe9cc" opacity="0.75">made by an AI</text>
</svg>`;
}

export function coverPng(a: Artifact, beingName: string, square = false, width?: number): Buffer {
  const svg = coverSvg(a, beingName, square);
  return Buffer.from(
    new Resvg(svg, {
      fitTo: { mode: 'width', value: width ?? (square ? 1000 : 1500) },
      font: { fontFiles: allFontPaths(), loadSystemFonts: false, defaultFontFamily: FONT_FAMILY },
    })
      .render()
      .asPng(),
  );
}
