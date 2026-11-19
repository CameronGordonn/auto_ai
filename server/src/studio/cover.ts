// A generated cover for writing and music (art is its own cover): a page of Murmel's notebook, its title
// set in the island's typeface on sea-mist paper, over a strip of the island's own sky and sea as they
// were at the hour the work was made. Music adds its notes as lights over the water.
import { Resvg } from '@resvg/resvg-js';
import type { Artifact } from './artifacts.js';
import { FONT_FAMILY, allFontPaths } from './fonts.js';
import { validateScore } from './music.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The island's sky and sea, from the scene (client/src/gfx/sky.ts and terrain.ts). */
const SKIES = {
  day: { top: '#3f7fc4', horizon: '#bcd6e8', light: '#fff2d0', seaTop: '#2f7f95', seaLow: '#2e5e66', glint: '#e8f3f6' },
  dusk: { top: '#33466f', horizon: '#f2a173', light: '#ffcf8a', seaTop: '#2e5e66', seaLow: '#1d3440', glint: '#ffd9a0' },
  night: { top: '#050913', horizon: '#152038', light: '#e2e8e5', seaTop: '#0c1424', seaLow: '#070b14', glint: '#b9c7d6' },
} as const;
export type CoverSky = keyof typeof SKIES;

/** The island's sky at the hour something was made (the island keeps the server's local time). */
export function coverSky(at: number): CoverSky {
  const h = new Date(at).getHours();
  if (h >= 8 && h < 17) return 'day';
  if ((h >= 17 && h < 20) || (h >= 5 && h < 8)) return 'dusk';
  return 'night';
}

/** The page and its ink, as on the journal. */
const PAPER = '#edf1ef';
const INK = '#17323a';
const STONE = '#56686b';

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
function scoreMotif(a: Artifact, x0: number, y0: number, w: number, h: number, colour: string): string {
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
      return `<rect x="${x.toFixed(1)}" y="${(y - 3).toFixed(1)}" width="${len.toFixed(1)}" height="6" rx="3" fill="${colour}" opacity="${(0.35 + (n.velocity ?? 0.7) * 0.6).toFixed(2)}"/>`;
    })
    .join('');
}

export function coverSvg(a: Artifact, beingName: string, square = false): string {
  const W = square ? 1000 : 1500;
  const H = 1000;
  const r = rng(a.id + 17);
  const when = coverSky(a.at);
  const sky = SKIES[when];
  const left = square ? 90 : 120;

  // The page: what it is, its title, who made it.
  const size = square ? 84 : 100;
  const lines = wrapWords(a.title, square ? 17 : 23, 3);
  const lineH = size * 1.08;
  const firstLine = 300;
  const title = lines.map((l, i) => `<text x="${left}" y="${(firstLine + i * lineH).toFixed(0)}" font-size="${size}" fill="${INK}">${esc(l)}</text>`).join('');
  const byY = firstLine + (lines.length - 1) * lineH + 86;
  const label = a.kind === 'music' ? 'A piece of music' : (KIND_LABEL[a.source] ?? 'a piece of writing').replace(/^./, (c) => c.toUpperCase());

  // The window: the island's sky and sea at the hour it was made.
  const bandTop = 650;
  const seaTop = 890;
  const lightX = W * 0.74;
  const lightY = when === 'day' ? bandTop + 70 : when === 'dusk' ? seaTop - 6 : bandTop + 80;
  const lightR = when === 'night' ? 26 : 46;
  const halo = when === 'night' ? 0.18 : 0.5;
  const stars =
    when === 'night'
      ? Array.from({ length: square ? 40 : 60 }, () => `<circle cx="${(r() * W).toFixed(0)}" cy="${(bandTop + 8 + r() * (seaTop - bandTop - 30)).toFixed(0)}" r="${(0.8 + r() * 1.5).toFixed(1)}" fill="#e2e8e5" opacity="${(0.25 + r() * 0.55).toFixed(2)}"/>`).join('')
      : '';
  const glints = Array.from({ length: square ? 18 : 26 }, () => `<rect x="${(r() * W).toFixed(0)}" y="${(seaTop + 12 + r() * (H - seaTop - 24)).toFixed(0)}" width="${(14 + r() * 50).toFixed(0)}" height="3" rx="1.5" fill="${sky.glint}" opacity="${(0.15 + r() * 0.4).toFixed(2)}"/>`).join('');
  const motif = a.kind === 'music' ? scoreMotif(a, W * 0.1, bandTop + 40, W * 0.56, seaTop - bandTop - 90, sky.light) : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT_FAMILY}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky.top}"/><stop offset="1" stop-color="${sky.horizon}"/></linearGradient>
    <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky.seaTop}"/><stop offset="1" stop-color="${sky.seaLow}"/></linearGradient>
    <radialGradient id="halo"><stop offset="0" stop-color="${sky.light}" stop-opacity="${halo}"/><stop offset="1" stop-color="${sky.light}" stop-opacity="0"/></radialGradient>
    <clipPath id="window"><rect y="${bandTop}" width="${W}" height="${H - bandTop}"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" fill="${PAPER}"/>
  <text x="${left}" y="160" font-size="40" font-style="italic" fill="${STONE}">${esc(label)}</text>
  <text x="${W - left}" y="160" font-size="28" font-style="italic" text-anchor="end" fill="${STONE}">made by an AI</text>
  ${title}
  <text x="${left}" y="${byY.toFixed(0)}" font-size="46" font-style="italic" fill="${INK}">by ${esc(beingName)}</text>
  <g clip-path="url(#window)">
    <rect y="${bandTop}" width="${W}" height="${seaTop - bandTop}" fill="url(#sky)"/>
    ${stars}
    <circle cx="${lightX.toFixed(0)}" cy="${lightY}" r="${lightR * 5}" fill="url(#halo)"/>
    <circle cx="${lightX.toFixed(0)}" cy="${lightY}" r="${lightR}" fill="${sky.light}"/>
    <rect y="${seaTop}" width="${W}" height="${H - seaTop}" fill="url(#sea)"/>
    ${glints}
    ${motif}
  </g>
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
