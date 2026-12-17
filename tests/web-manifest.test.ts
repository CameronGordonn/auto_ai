import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { staticFiles } from '../server/src/net/static';

const path = (p: string) => new URL(`../${p}`, import.meta.url);
const manifest = JSON.parse(readFileSync(path('client/public/manifest.webmanifest'), 'utf8'));

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { w: number; h: number } {
  const b = readFileSync(path(file));
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

describe('the island can be added to a home screen (#346)', () => {
  it('has a manifest with the fields installing needs', () => {
    expect(manifest).toMatchObject({ short_name: 'Murmel', start_url: '/', scope: '/', display: 'standalone' });
    expect(manifest.name).toBe("The Hamlet: Murmel's island");
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('lists icons that exist at the sizes it claims, including a maskable one', () => {
    expect(manifest.icons.map((i: { purpose: string }) => i.purpose)).toContain('maskable');
    for (const icon of manifest.icons as { src: string; sizes: string; type: string }[]) {
      expect(icon.type).toBe('image/png');
      const { w, h } = pngSize(`client/public${icon.src}`);
      expect(`${w}x${h}`).toBe(icon.sizes);
    }
    expect(pngSize('client/public/apple-touch-icon.png')).toEqual({ w: 180, h: 180 });
  });

  it('is linked from the page, with an apple-touch-icon and a theme colour', () => {
    const html = readFileSync(path('client/index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(html).toContain(`<meta name="theme-color" content="${manifest.theme_color}" />`);
  });

  it('is served as application/manifest+json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
    writeFileSync(join(dir, 'index.html'), '<html></html>');
    writeFileSync(join(dir, 'manifest.webmanifest'), '{}');
    const headers: Record<string, unknown> = {};
    const res = { writeHead: (_s: number, h: Record<string, unknown>) => Object.assign(headers, h), end: () => undefined };
    const handled = staticFiles(dir).handle({ method: 'HEAD' } as IncomingMessage, res as never, '/manifest.webmanifest');
    expect(handled).toBe(true);
    expect(headers['content-type']).toBe('application/manifest+json');
  });
});
