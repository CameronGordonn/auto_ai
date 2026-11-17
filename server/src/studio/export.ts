// Turns a stored artifact into downloadable files for a store or repo.
import { Resvg } from '@resvg/resvg-js';
import type { Artifact, CodeFile } from './artifacts.js';

export interface ExportFile {
  name: string;
  data: Buffer;
  contentType: string;
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
}

/** Print-quality PNG from the being's SVG (square canvas). */
export function svgToPng(svg: string, width = 3000): Buffer {
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: '#ffffff' }).render().asPng());
}

export function writingMarkdown(a: Artifact, disclosure = ''): string {
  return `# ${a.title}\n\n${a.content}\n\n---\n\n${a.statement}${disclosure ? `\n\n${disclosure.trim()}` : ''}\n`;
}

export function exportFiles(a: Artifact, disclosure = ''): ExportFile[] {
  const base = slug(a.title);
  switch (a.kind) {
    case 'art':
      return [
        { name: `${base}.png`, data: svgToPng(a.content), contentType: 'image/png' },
        { name: `${base}.svg`, data: Buffer.from(a.content), contentType: 'image/svg+xml' },
      ];
    case 'writing':
      return [{ name: `${base}.md`, data: Buffer.from(writingMarkdown(a, disclosure)), contentType: 'text/markdown' }];
    case 'music':
      return [{ name: `${base}.score.json`, data: Buffer.from(a.content), contentType: 'application/json' }];
    case 'code':
      return (JSON.parse(a.content) as CodeFile[]).map((f) => ({ name: f.path, data: Buffer.from(f.content), contentType: 'text/plain' }));
  }
}
