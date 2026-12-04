import { dropOffCanvasShapes } from './offcanvas.js';

// Generative art as data: the being writes a small JSON drawing program; we render it to SVG.
// Nothing the model writes is ever parsed as markup or executed, so the output can't carry script.

export const CANVAS = 1000;
const MAX_NODES = 4000; // after expanding repeats
const MAX_DEPTH = 3;
/** Total SVG size. Shape count alone is not enough: 4000 paths of 8000 characters would be 32 MB to store and rasterize. */
export const MAX_SVG_BYTES = 1_500_000;

type Num = number;
export type ArtNode =
  | { type: 'circle'; cx: Num; cy: Num; r: Num; fill?: string; stroke?: string; strokeWidth?: Num; opacity?: Num }
  | { type: 'ellipse'; cx: Num; cy: Num; rx: Num; ry: Num; fill?: string; stroke?: string; strokeWidth?: Num; opacity?: Num; rotate?: Num }
  | { type: 'rect'; x: Num; y: Num; w: Num; h: Num; fill?: string; stroke?: string; strokeWidth?: Num; opacity?: Num; rotate?: Num }
  | { type: 'line'; x1: Num; y1: Num; x2: Num; y2: Num; stroke?: string; strokeWidth?: Num; opacity?: Num }
  | { type: 'path'; d: string; fill?: string; stroke?: string; strokeWidth?: Num; opacity?: Num }
  | { type: 'polygon'; points: Num[]; fill?: string; stroke?: string; strokeWidth?: Num; opacity?: Num }
  | {
      type: 'repeat';
      count: Num;
      // applied cumulatively per copy, around the canvas center for rotate/scale
      dx?: Num;
      dy?: Num;
      rotate?: Num;
      scale?: Num;
      opacityStep?: Num;
      hueShift?: Num; // degrees per copy, applied to hex colors
      children: ArtNode[];
    };

export interface ArtProgram {
  background: string;
  nodes: ArtNode[];
}

export const ART_PROGRAM_SCHEMA = {
  type: 'object',
  description: `A drawing on a ${CANVAS}x${CANVAS} canvas. Coordinates are pixels from the top-left. Colors are #rrggbb. "repeat" draws its children count times, adding dx/dy/rotate/scale/hueShift on each copy, so short programs can make rich patterns.`,
  additionalProperties: false,
  required: ['background', 'nodes'],
  properties: {
    background: { type: 'string', description: '#rrggbb' },
    nodes: {
      type: 'array',
      description: 'shapes, drawn in order',
      items: {
        type: 'object',
        description:
          'one of: circle{cx,cy,r} ellipse{cx,cy,rx,ry,rotate} rect{x,y,w,h,rotate} line{x1,y1,x2,y2} path{d} polygon{points:[x,y,...]} repeat{count,dx,dy,rotate,scale,opacityStep,hueShift,children}; common optional: fill, stroke, strokeWidth, opacity',
      },
    },
  },
} as const;

const HEX = /^#[0-9a-fA-F]{6}$/;
const PATH_D = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]{1,8000}$/;

export type ArtResult = { ok: true; svg: string; nodeCount: number } | { ok: false; error: string };

function num(v: unknown, lo: number, hi: number, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return Math.max(lo, Math.min(hi, v));
}

function color(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null || v === 'none') return v === 'none' ? 'none' : undefined;
  if (typeof v !== 'string' || !HEX.test(v)) throw new Error(`${name} must be #rrggbb or "none"`);
  return v.toLowerCase();
}

function shiftHue(hex: string | undefined, deg: number): string | undefined {
  if (!hex || hex === 'none' || !deg) return hex;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (((h * 60 + deg) % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const to = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(r1)}${to(g1)}${to(b1)}`;
}

const f = (n: number) => (Math.round(n * 100) / 100).toString();
const B = CANVAS * 4; // generous bound for coordinates

interface Ctx {
  counter: { n: number; bytes: number }; // shared across repeat copies so the caps are global
  hue: number;
  opacity: number;
}

function paint(n: Record<string, unknown>, ctx: Ctx): string {
  const fill = shiftHue(color(n.fill, 'fill'), ctx.hue);
  const stroke = shiftHue(color(n.stroke, 'stroke'), ctx.hue);
  const op = n.opacity === undefined ? 1 : num(n.opacity, 0, 1, 'opacity');
  const parts = [`fill="${fill ?? (stroke ? 'none' : '#000000')}"`];
  if (stroke)
    parts.push(`stroke="${stroke}" stroke-width="${f(n.strokeWidth === undefined ? 2 : num(n.strokeWidth, 0, 200, 'strokeWidth'))}"`);
  const o = Math.max(0, Math.min(1, op * ctx.opacity));
  if (o < 1) parts.push(`opacity="${f(o)}"`);
  return parts.join(' ');
}

function renderNode(raw: unknown, ctx: Ctx, depth: number): string {
  const out = renderShape(raw, ctx, depth);
  if ((raw as Record<string, unknown>).type !== 'repeat') {
    ctx.counter.bytes += out.length;
    if (ctx.counter.bytes > MAX_SVG_BYTES) throw new Error(`the drawing is too large (max ${MAX_SVG_BYTES / 1_000_000} MB of shapes)`);
  }
  return out;
}

function renderShape(raw: unknown, ctx: Ctx, depth: number): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('each node must be an object');
  const n = raw as Record<string, unknown>;
  if (n.type !== 'repeat' && ++ctx.counter.n > MAX_NODES) throw new Error(`too many shapes (max ${MAX_NODES} after repeats)`);
  const rot = (cx: number, cy: number) =>
    n.rotate ? ` transform="rotate(${f(num(n.rotate, -3600, 3600, 'rotate'))} ${f(cx)} ${f(cy)})"` : '';
  switch (n.type) {
    case 'circle': {
      const cx = num(n.cx, -B, B, 'cx'),
        cy = num(n.cy, -B, B, 'cy');
      return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(num(n.r, 0, B, 'r'))}" ${paint(n, ctx)}/>`;
    }
    case 'ellipse': {
      const cx = num(n.cx, -B, B, 'cx'),
        cy = num(n.cy, -B, B, 'cy');
      return `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(num(n.rx, 0, B, 'rx'))}" ry="${f(num(n.ry, 0, B, 'ry'))}" ${paint(n, ctx)}${rot(cx, cy)}/>`;
    }
    case 'rect': {
      const x = num(n.x, -B, B, 'x'),
        y = num(n.y, -B, B, 'y'),
        w = num(n.w, 0, B, 'w'),
        h = num(n.h, 0, B, 'h');
      return `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" ${paint(n, ctx)}${rot(x + w / 2, y + h / 2)}/>`;
    }
    case 'line':
      return `<line x1="${f(num(n.x1, -B, B, 'x1'))}" y1="${f(num(n.y1, -B, B, 'y1'))}" x2="${f(num(n.x2, -B, B, 'x2'))}" y2="${f(num(n.y2, -B, B, 'y2'))}" ${paint({ ...n, fill: undefined, stroke: n.stroke ?? '#000000' }, ctx)}/>`;
    case 'path': {
      if (typeof n.d !== 'string' || !PATH_D.test(n.d)) throw new Error('path.d must be SVG path data (commands and numbers only)');
      return `<path d="${n.d.replace(/\s+/g, ' ').trim()}" ${paint(n, ctx)}/>`;
    }
    case 'polygon': {
      if (!Array.isArray(n.points) || n.points.length < 6 || n.points.length > 2000 || n.points.length % 2)
        throw new Error('polygon.points must be [x,y,x,y,...] with 3..1000 points');
      return `<polygon points="${n.points.map((p, i) => f(num(p, -B, B, `points[${i}]`))).join(' ')}" ${paint(n, ctx)}/>`;
    }
    case 'repeat': {
      if (depth >= MAX_DEPTH) throw new Error(`repeats may nest at most ${MAX_DEPTH} deep`);
      if (!Array.isArray(n.children) || !n.children.length) throw new Error('repeat.children must be a non-empty array');
      const count = Math.round(num(n.count, 1, 500, 'count'));
      const dx = n.dx === undefined ? 0 : num(n.dx, -B, B, 'dx');
      const dy = n.dy === undefined ? 0 : num(n.dy, -B, B, 'dy');
      const dr = n.rotate === undefined ? 0 : num(n.rotate, -360, 360, 'rotate');
      const ds = n.scale === undefined ? 1 : num(n.scale, 0.5, 1.5, 'scale');
      const dop = n.opacityStep === undefined ? 0 : num(n.opacityStep, -1, 1, 'opacityStep');
      const dh = n.hueShift === undefined ? 0 : num(n.hueShift, -180, 180, 'hueShift');
      const c = CANVAS / 2;
      let out = '';
      for (let i = 0; i < count; i++) {
        const inner = n.children
          .map((ch) =>
            renderNode(ch, { ...ctx, hue: ctx.hue + dh * i, opacity: Math.max(0, Math.min(1, ctx.opacity * (1 + dop * i))) }, depth + 1),
          )
          .join('');
        const s = Math.pow(ds, i);
        ctx.counter.bytes += 160; // the group wrapper
        if (ctx.counter.bytes > MAX_SVG_BYTES) throw new Error(`the drawing is too large (max ${MAX_SVG_BYTES / 1_000_000} MB of shapes)`);
        out += `<g transform="translate(${f(dx * i)} ${f(dy * i)}) rotate(${f(dr * i)} ${c} ${c}) translate(${c} ${c}) scale(${f(s)}) translate(${-c} ${-c})">${inner}</g>`;
      }
      return out;
    }
    default:
      throw new Error(`unknown node type ${JSON.stringify(n.type)}`);
  }
}

export function renderArt(program: unknown): ArtResult {
  try {
    if (!program || typeof program !== 'object') throw new Error('program must be an object');
    const p = program as Record<string, unknown>;
    const bg = color(p.background, 'background') ?? '#ffffff';
    if (!Array.isArray(p.nodes) || !p.nodes.length) throw new Error('nodes must be a non-empty array');
    const ctx: Ctx = { counter: { n: 0, bytes: 0 }, hue: 0, opacity: 1 };
    const body = p.nodes.map((n) => renderNode(n, ctx, 0)).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" width="${CANVAS}" height="${CANVAS}"><rect width="${CANVAS}" height="${CANVAS}" fill="${bg === 'none' ? '#ffffff' : bg}"/>${body}</svg>`;
    return { ok: true, svg: dropOffCanvasShapes(svg), nodeCount: ctx.counter.n };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
