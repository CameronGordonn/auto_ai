import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { renderArt } from '../server/src/studio/art';
import { dropOffCanvasShapes } from '../server/src/studio/offcanvas';

// resvg panics natively on translucent shapes wholly off the canvas (#228). Run in child processes, so a panic fails the
// test (non-zero exit) instead of killing vitest.
function child(script: string, input = '') {
  const r = spawnSync(process.execPath, ['--import', 'tsx', script], { input, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr };
}
const doc = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000"><rect width="1000" height="1000" fill="#f4f1e8"/>${body}</svg>`;

const bad = {
  plain: '<ellipse cx="6034" cy="288" rx="265" ry="54" fill="#fff" opacity="0.14"/>',
  circle: '<circle cx="-5000" cy="40" r="30" fill="#000" opacity="0.5"/>',
  rect: '<rect x="6000" y="1" width="50" height="5" fill="#000" opacity="0.14"/>',
  line: '<line x1="6000" y1="1" x2="6100" y2="5" stroke="#000" opacity="0.14"/>',
  translated: '<g transform="translate(6000 0)"><circle cx="1" cy="1" r="5" fill="#000" opacity="0.14"/></g>',
  scaled: '<g transform="scale(10)"><circle cx="700" cy="10" r="5" fill="#000" opacity="0.14"/></g>',
  rotated: '<circle cx="500" cy="500" r="5" fill="#000" opacity="0.14" transform="rotate(90 0 0) translate(0 6000)"/>',
  matrix: '<g transform="matrix(1 0 0 1 0 -7000)"><rect x="0" y="0" width="10" height="10" fill="#000" opacity="0.3"/></g>',
  nested:
    '<g transform="translate(3000 0)"><g transform="scale(2)"><rect x="10" y="10" width="9" height="9" fill="#000" opacity="0.3"/></g></g>',
  groupOpacity: '<g opacity="0.5"><rect x="9000" y="10" width="9" height="9" fill="#000"/></g>',
  polygon: '<polygon points="6000 100 6200 100 6100 300" fill="#fff" opacity="0.14"/>',
  path: '<path d="M6000 100 L6200 100 L6100 300 Z" fill="#fff" opacity="0.14"/>',
  pathRel: '<path d="M 6000 100 c 100 0 200 100 300 200 l 10 10 h 20 v 5" fill="none" stroke="#000" stroke-width="2" opacity="0.14"/>',
  rgba: '<rect x="6000" y="1" width="50" height="5" fill="rgba(0,0,0,0.2)"/>',
  hex8: '<rect x="6000" y="1" width="50" height="5" fill="#000000aa"/>',
  gradient: '<rect x="6000" y="1" width="50" height="5" fill="url(#g)"/>',
};

describe('off-canvas translucent shapes', () => {
  it('rasterises art holding them without crashing (plain, grouped, transformed, paths)', () => {
    const r = child('tests/fixtures/art-child.ts', JSON.stringify(Object.values(bad).map(doc)));
    expect(r.err).not.toMatch(/panicked/);
    expect(r.status).toBe(0);
    expect(r.out).toBe(`rendered ${Object.keys(bad).length}`);
  }, 60_000);

  it('drops each of them and nothing else', () => {
    for (const [name, body] of Object.entries(bad)) {
      const out = dropOffCanvasShapes(doc(body));
      expect(out, name).not.toMatch(/<(circle|ellipse|rect x|line|polygon|path)/);
    }
  });

  it('drops an opaque off-canvas shape too, whatever its opacity', () => {
    const out = dropOffCanvasShapes(doc('<rect x="6000" y="0" width="50" height="5" fill="#000"/><circle cx="5" cy="5" r="2"/>'));
    expect(out).not.toMatch(/6000/);
    expect(out).toMatch(/<circle cx="5"/);
  });

  it('leaves visible or undeterminable shapes exactly as they are', () => {
    const fine = [
      '<ellipse cx="500" cy="400" rx="30" ry="12" fill="#fff" opacity="0.2"/>',
      '<ellipse cx="-20" cy="400" rx="60" ry="12" fill="#fff" opacity="0.2"/>', // straddles the edge
      '<g transform="translate(-500 0)"><circle cx="520" cy="10" r="5" fill="#000" opacity="0.2"/></g>', // moved back on
      '<g transform="scale(10)"><circle cx="50" cy="50" r="5" fill="#000" opacity="0.2"/></g>',
      '<circle cx="500" cy="500" r="5" fill="#000" opacity="0.2" transform="rotate(45 500 500)"/>',
      '<path d="M-10 500 L5000 500" fill="none" stroke="#000" stroke-width="3" opacity="0.2"/>', // runs across
      '<path d="M6000 0 L6100 0 skew" fill="#000" opacity="0.2"/>', // unknown
      '<circle cx="6000" cy="0" r="5" fill="#000" opacity="0.2" transform="skewX(10)"/>', // unknown transform
      '<g transform="skewX(10)"><circle cx="6000" cy="0" r="5" fill="#000" opacity="0.2"/></g>',
      '<ellipse cx="-30" cy="400" rx="20" ry="12" fill="none" stroke="#000" stroke-width="40" opacity="0.2"/>', // stroke reaches in
    ];
    for (const f of fine) expect(dropOffCanvasShapes(doc(f))).toBe(doc(f));
  });

  it('leaves the SVG of normal art byte for byte alone', () => {
    const program = {
      background: '#101828',
      nodes: [
        { type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ff8800', opacity: 0.6 },
        { type: 'ellipse', cx: 300, cy: 300, rx: 100, ry: 50, fill: '#00ff88', rotate: 30, opacity: 0.4 },
        { type: 'path', d: 'M100 100 C 200 50 300 150 400 100', stroke: '#ffffff', opacity: 0.5 },
        { type: 'polygon', points: [100, 100, 300, 100, 200, 300], fill: '#3366ff', opacity: 0.7 },
        {
          type: 'repeat',
          count: 8,
          rotate: 30,
          scale: 0.9,
          opacityStep: -0.05,
          children: [{ type: 'rect', x: 400, y: 100, w: 80, h: 80, fill: '#ff0066', opacity: 0.8 }],
        },
      ],
    };
    const r = renderArt(program);
    expect(r.ok).toBe(true);
    if (r.ok) expect(dropOffCanvasShapes(r.svg)).toBe(r.svg);
  });

  it('drops them when art is made, so stored art is clean', () => {
    const r = renderArt({
      background: '#ffffff',
      nodes: [
        { type: 'circle', cx: 5000, cy: 10, r: 20, fill: '#000000', opacity: 0.3 },
        { type: 'circle', cx: 50, cy: 50, r: 20, fill: '#000000' },
      ],
    });
    expect(r.ok && r.svg).not.toMatch(/cx="5000"/);
    expect(r.ok && r.svg).toMatch(/cx="50"/);
  });

  it('survives a repeat that carries a translucent shape off the canvas', () => {
    const r = renderArt({
      background: '#ffffff',
      nodes: [
        {
          type: 'repeat',
          count: 6,
          dx: 900,
          rotate: 20,
          children: [{ type: 'ellipse', cx: 3000, cy: 100, rx: 50, ry: 20, fill: '#000000', opacity: 0.3 }],
        },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(child('tests/fixtures/art-child.ts', JSON.stringify([r.svg])).out).toBe('rendered 1');
  }, 60_000);

  it('the public PNG route answers with an image for such art, and the server stays up', () => {
    const r = child('tests/fixtures/art-route-child.ts');
    expect(r.err).not.toMatch(/panicked/);
    expect(r.out.split('\n').pop()).toBe('200 image/png PNG');
  }, 60_000);

  const gone = '<rect x="6000" y="1" width="50" height="5" fill="#000" opacity="0.2"/>';
  const same = (svg: string) => expect(dropOffCanvasShapes(svg)).toBe(svg);
  const dropped = (svg: string) => expect(dropOffCanvasShapes(svg)).not.toMatch(/6000/);

  it('keeps shapes inside defs, patterns, gradients, clip paths and nested svgs', () => {
    for (const c of [
      `<defs>${gone}</defs>`,
      `<defs><pattern id="p" width="10" height="10">${gone}</pattern></defs>`,
      `<defs><linearGradient id="g"><stop offset="0" stop-color="#000" stop-opacity="0.1"/></linearGradient></defs>`,
      `<clipPath id="c">${gone}</clipPath>`,
      `<svg x="0" y="0" width="100" height="100">${gone}</svg>`,
    ])
      same(doc(c));
    dropped(doc(`<g>${gone}</g>`));
  });

  it('gives up on use, style, comments, scripts and foreignObject', () => {
    same(doc(`${gone}<use href="#a"/>`));
    same(doc(`<style>rect{stroke:red}</style>${gone}`));
    same(doc(`<!-- hi -->${gone}`));
    same(doc(`<foreignObject>${gone}</foreignObject>`));
  });

  it('works from width and height when there is no viewBox, and gives up without either', () => {
    dropped(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000">${gone}</svg>`);
    same(`<svg xmlns="http://www.w3.org/2000/svg">${gone}</svg>`);
  });

  it('gives up on malformed or unterminated input', () => {
    same(`<svg viewBox="0 0 10 10" width="10" height="10">${gone}<rect x="6000"`);
    same(`<svg viewBox="0 0 10 10" width="10" height="10"><rect <rect x="6000" y="1" width="5" height="5"/></svg>`);
    same('not svg at all');
    same('');
  });

  it('is linear on a long run of unterminated tags', () => {
    const t = Date.now();
    const input = '<a'.repeat(50000);
    expect(dropOffCanvasShapes(input)).toBe(input);
    const withHead = `<svg viewBox="0 0 10 10" width="10" height="10">${'<a'.repeat(50000)}>`;
    expect(dropOffCanvasShapes(withHead)).toBe(withHead);
    expect(Date.now() - t).toBeLessThan(100);
  });

  it('gives up on single-quoted attributes, transform-origin, filters, markers and styles that move or stroke', () => {
    same(doc("<rect x='6000' y='1' width='50' height='5'/>"));
    same(doc(`<rect x="6000" y="1" width="50" height="5" transform="rotate(45)" transform-origin="500 500"/>`));
    same(doc(`<g filter="url(#f)">${gone}</g>`));
    same(doc(`<path d="M6000 1 L6010 1" marker-end="url(#m)"/>`));
    same(doc(`<rect x="6000" y="1" width="50" height="5" style="transform:translate(-6000px)"/>`));
    same(doc(`<line x1="6000" y1="1" x2="6001" y2="1" style="stroke:#000;stroke-width:9000"/>`));
  });

  it('gives up when a stroke is set on an ancestor, whether wide or inherited', () => {
    same(doc(`<g stroke="#000" stroke-width="9000"><line x1="-3000" y1="1" x2="-2990" y2="1"/></g>`));
    same(doc(`<g stroke="#000">${gone}</g>`));
    same(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" stroke="#000" stroke-width="9000">${gone}</svg>`);
  });

  it('gives up on a letterboxed viewport but not on a matching one', () => {
    same(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="2000" height="1000">${gone}</svg>`);
    dropped(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="500" height="500">${gone}</svg>`);
  });

  it('keeps paths with arcs and smooth curves, whose reach is not worked out', () => {
    same(doc('<path d="M6000 1 A 9000 9000 0 0 0 -6000 1" fill="none" stroke="#000"/>'));
    same(doc('<path d="M6000 1 S 10 10 6000 9"/>'));
    same(doc('<path d="M6000 1 q 10 10 20 0 t 20 0"/>'));
  });
});
