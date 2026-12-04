// Run in a child process by tests/rasterise.test.ts: reads SVG documents (JSON array on stdin), sanitises the shapes
// of each as the photograph renderer does, and rasterises them with svgToPng. A native resvg panic aborts this process.
import { readFileSync } from 'node:fs';
import { svgToPng } from '../../server/src/studio/export';
import { dropUnsoundShapes } from '../../server/src/studio/photo';

const shapes: string[] = JSON.parse(readFileSync(0, 'utf8'));
const clean = process.argv[2] !== 'raw';
let ok = 0;
for (const shape of shapes) {
  const body = clean ? dropUnsoundShapes(shape) : shape;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000"><rect width="1000" height="1000" fill="#f4f1e8"/><g transform="translate(40 40)">${body}</g></svg>`;
  if (svgToPng(svg, 50).length > 100) ok++;
}
console.log(`rendered ${ok}`);
