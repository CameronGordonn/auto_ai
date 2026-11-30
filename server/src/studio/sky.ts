// The island's sky and sea at an hour, for things drawn off the island: covers and the journal page.

/** The island's sky and sea, from the scene (client/src/gfx/sky.ts and terrain.ts). */
export const SKIES = {
  day: { top: '#3f7fc4', horizon: '#bcd6e8', light: '#fff2d0', seaTop: '#2f7f95', seaLow: '#2e5e66', glint: '#e8f3f6', land: '#5d8a80' },
  dusk: { top: '#33466f', horizon: '#f2a173', light: '#ffcf8a', seaTop: '#2e5e66', seaLow: '#1d3440', glint: '#ffd9a0', land: '#3a3651' },
  night: { top: '#050913', horizon: '#152038', light: '#e2e8e5', seaTop: '#0c1424', seaLow: '#070b14', glint: '#b9c7d6', land: '#03060d' },
} as const;
export type Sky = keyof typeof SKIES;

/** Which sky an hour of the island's day has. */
export function skyAtHour(h: number): Sky {
  if (h >= 8 && h < 17) return 'day';
  if ((h >= 17 && h < 20) || (h >= 5 && h < 8)) return 'dusk';
  return 'night';
}

function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * The view out to sea from the island's shore: sky, the sun or moon, the island's own low silhouette on the
 * horizon (with a lantern lit after dark), and the water. Inline SVG, 1200×220, meant to be cropped from the
 * sides rather than squashed on narrow screens. Plain shapes only: no text, links or outside references.
 */
export function horizonSvg(sky: Sky, seed: number, label: string): string {
  const s = SKIES[sky];
  const r = rng(seed);
  const W = 1200;
  const H = 220;
  const sea = 160;
  const lx = 820;
  const ly = sky === 'dusk' ? sea - 4 : sky === 'night' ? 52 : 62;
  const lr = sky === 'night' ? 15 : 26;
  const stars =
    sky === 'night'
      ? Array.from(
          { length: 70 },
          () =>
            `<circle cx="${(r() * W).toFixed(0)}" cy="${(4 + r() * (sea - 30)).toFixed(0)}" r="${(0.6 + r() * 1.2).toFixed(1)}" fill="#e2e8e5" opacity="${(0.25 + r() * 0.6).toFixed(2)}"/>`,
        ).join('')
      : '';
  const glints = Array.from({ length: 34 }, () => {
    const y = sea + 6 + r() * (H - sea - 10);
    return `<rect x="${(r() * W).toFixed(0)}" y="${y.toFixed(0)}" width="${(10 + r() * 40).toFixed(0)}" height="2" rx="1" fill="${s.glint}" opacity="${(0.12 + r() * 0.35).toFixed(2)}"/>`;
  }).join('');
  // The light's path on the water, narrowing toward the viewer's horizon.
  const path = Array.from({ length: 9 }, (_, i) => {
    const y = sea + 5 + i * 6.5;
    const w = (sky === 'night' ? 30 : 60) + i * 9 + r() * 20;
    return `<rect x="${(lx - w / 2 + (r() - 0.5) * 16).toFixed(0)}" y="${y.toFixed(0)}" width="${w.toFixed(0)}" height="2.5" rx="1.2" fill="${s.light}" opacity="${(0.55 - i * 0.04).toFixed(2)}"/>`;
  }).join('');
  // The island, low on the horizon: a long hill, its trees, the signal tower. Lit by a lantern after dark.
  const land = s.land;
  const island =
    `<path d="M300 ${sea} C360 ${sea - 6} 400 ${sea - 24} 460 ${sea - 29} C500 ${sea - 32} 530 ${sea - 44} 570 ${sea - 42} C620 ${sea - 40} 650 ${sea - 22} 730 ${sea} Z" fill="${land}"/>` +
    [
      [466, sea - 34, 9],
      [482, sea - 38, 11],
      [548, sea - 48, 8],
      [564, sea - 51, 10],
      [580, sea - 47, 8],
    ]
      .map(([x, y, rr]) => `<circle cx="${x}" cy="${y}" r="${rr}" fill="${land}"/>`)
      .join('') +
    `<rect x="638" y="${sea - 52}" width="5" height="34" fill="${land}"/><rect x="635" y="${sea - 56}" width="11" height="6" fill="${land}"/>` +
    (sky === 'day'
      ? ''
      : `<circle cx="530" cy="${sea - 22}" r="7" fill="url(#lantern)"/><circle cx="530" cy="${sea - 22}" r="2" fill="#ffd9a0"/><circle cx="640.5" cy="${sea - 54}" r="1.8" fill="#ff8a6a"/>`);
  return `<svg class="horizon" role="img" aria-label="${label}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice" xmlns="http://www.w3.org/2000/svg">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.top}"/><stop offset="1" stop-color="${s.horizon}"/></linearGradient>
<linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.seaTop}"/><stop offset="1" stop-color="${s.seaLow}"/></linearGradient>
<radialGradient id="halo"><stop offset="0" stop-color="${s.light}" stop-opacity="${sky === 'night' ? 0.22 : 0.5}"/><stop offset="1" stop-color="${s.light}" stop-opacity="0"/></radialGradient>
<radialGradient id="lantern"><stop offset="0" stop-color="#ffcf8a" stop-opacity="0.9"/><stop offset="1" stop-color="#ffcf8a" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${W}" height="${sea}" fill="url(#sky)"/>${stars}
<circle cx="${lx}" cy="${ly}" r="${lr * 5}" fill="url(#halo)"/><circle cx="${lx}" cy="${ly}" r="${lr}" fill="${s.light}"/>
<rect y="${sea}" width="${W}" height="${H - sea}" fill="url(#sea)"/>${glints}${path}
${island}
</svg>`;
}
