// resvg panics natively (aborting the whole process) on any translucent shape lying wholly outside the canvas (#215, #228).
// Such a shape can't be seen, so we drop it before rasterising. Only provably invisible shapes go: when a box can't be worked
// out (unknown transform, unknown element, odd attribute) the shape stays.

type M = [number, number, number, number, number, number]; // a b c d e f, as in SVG matrix()
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (p: M, q: M): M => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
];

const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const nums = (s: string): number[] | null => {
  const parts = s
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  return parts.every((p) => NUM.test(p)) ? parts.map(Number) : null;
};

/** The matrix of a transform attribute, or null when it holds anything but translate, scale, rotate and matrix. */
function parseTransform(t: string | undefined): M | null {
  if (t === undefined) return I;
  let m = I;
  let rest = t.trim();
  while (rest) {
    const mt = /^(translate|scale|rotate|matrix)\s*\(([^()]*)\)\s*,?\s*/.exec(rest);
    if (!mt) return null;
    const v = nums(mt[2]);
    if (!v || v.some((x) => !Number.isFinite(x))) return null;
    let k: M;
    if (mt[1] === 'translate' && (v.length === 1 || v.length === 2)) k = [1, 0, 0, 1, v[0], v[1] ?? 0];
    else if (mt[1] === 'scale' && (v.length === 1 || v.length === 2)) k = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (mt[1] === 'matrix' && v.length === 6) k = v as M;
    else if (mt[1] === 'rotate' && (v.length === 1 || v.length === 3)) {
      const r = (v[0] * Math.PI) / 180;
      const [c, s] = [Math.cos(r), Math.sin(r)];
      const [cx, cy] = [v[1] ?? 0, v[2] ?? 0];
      k = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
    } else return null;
    m = mul(m, k);
    rest = rest.slice(mt[0].length);
  }
  return m;
}

type Box = [number, number, number, number]; // left, top, right, bottom

const attrs = (tag: string): Map<string, string> =>
  new Map([...tag.matchAll(/\s([a-zA-Z0-9:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]] as const));

const arg = (a: Map<string, string>, k: string, dflt?: number): number | null => {
  const s = a.get(k);
  if (s === undefined) return dflt ?? null;
  return NUM.test(s.trim()) ? Number(s) : null;
};

/** A box that holds every point of a path (control points bound Bezier curves), or null when unsure. */
function pathBox(d: string): Box | null {
  const toks = d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g);
  if (!toks || toks.join('').length < d.replace(/[\s,]/g, '').length) return null;
  const COUNT: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
  let [x, y, sx, sy] = [0, 0, 0, 0];
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (px: number, py: number, pad = 0) => {
    box[0] = Math.min(box[0], px - pad);
    box[1] = Math.min(box[1], py - pad);
    box[2] = Math.max(box[2], px + pad);
    box[3] = Math.max(box[3], py + pad);
  };
  let i = 0;
  let cmd = '';
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    else if (!cmd || cmd.toLowerCase() === 'z') return null;
    const lc = cmd.toLowerCase();
    const n = COUNT[lc];
    if (n === undefined) return null;
    if (n === 0) {
      [x, y] = [sx, sy];
      continue;
    }
    const v = toks.slice(i, i + n).map(Number);
    if (v.length < n || v.some((q) => !Number.isFinite(q))) return null;
    i += n;
    const rel = cmd === lc;
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    if (lc === 'h') x = v[0] + ox;
    else if (lc === 'v') y = v[0] + oy;
    else if (lc === 'a') {
      // The arc stays near the ellipse through both ends; radii that get scaled up to reach are bounded by chord x aspect.
      const [ex, ey] = [v[5] + ox, v[6] + oy];
      const [rx, ry] = [Math.abs(v[0]), Math.abs(v[1])];
      const chord = Math.hypot(ex - x, ey - y);
      const big = Math.max(rx, ry);
      const small = Math.min(rx, ry);
      const pad = small > 0 ? 2 * big * Math.max(1, chord / small) + chord : chord;
      add(x, y, pad);
      add(ex, ey, pad);
      [x, y] = [ex, ey];
    } else {
      // every pair is a point (relative to the segment start for lowercase); the last is the new position
      for (let k = 0; k + 1 < n; k += 2) add(v[k] + ox, v[k + 1] + oy);
      x = v[n - 2] + ox;
      y = v[n - 1] + oy;
    }
    add(x, y);
    if (lc === 'm') {
      [sx, sy] = [x, y];
      cmd = rel ? 'l' : 'L'; // further pairs after a moveto are linetos
    }
  }
  return box[0] <= box[2] ? box : null;
}

/** The shape's box in its own coordinates (strokes included), or null when unknown. */
function localBox(kind: string, a: Map<string, string>): Box | null {
  let box: Box | null = null;
  if (kind === 'circle') {
    const [cx, cy, r] = [arg(a, 'cx', 0), arg(a, 'cy', 0), arg(a, 'r')];
    if (cx === null || cy === null || r === null) return null;
    box = [cx - r, cy - r, cx + r, cy + r];
  } else if (kind === 'ellipse') {
    const [cx, cy, rx, ry] = [arg(a, 'cx', 0), arg(a, 'cy', 0), arg(a, 'rx'), arg(a, 'ry')];
    if (cx === null || cy === null || rx === null || ry === null) return null;
    box = [cx - rx, cy - ry, cx + rx, cy + ry];
  } else if (kind === 'rect') {
    const [x, y, w, h] = [arg(a, 'x', 0), arg(a, 'y', 0), arg(a, 'width'), arg(a, 'height')];
    if (x === null || y === null || w === null || h === null) return null;
    box = [x, y, x + w, y + h];
  } else if (kind === 'line') {
    const [x1, y1, x2, y2] = [arg(a, 'x1', 0), arg(a, 'y1', 0), arg(a, 'x2', 0), arg(a, 'y2', 0)];
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    box = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  } else if (kind === 'polygon' || kind === 'polyline') {
    const p = nums(a.get('points') ?? '');
    if (!p || p.length < 2) return null;
    box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 1 < p.length; i += 2) {
      box = [Math.min(box[0], p[i]), Math.min(box[1], p[i + 1]), Math.max(box[2], p[i]), Math.max(box[3], p[i + 1])];
    }
  } else if (kind === 'path') {
    box = pathBox(a.get('d') ?? '');
  }
  if (!box || box.some((q) => !Number.isFinite(q))) return null;
  // A stroke reaches half its width past the shape; allow the full width twice over for miter joins.
  const stroke = a.get('stroke');
  if (stroke !== undefined && stroke !== 'none') {
    const sw = a.has('stroke-width') ? arg(a, 'stroke-width') : 1;
    if (sw === null) return null;
    const pad = Math.abs(sw) * 2;
    return [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
  }
  return box;
}

const translucent = (a: Map<string, string>, tag: string): boolean => {
  if (/rgba\(|hsla\(/i.test(tag) || /\bstyle\s*=/.test(tag)) return true;
  for (const k of ['opacity', 'fill-opacity', 'stroke-opacity']) {
    const v = a.get(k);
    if (v !== undefined && !(NUM.test(v.trim()) && Number(v) >= 1)) return true;
  }
  return false;
};

const SHAPES = new Set(['circle', 'ellipse', 'rect', 'line', 'polygon', 'polyline', 'path']);
const MARGIN = 2;

/**
 * Drops translucent shapes lying wholly outside the viewBox, once their transforms (and their parent groups') are applied.
 * Anything it can't be sure about is left alone.
 */
export function dropOffCanvasShapes(svg: string): string {
  if (/<(style|script|use|foreignObject)\b/i.test(svg) || svg.includes('<!')) return svg;
  const root = /<svg\b[^>]*>/.exec(svg);
  if (!root) return svg;
  const ra = attrs(root[0]);
  const vb = nums(ra.get('viewBox') ?? '');
  let view: Box;
  if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) view = [vb[0], vb[1], vb[0] + vb[2], vb[1] + vb[3]];
  else {
    const [w, h] = [arg(ra, 'width'), arg(ra, 'height')];
    if (w === null || h === null || w <= 0 || h <= 0) return svg;
    view = [0, 0, w, h];
  }
  // Only plain <g> groups below the root are tracked; inside any other container (defs, clipPath, nested svg...) nothing is touched.
  const stack: { m: M | null; trans: boolean; plain: boolean }[] = [];
  const rootState = { m: I as M | null, trans: translucent(ra, root[0]), plain: true };
  const top = () => stack[stack.length - 1] ?? rootState;
  let first = true;
  return svg.replace(/<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g, (tag, close: string, name: string, self: string) => {
    if (first) {
      first = false;
      if (name === 'svg') return tag; // the root
    }
    if (close) {
      stack.pop();
      return tag;
    }
    const a = attrs(tag);
    const p = top();
    if (SHAPES.has(name)) {
      if (!p.plain || !p.m || !self) {
        if (!self) stack.push({ m: null, trans: false, plain: false });
        return tag;
      }
      const t = parseTransform(a.get('transform'));
      const box = t && localBox(name, a);
      if (!t || !box || !(p.trans || translucent(a, tag))) return tag;
      const m = mul(p.m, t);
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [px, py] of [
        [box[0], box[1]],
        [box[2], box[1]],
        [box[0], box[3]],
        [box[2], box[3]],
      ]) {
        xs.push(m[0] * px + m[2] * py + m[4]);
        ys.push(m[1] * px + m[3] * py + m[5]);
      }
      if (![...xs, ...ys].every(Number.isFinite)) return tag;
      const out =
        Math.max(...xs) < view[0] - MARGIN ||
        Math.min(...xs) > view[2] + MARGIN ||
        Math.max(...ys) < view[1] - MARGIN ||
        Math.min(...ys) > view[3] + MARGIN;
      return out ? '' : tag;
    }
    if (!self) {
      const t = name === 'g' && p.plain && p.m ? parseTransform(a.get('transform')) : null;
      stack.push({ m: t && p.m ? mul(p.m, t) : null, trans: p.trans || translucent(a, tag), plain: name === 'g' && p.plain });
    }
    return tag;
  });
}
