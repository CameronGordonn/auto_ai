// Turns a stored artifact into downloadable files for a store or repo.
import { Resvg } from '@resvg/resvg-js';
import type { Artifact, CodeFile } from './artifacts.js';
import { dropOffCanvasShapes } from './offcanvas.js';
import { coverPng } from './cover.js';
import { writingPdf } from './pdf.js';
import { scoreToWav } from './synth.js';

export interface ExportFile {
  name: string;
  data: Buffer;
  contentType: string;
}

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'untitled'
  );
}

/**
 * Print-quality PNG from the being's SVG (square canvas). Translucent shapes wholly off the canvas are dropped first,
 * since resvg panics on them and that aborts the process (#228).
 */
export function svgToPng(svg: string, width = 3000): Buffer {
  return Buffer.from(
    new Resvg(dropOffCanvasShapes(svg), { fitTo: { mode: 'width', value: width }, background: '#ffffff' }).render().asPng(),
  );
}

/** A link-preview card (1200x630, the large-summary ratio): the artwork fitted to the height on the site's night blue. */
export function cardPng(svg: string): Buffer {
  const art = svgToPng(svg, 630).toString('base64');
  const frame = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#0f1724"/><image x="0" y="0" width="1200" height="630" preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,${art}"/></svg>`;
  return Buffer.from(new Resvg(frame, { fitTo: { mode: 'width', value: 1200 } }).render().asPng());
}

export function writingMarkdown(a: Artifact, disclosure = ''): string {
  return `# ${a.title}\n\n${a.content}\n\n---\n\n${a.statement}${disclosure ? `\n\n${disclosure.trim()}` : ''}\n`;
}

/**
 * The files a buyer (or the public repo) gets:
 * art → PNG + SVG · writing → typeset PDF + plain text + cover · music → WAV + score + cover · code → its files.
 */
export async function exportFiles(a: Artifact, disclosure = '', beingName = 'the being'): Promise<ExportFile[]> {
  const base = slug(a.title);
  switch (a.kind) {
    case 'art':
      return [
        { name: `${base}.png`, data: svgToPng(a.content), contentType: 'image/png' },
        { name: `${base}.svg`, data: Buffer.from(a.content), contentType: 'image/svg+xml' },
      ];
    case 'writing':
      return [
        { name: `${base}.pdf`, data: await writingPdf(a, beingName, disclosure), contentType: 'application/pdf' },
        { name: `${base}.md`, data: Buffer.from(writingMarkdown(a, disclosure)), contentType: 'text/markdown' },
        { name: `${base}-cover.png`, data: coverPng(a, beingName), contentType: 'image/png' },
      ];
    case 'music': {
      const wav = scoreToWav(a.content);
      return [
        ...(wav ? [{ name: `${base}.wav`, data: wav, contentType: 'audio/wav' }] : []),
        { name: `${base}.score.json`, data: Buffer.from(a.content), contentType: 'application/json' },
        { name: `${base}-cover.png`, data: coverPng(a, beingName), contentType: 'image/png' },
      ];
    }
    case 'code':
      return (JSON.parse(a.content) as CodeFile[]).map((f) => ({ name: f.path, data: Buffer.from(f.content), contentType: 'text/plain' }));
  }
}
