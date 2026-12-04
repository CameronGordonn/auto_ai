import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { dropUnsoundShapes } from '../server/src/studio/photo';

// resvg panics natively on some shapes, which aborts the whole process (#215). These run in a child process,
// so a panic fails the test (non-zero exit) instead of killing vitest.
function child(script: string, args: string[], input = '') {
  const r = spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { input, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr };
}

const ellipse = (cx: number, cy: number, rx: number, ry: number, extra = ' opacity="0.14"') =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#ffffff"${extra}/>`;

describe('shapes before the rasteriser', () => {
  // The reproducer: a translucent ellipse wholly outside the frame. Raw, resvg 0.x panics at geom.rs:27.
  const offFrame = ellipse(6034.7, 288.8, 265.5, 54.1);

  it('drops translucent shapes wholly off the frame, so resvg does not panic', () => {
    expect(dropUnsoundShapes(offFrame)).toBe('');
    const r = child('tests/fixtures/raster-child.ts', ['clean'], JSON.stringify([offFrame, ellipse(2500, 400, 3000, 1500)]));
    expect(r.err).not.toMatch(/panicked/);
    expect(r.status).toBe(0);
    expect(r.out).toBe('rendered 2');
  }, 60_000);

  it('drops non-finite and zero or negative shapes, and keeps ordinary ones as they are', () => {
    const bad = [
      ellipse(NaN, 40, 10, 10),
      ellipse(Infinity, 40, 10, 10),
      ellipse(50, 40, 0, 10),
      ellipse(50, 40, -5, 10),
      '<circle cx="50" cy="40" r="0" fill="#fff"/>',
      '<rect x="0" y="0" width="0" height="10" fill="#fff"/>',
      '<rect x="-900" y="0" width="10" height="10" fill="#fff" opacity="0.3"/>',
    ];
    for (const b of bad) expect(dropUnsoundShapes(b)).toBe('');
    const fine = [
      ellipse(500, 400, 30, 12),
      ellipse(-20, 400, 60, 12), // straddles the edge: stays
      '<circle cx="5" cy="5" r="3" fill="#fff"/>',
      '<rect width="920" height="780" fill="#000" opacity="0.2"/>',
      '<ellipse cx="500" cy="-10" rx="40" ry="20" fill="none" stroke="#000" stroke-width="30"/>',
    ];
    for (const f of fine) expect(dropUnsoundShapes(f)).toBe(f);
  });

  it('keeps every sanitised degenerate shape rasterisable', () => {
    const shapes = [ellipse(50, 40, 0, 0), ellipse(1e30, 40, 1e30, 1e30), ellipse(-9000, -9000, 5, 5), ellipse(NaN, NaN, NaN, NaN)];
    const r = child('tests/fixtures/raster-child.ts', ['clean'], JSON.stringify(shapes));
    expect(r.status).toBe(0);
    expect(r.out).toBe('rendered 4');
  }, 60_000);
});

describe('photograph fuzz', () => {
  it('renders seeded-random cameras across the map through photographSvg and svgToPng without crashing', () => {
    const r = child('tests/fixtures/photo-fuzz.ts', ['60', '215', '12']);
    expect(r.err).not.toMatch(/panicked/);
    expect(r.status).toBe(0);
    expect(r.out).toBe('rendered 5');
  }, 60_000);
});
