// Remakes the home-screen icons in client/public/: npx tsx scripts/make-icons.ts
// A soft glowing lantern on the night-blue of the island (--bg and --accent in client/src/style.css).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';

const BG = '#0f1724';
const GLOW = '#86c5d1';
const BODY = '#22687a';

/** The mark on a full-bleed square, scaled by `scale` about the centre. */
function svg(scale: number): string {
  const t = `translate(50 50) scale(${scale}) translate(-50 -50)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<defs>
<radialGradient id="halo"><stop offset="0" stop-color="${GLOW}" stop-opacity="0.55"/><stop offset="1" stop-color="${GLOW}" stop-opacity="0"/></radialGradient>
<radialGradient id="orb" cx="0.4" cy="0.35" r="0.75"><stop offset="0" stop-color="#f4fbfc"/><stop offset="0.45" stop-color="${GLOW}"/><stop offset="1" stop-color="${BODY}"/></radialGradient>
</defs>
<rect width="100" height="100" fill="${BG}"/>
<g transform="${t}">
<circle cx="50" cy="50" r="46" fill="url(#halo)"/>
<path d="M50 14v8" stroke="${GLOW}" stroke-width="3" stroke-linecap="round"/>
<circle cx="50" cy="50" r="24" fill="url(#orb)"/>
<circle cx="50" cy="50" r="24" fill="none" stroke="#f4fbfc" stroke-opacity="0.5" stroke-width="1.5"/>
<ellipse cx="42" cy="41" rx="6" ry="4" fill="#fff" fill-opacity="0.7" transform="rotate(-30 42 41)"/>
<path d="M44 76h12" stroke="${GLOW}" stroke-width="3" stroke-linecap="round"/>
</g></svg>`;
}

function png(source: string, size: number): Buffer {
  return Buffer.from(new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng());
}

const out = join(import.meta.dirname, '..', 'client', 'public');
const files: [string, string, number][] = [
  ['icon-192.png', svg(1), 192],
  ['icon-512.png', svg(1), 512],
  // Maskable: full-bleed background; the whole mark, halo included, stays inside the central 80%.
  ['icon-maskable-512.png', svg(0.8), 512],
  ['apple-touch-icon.png', svg(1), 180],
];
for (const [name, source, size] of files) writeFileSync(join(out, name), png(source, size));
console.log(`wrote ${files.length} icons to ${out}`);
