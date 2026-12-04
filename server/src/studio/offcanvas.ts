// resvg panics natively (aborting the whole process) on translucent shapes lying wholly outside the canvas (#215, #228).
// A shape wholly off the visible viewport is invisible whatever its opacity, so we drop it before rasterising. Only shapes
// whose geometry is certain go: when anything could change where a shape lands (unknown transform, inherited stroke,
// filters, styles, letterboxing, odd syntax) the whole SVG is returned untouched.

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

/** A box that holds every point of a path (control points bound Bezier curves), or null when unsure (S, T and A are not handled). */
function pathBox(d: string): Box | null {
  if (/[sStTaA]/.test(d)) return null;
  const toks = d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g);
  if (!toks || toks.join('').length < d.replace(/[\s,]/g, '').length) return null;
  const COUNT: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, q: 4, z: 0 };
  let [x, y, sx, sy] = [0, 0, 0, 0];
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (px: number, py: number) => {
    box[0] = Math.min(box[0], px);
    box[1] = Math.min(box[1], py);
    box[2] = Math.max(box[2], px);
    box[3] = Math.max(box[3], py);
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
    else {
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

const SHAPES = new Set(['circle', 'ellipse', 'rect', 'line', 'polygon', 'polyline', 'path']);
const MARGIN = 2;

/** Drops shapes wholly outside the viewBox, once their transforms (and their parent groups') are applied. Unsure: returns the SVG as it is. */
export function dropOffCanvasShapes(svg: string): string {
  if (/<(style|script|use|foreignObject)\b/i.test(svg) || svg.includes('<!') || svg.includes("='")) return svg;
  if (/transform-origin|\bfilter\s*=|marker|stroke-miterlimit/i.test(svg)) return svg;
  if (/\bstyle\s*=\s*"[^"]*(transform|stroke)/i.test(svg)) return svg;
  const root = /<svg\b[^>]*>/.exec(svg);
  if (!root) return svg;
  const ra = attrs(root[0]);
  if (ra.has('stroke') || ra.has('stroke-width')) return svg;
  const vb = nums(ra.get('viewBox') ?? '');
  const w = ra.has('width') ? arg(ra, 'width') : undefined;
  const h = ra.has('height') ? arg(ra, 'height') : undefined;
  if (w === null || h === null || (w !== undefined && w <= 0) || (h !== undefined && h <= 0)) return svg;
  let view: Box;
  if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    // a differently shaped viewport letterboxes the viewBox: don't guess where the visible area ends
    if (w !== undefined && h !== undefined && Math.abs(w / h - vb[2] / vb[3]) > 1e-3 * (vb[2] / vb[3])) return svg;
    view = [vb[0], vb[1], vb[0] + vb[2], vb[1] + vb[3]];
  } else if (w !== undefined && h !== undefined) view = [0, 0, w, h];
  else return svg;

  // Tokenise by hand (linear, no backtracking). A '<' inside a tag, or a tag without '>', means broken input.
  const parts: string[] = [];
  const stack: { m: M | null; plain: boolean }[] = [];
  let pos = 0;
  let first = true;
  const top = () => stack[stack.length - 1] ?? { m: I as M | null, plain: true };
  for (;;) {
    const lt = svg.indexOf('<', pos);
    if (lt < 0) {
      parts.push(svg.slice(pos));
      break;
    }
    const gt = svg.indexOf('>', lt);
    if (gt < 0) return svg;
    const tag = svg.slice(lt, gt + 1);
    if (tag.indexOf('<', 1) >= 0) return svg;
    parts.push(svg.slice(pos, lt));
    pos = gt + 1;
    const mt = /^<(\/?)([a-zA-Z][\w:-]*)/.exec(tag);
    if (!mt) {
      parts.push(tag); // <?xml ... ?>
      continue;
    }
    const [, close, name] = mt;
    const self = tag.endsWith('/>');
    if (first) {
      first = false;
      if (name === 'svg') {
        parts.push(tag); // the root
        continue;
      }
    }
    if (close) {
      stack.pop();
      parts.push(tag);
      continue;
    }
    const a = attrs(tag);
    const p = top();
    if (SHAPES.has(name)) {
      if (!p.plain || !p.m || !self) {
        if (!self) stack.push({ m: null, plain: false });
        parts.push(tag);
        continue;
      }
      const t = parseTransform(a.get('transform'));
      const box = t && localBox(name, a);
      if (!t || !box) {
        parts.push(tag);
        continue;
      }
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
      const out =
        [...xs, ...ys].every(Number.isFinite) &&
        (Math.max(...xs) < view[0] - MARGIN ||
          Math.min(...xs) > view[2] + MARGIN ||
          Math.max(...ys) < view[1] - MARGIN ||
          Math.min(...ys) > view[3] + MARGIN);
      if (!out) parts.push(tag);
      continue;
    }
    // a container or anything else: a stroke set here would be inherited by the shapes below, so give up
    if (a.has('stroke') || a.has('stroke-width')) return svg;
    if (!self) {
      const t = name === 'g' && p.plain && p.m ? parseTransform(a.get('transform')) : null;
      stack.push({ m: t && p.m ? mul(p.m, t) : null, plain: name === 'g' && p.plain });
    }
    parts.push(tag);
  }
  return parts.join('');
}
