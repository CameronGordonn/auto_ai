// Typeset PDFs for buyers: a piece of writing as a small book (6×9 in), and a collection as one zine.
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, type PDFPage, rgb } from 'pdf-lib';
import type { Artifact } from './artifacts.js';
import { coverPng } from './cover.js';
import { svgToPng } from './export.js';
import { type FontStyle, fontBytes } from './fonts.js';

const PAGE_W = 432; // 6 in
const PAGE_H = 648; // 9 in
const MARGIN = 54;
const BODY = 12;
const LEADING = 17;
const INK = rgb(0.13, 0.11, 0.1);
const SOFT = rgb(0.42, 0.38, 0.34);
const NIGHT = rgb(0.11, 0.13, 0.25);

interface Fonts {
  regular: PDFFont;
  italic: PDFFont;
  bold: PDFFont;
  /** Removes characters the font can't draw (they would print as boxes or fail). */
  clean: (s: string) => string;
}

async function embedFonts(doc: PDFDocument): Promise<Fonts> {
  doc.registerFontkit(fontkit);
  const embed = (s: FontStyle) => doc.embedFont(fontBytes(s), { subset: true });
  const probe = fontkit.create(fontBytes('regular'));
  const cache = new Map<number, boolean>();
  const ok = (cp: number) => {
    let v = cache.get(cp);
    if (v === undefined) cache.set(cp, (v = probe.hasGlyphForCodePoint(cp)));
    return v;
  };
  const clean = (s: string) =>
    // eslint-disable-next-line no-control-regex -- control characters are what it removes
    [...s.replace(/\t/g, '    ').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')]
      .map((ch) => (ch === '\n' || ok(ch.codePointAt(0)!) ? ch : ch === '—' || ch === '–' ? '-' : ''))
      .join('');
  return { regular: await embed('regular'), italic: await embed('italic'), bold: await embed('bold'), clean };
}

/** Split one paragraph into lines that fit the width; long words are broken. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = text.split(/ +/).filter((w) => w.length);
  const lines: string[] = [];
  let cur = '';
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
  for (let w of words) {
    while (!fits(w)) {
      let k = w.length - 1;
      while (k > 1 && !fits(w.slice(0, k))) k--;
      if (cur) lines.push(cur);
      lines.push(w.slice(0, k));
      cur = '';
      w = w.slice(k);
    }
    const next = cur ? `${cur} ${w}` : w;
    if (fits(next)) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur || !lines.length) lines.push(cur);
  return lines;
}

class Flow {
  page!: PDFPage;
  y = 0;
  constructor(
    private doc: PDFDocument,
    private f: Fonts,
    private footer: string,
  ) {}
  newPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - MARGIN;
    const n = String(this.doc.getPageCount());
    const label = this.f.clean(`${this.footer}  ·  ${n}`);
    const w = this.f.italic.widthOfTextAtSize(label, 9);
    this.page.drawText(label, { x: (PAGE_W - w) / 2, y: MARGIN / 2, size: 9, font: this.f.italic, color: SOFT });
  }
  /** Text lines; a blank line leaves a gap. */
  lines(text: string, font: PDFFont, size: number, leading: number, color = INK, center = false) {
    for (const para of this.f.clean(text).split('\n')) {
      if (!para.trim()) {
        this.y -= leading * 0.7;
        continue;
      }
      for (const line of wrap(para, font, size, PAGE_W - 2 * MARGIN)) {
        if (this.y - leading < MARGIN) this.newPage();
        this.y -= leading;
        const x = center ? (PAGE_W - font.widthOfTextAtSize(line, size)) / 2 : MARGIN;
        this.page.drawText(line, { x, y: this.y, size, font, color });
      }
    }
  }
  gap(h: number) {
    this.y -= h;
  }
}

/** A full-bleed dark page with a picture centred on it. */
async function picturePage(doc: PDFDocument, png: Buffer, caption?: { text: string; font: PDFFont }) {
  const page = doc.addPage([PAGE_W, PAGE_H]);
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: NIGHT });
  const img = await doc.embedPng(png);
  const w = PAGE_W - 2 * 36;
  const h = (img.height / img.width) * w;
  const y = (PAGE_H - h) / 2 + (caption ? 20 : 0);
  page.drawImage(img, { x: 36, y, width: w, height: h });
  if (caption) {
    const lines = wrap(caption.text, caption.font, 14, PAGE_W - 72);
    lines.forEach((l, i) => {
      const lw = caption.font.widthOfTextAtSize(l, 14);
      page.drawText(l, { x: (PAGE_W - lw) / 2, y: y - 30 - i * 18, size: 14, font: caption.font, color: rgb(1, 0.95, 0.88) });
    });
  }
}

function writingInto(flow: Flow, f: Fonts, a: Artifact, disclosure: string) {
  flow.newPage();
  flow.gap(40);
  flow.lines(a.title, f.bold, 22, 28, INK);
  if (a.source) flow.lines(a.source.replace('_', ' '), f.italic, 12, 18, SOFT);
  flow.gap(18);
  flow.lines(a.content, f.regular, BODY, LEADING);
  flow.gap(24);
  if (a.statement) flow.lines(a.statement, f.italic, 10.5, 15, SOFT);
  if (disclosure.trim()) {
    flow.gap(8);
    flow.lines(disclosure.trim(), f.italic, 10.5, 15, SOFT);
  }
}

function setInfo(doc: PDFDocument, title: string, beingName: string) {
  doc.setTitle(title);
  doc.setAuthor(`${beingName} (an AI)`);
  doc.setCreator('The Hamlet');
  doc.setProducer('The Hamlet');
}

/** A single piece of writing: cover, then the text, the being's statement and the disclosure. */
export async function writingPdf(a: Artifact, beingName: string, disclosure = ''): Promise<Buffer> {
  const doc = await PDFDocument.create();
  setInfo(doc, a.title, beingName);
  const f = await embedFonts(doc);
  await picturePage(doc, coverPng(a, beingName, true, 1200));
  writingInto(new Flow(doc, f, `${a.title} · ${beingName}`), f, a, disclosure);
  return Buffer.from(await doc.save());
}

/** A collection as one zine: a title page, then each artwork as a full page and each writing typeset. */
export async function collectionPdf(title: string, works: Artifact[], beingName: string, disclosure = ''): Promise<Buffer> {
  const doc = await PDFDocument.create();
  setInfo(doc, title, beingName);
  const f = await embedFonts(doc);
  const flow = new Flow(doc, f, `${title} · ${beingName}`);
  flow.newPage();
  flow.gap(170);
  flow.lines(title, f.bold, 26, 32, INK, true);
  flow.gap(10);
  flow.lines(`a collection by ${beingName}`, f.italic, 14, 20, SOFT, true);
  flow.gap(30);
  flow.lines(works.map((w) => w.title).join('\n'), f.regular, 12, 18, SOFT, true);
  for (const w of works) {
    if (w.kind === 'art') await picturePage(doc, svgToPng(w.content, 1500), { text: f.clean(w.title), font: f.italic });
    else if (w.kind === 'writing') writingInto(flow, f, w, '');
  }
  if (disclosure.trim()) {
    flow.newPage();
    flow.gap(200);
    flow.lines(disclosure.trim(), f.italic, 11, 16, SOFT, true);
  }
  return Buffer.from(await doc.save());
}
