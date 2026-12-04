// Run in a child process by tests/offcanvas.test.ts: reads whole SVG documents (JSON array on stdin) and rasterises each
// with svgToPng. A native resvg panic aborts this process.
import { readFileSync } from 'node:fs';
import { svgToPng } from '../../server/src/studio/export';

const docs: string[] = JSON.parse(readFileSync(0, 'utf8'));
let ok = 0;
for (const svg of docs) if (svgToPng(svg, 50).length > 100) ok++;
console.log(`rendered ${ok}`);
