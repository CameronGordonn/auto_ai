// The bundled font (Crimson Text, SIL Open Font License; see server/assets/fonts/OFL.txt).
// The server container has no system fonts, so covers and PDFs use these files.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FONT_FAMILY = 'Crimson Text';
const FILES = { regular: 'CrimsonText-Regular.ttf', italic: 'CrimsonText-Italic.ttf', bold: 'CrimsonText-Bold.ttf' } as const;
export type FontStyle = keyof typeof FILES;

let dir: string | null = null;
function fontDir(): string {
  if (dir) return dir;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.FONT_DIR,
    resolve(here, '../../assets/fonts'),
    resolve(here, '../server/assets/fonts'),
    resolve(process.cwd(), 'server/assets/fonts'),
  ];
  for (const c of candidates) if (c && existsSync(join(c, FILES.regular))) return (dir = c);
  throw new Error('bundled fonts not found (server/assets/fonts)');
}

export const fontPath = (style: FontStyle = 'regular') => join(fontDir(), FILES[style]);

const cache = new Map<FontStyle, Buffer>();
export function fontBytes(style: FontStyle = 'regular'): Buffer {
  let b = cache.get(style);
  if (!b) cache.set(style, (b = readFileSync(fontPath(style))));
  return b;
}

export const allFontPaths = () => (Object.keys(FILES) as FontStyle[]).map(fontPath);
