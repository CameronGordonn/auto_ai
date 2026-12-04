// Run in a child process by tests/offcanvas.test.ts: stores art that carries an off-canvas translucent shape (as an old
// artwork might), then asks for its PNG over HTTP. A native resvg panic aborts this process.
import { createApp } from '../../server/src/app';

const app = createApp({ DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000"><rect width="1000" height="1000" fill="#fff"/><ellipse cx="6034" cy="288" rx="265" ry="54" fill="#fff" opacity="0.14"/><circle cx="500" cy="500" r="100" fill="#c33"/></svg>`;
const a = app.studio.create({ kind: 'art', title: 'Bad', statement: 'x', content: svg, source: '{}' });
const port = await app.start(0);
const res = await fetch(`http://127.0.0.1:${port}/api/artifacts/${a.id}/art.png`);
const body = Buffer.from(await res.arrayBuffer());
console.log(`${res.status} ${res.headers.get('content-type')} ${body.subarray(1, 4).toString()}`);
await app.stop();
process.exit(0);
