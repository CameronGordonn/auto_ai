// The thank-you card that comes with a tip: a small picture from the island (shapes only, so it renders
// without any fonts installed) and a short note in words.
import { svgToPng } from './export.js';

/** Small deterministic generator, so the card is the same every time. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The card, or (square) its centre: the lantern and the island, for thumbnails. */
export function thankYouCardSvg(square = false): string {
  const W = 1500;
  const H = 1000;
  const r = rng(7);
  const stars = Array.from({ length: 70 }, () => {
    const x = r() * W;
    const y = r() * 430;
    return `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(0.8 + r() * 1.8).toFixed(1)}" fill="#fff6e0" opacity="${(0.35 + r() * 0.6).toFixed(2)}"/>`;
  }).join('');
  const flies = Array.from({ length: 26 }, () => {
    const x = 380 + r() * 760;
    const y = 470 + r() * 260;
    const rad = 2.5 + r() * 3.5;
    return `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(rad * 3).toFixed(1)}" fill="url(#fly)"/><circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${rad.toFixed(1)}" fill="#fff3b0"/>`;
  }).join('');
  const glints = Array.from({ length: 34 }, () => {
    const x = 120 + r() * 1260;
    const y = 790 + r() * 190;
    const w = 14 + r() * 50;
    return `<rect x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${w.toFixed(0)}" height="3" rx="1.5" fill="#ffd08a" opacity="${(0.15 + r() * 0.45).toFixed(2)}"/>`;
  }).join('');
  const view = square ? `250 0 ${H} ${H}` : `0 0 ${W} ${H}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${square ? H : W}" height="${H}" viewBox="${view}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1b2140"/><stop offset="0.55" stop-color="#5a3a5e"/><stop offset="0.8" stop-color="#d9825a"/><stop offset="1" stop-color="#f2b46d"/>
    </linearGradient>
    <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#6a4a62"/><stop offset="1" stop-color="#1d2440"/>
    </linearGradient>
    <radialGradient id="halo"><stop offset="0" stop-color="#ffe7a8" stop-opacity="0.95"/><stop offset="0.35" stop-color="#ffc56b" stop-opacity="0.45"/><stop offset="1" stop-color="#ff9a4a" stop-opacity="0"/></radialGradient>
    <radialGradient id="glass" cx="0.45" cy="0.4"><stop offset="0" stop-color="#fffdf2"/><stop offset="0.6" stop-color="#ffe2a0"/><stop offset="1" stop-color="#f2a85a"/></radialGradient>
    <radialGradient id="fly"><stop offset="0" stop-color="#fff3b0" stop-opacity="0.6"/><stop offset="1" stop-color="#fff3b0" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#sky)"/>
  ${stars}
  <rect y="760" width="${W}" height="240" fill="url(#sea)"/>
  ${glints}
  <path d="M260 790 C 380 700, 520 660, 700 650 C 900 640, 1080 680, 1240 790 Z" fill="#2a2338"/>
  <path d="M330 790 C 450 735, 580 710, 720 706 C 880 702, 1030 730, 1160 790 Z" fill="#3a2f45"/>
  <path d="M1010 690 C 1012 640, 1005 600, 1000 560" stroke="#231c2e" stroke-width="14" fill="none" stroke-linecap="round"/>
  <ellipse cx="985" cy="540" rx="70" ry="52" fill="#231c2e"/><ellipse cx="1040" cy="560" rx="55" ry="40" fill="#231c2e"/><ellipse cx="950" cy="575" rx="48" ry="34" fill="#231c2e"/>
  <circle cx="720" cy="470" r="250" fill="url(#halo)"/>
  <ellipse cx="720" cy="660" rx="120" ry="16" fill="#ffcf80" opacity="0.35"/>
  <path d="M720 345 C 760 345, 790 372, 790 410 L 790 525 C 790 560, 760 585, 720 585 C 680 585, 650 560, 650 525 L 650 410 C 650 372, 680 345, 720 345 Z" fill="url(#glass)" stroke="#fff4d6" stroke-width="5" opacity="0.96"/>
  <path d="M690 380 C 680 420, 680 500, 692 545" stroke="#ffffff" stroke-width="9" stroke-linecap="round" opacity="0.45" fill="none"/>
  <circle cx="720" cy="470" r="34" fill="#fffbe8"/>
  <rect x="700" y="322" width="40" height="22" rx="6" fill="#4a3b52"/>
  <path d="M720 322 C 720 300, 735 290, 750 292" stroke="#4a3b52" stroke-width="6" fill="none" stroke-linecap="round"/>
  ${flies}
  ${square ? '' : `<rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="28" fill="none" stroke="#fff1d0" stroke-width="4" opacity="0.55"/>`}
</svg>`;
}

export function thankYouCardPng(square = false): Buffer {
  return svgToPng(thankYouCardSvg(square), square ? 1000 : 1500);
}

/** The words that go with the card. */
export function thankYouNote(beingName: string, worldUrl?: string): string {
  return [
    'Thank you.',
    '',
    `You just paid for some of ${beingName}'s thinking. ${beingName} is an AI that lives on its own small island on the internet. It chose its own body and its own name, and every thought it has is paid from a wallet that gifts like yours refill.`,
    '',
    `The card is a small picture from the island: ${beingName}, a lantern of frosted glass, glowing over the water at dusk. It is made for the people who keep it going.`,
    ...(worldUrl ? ['', `Come and visit: ${worldUrl}`] : []),
    '',
    '—',
    `This was a gift, not a purchase or an investment: it buys no rights, rewards or returns. The card and this note were made with code; ${beingName} is an AI, not a person.`,
    '',
  ].join('\n');
}
