// Procedural textures drawn on canvases at startup, so the world needs no image downloads.
import * as THREE from 'three';
import { fbm, noise2, rng } from './noise';

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D, ImageData] {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx, ctx.createImageData(size, size)];
}

function texture(c: HTMLCanvasElement, repeat: number, color = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 4;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Tileable value noise over a size × size grid, sampled on a torus so the edges match. Each column's and row's sines
 * and cosines are worked out once, not for every pixel.
 */
function tileGrid(size: number, scale: number, octaves: number): Float64Array {
  // Around the torus: by column, where x samples (its noise x, and its part of the noise y); by row, y's parts.
  const colX = new Float64Array(size);
  const colY = new Float64Array(size);
  const rowCos = new Float64Array(size);
  const rowSin = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const t = (i / size) * Math.PI * 2;
    colX[i] = Math.cos(t) * scale + 40;
    colY[i] = Math.sin(t) * scale;
    rowCos[i] = Math.cos(t) * scale * 0.7;
    rowSin[i] = Math.sin(t) * scale * 0.7;
  }
  const grid = new Float64Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) grid[y * size + x] = fbm(colX[x], colY[x] + rowCos[y] + rowSin[y], octaves);
  return grid;
}

/** Value noise that repeats every `period` cells, so a texture made from it tiles without seams or swirls. */
function periodicNoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = cellHash(xi, yi, period, seed);
  const b = cellHash(xi + 1, yi, period, seed);
  const c = cellHash(xi, yi + 1, period, seed);
  const d = cellHash(xi + 1, yi + 1, period, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** The value of one cell of periodicNoise's lattice, in [0, 1). */
function cellHash(i: number, j: number, period: number, seed: number): number {
  let n = Math.imul(((i % period) + period) % period, 374761393) + Math.imul(((j % period) + period) % period, 668265263) + seed;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// The pixel loops below write each byte straight into the image (no array, vector or closure per pixel): the same
// numbers as before, about twice as fast, and far less garbage at startup. They are pure, so tests can compare them.

/** The ground grain's pixels (RGBA, 256 × 256). */
export function groundPixels(): Uint8ClampedArray {
  const size = 256;
  const data = new Uint8ClampedArray(size * size * 4);
  const r = rng(11);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const clumps = periodicNoise(x / 16, y / 16, size / 16, 7) * 0.5 + periodicNoise(x / 8, y / 8, size / 8, 3) * 0.3;
      const n = clumps + r() * 0.35;
      const v = Math.round(255 * Math.min(1, 0.74 + n * 0.26));
      const i = (y * size + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = Math.round(v * 0.96);
      data[i + 3] = 255;
    }
  }
  return data;
}

/** A tileable-noise normal map's pixels (RGBA, size × size). */
export function normalPixels(scale: number, strength: number, size: number): Uint8ClampedArray {
  const h = Float32Array.from(tileGrid(size, scale, 3));
  const at = (xx: number, yy: number) => h[((yy + size) % size) * size + ((xx + size) % size)];
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength * scale;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength * scale;
      // (-dx, -dy, 1) normalised, as THREE.Vector3.normalize does it: times 1 / length.
      const inv = 1 / (Math.sqrt(-dx * -dx + -dy * -dy + 1 * 1) || 1);
      const i = (y * size + x) * 4;
      data[i] = (-dx * inv * 0.5 + 0.5) * 255;
      data[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      data[i + 2] = (1 * inv * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  return data;
}

/** The wood grain's pixels (RGBA, 256 × 256). */
export function woodPixels(): Uint8ClampedArray {
  const size = 256;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const warp = noise2(x * 0.02, y * 0.08) * 6;
      const rings = Math.sin((x * 0.11 + warp) * 2.2) * 0.5 + 0.5;
      const v = 0.72 + rings * 0.18 + noise2(x * 0.4, y * 0.02) * 0.1;
      const g = Math.round(255 * v);
      const i = (y * size + x) * 4;
      data[i] = g;
      data[i + 1] = Math.round(g * 0.96);
      data[i + 2] = Math.round(g * 0.9);
      data[i + 3] = 255;
    }
  }
  return data;
}

/** The stone speckle's pixels (RGBA, 256 × 256). */
export function stonePixels(): Uint8ClampedArray {
  const size = 256;
  const data = new Uint8ClampedArray(size * size * 4);
  const r = rng(5);
  const grain = tileGrid(size, 4, 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = 0.72 + grain[y * size + x] * 0.22 + (r() - 0.5) * 0.1;
      const g = Math.round(255 * Math.min(1, v));
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = g;
      data[i + 3] = 255;
    }
  }
  return data;
}

let grain: THREE.CanvasTexture | null = null;
/** Fine light/dark grain multiplied over the ground's colours: soft clumps and speckle, like turf seen from above. */
export function groundGrain(): THREE.CanvasTexture {
  if (grain) return grain;
  const [c, ctx, img] = canvas(256);
  img.data.set(groundPixels());
  ctx.putImageData(img, 0, 0);
  grain = texture(c, 90);
  return grain;
}

const normalCache = new Map<string, THREE.CanvasTexture>();
/** A normal map from tileable noise (for water ripples, stone and bark). */
export function noiseNormal(scale = 5, strength = 2.5, size = 256): THREE.CanvasTexture {
  const key = `${scale}|${strength}|${size}`;
  const cached = normalCache.get(key);
  if (cached) return cached;
  const [c, ctx, img] = canvas(size);
  img.data.set(normalPixels(scale, strength, size));
  ctx.putImageData(img, 0, 0);
  const t = texture(c, 1, false);
  normalCache.set(key, t);
  return t;
}

let wood: THREE.CanvasTexture | null = null;
/** Pale wood grain; materials tint it with their color. */
export function woodGrain(): THREE.CanvasTexture {
  if (wood) return wood;
  const [c, ctx, img] = canvas(256);
  img.data.set(woodPixels());
  ctx.putImageData(img, 0, 0);
  wood = texture(c, 1);
  return wood;
}

let stone: THREE.CanvasTexture | null = null;
/** Speckled stone; tinted by the material color. */
export function stoneGrain(): THREE.CanvasTexture {
  if (stone) return stone;
  const [c, ctx, img] = canvas(256);
  img.data.set(stonePixels());
  ctx.putImageData(img, 0, 0);
  stone = texture(c, 1);
  return stone;
}

let dot: THREE.CanvasTexture | null = null;
/** A soft round glow, for fireflies and stars. */
export function glowDot(): THREE.CanvasTexture {
  if (dot) return dot;
  const size = 64;
  const [c, ctx] = canvas(size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  dot = new THREE.CanvasTexture(c);
  dot.colorSpace = THREE.SRGBColorSpace;
  return dot;
}

let cloud: THREE.CanvasTexture | null = null;
/** A soft cloud puff: overlapping round blobs, lit from above and a little grey underneath. */
export function cloudPuff(): THREE.CanvasTexture {
  if (cloud) return cloud;
  const size = 128;
  const [c, ctx] = canvas(size);
  const r = rng(21);
  for (let i = 0; i < 9; i++) {
    const x = size * (0.28 + r() * 0.44);
    const y = size * (0.36 + r() * 0.3);
    const rad = size * (0.16 + r() * 0.14);
    const g = ctx.createRadialGradient(x, y - rad * 0.3, 0, x, y, rad);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  // Shade the underside.
  ctx.globalCompositeOperation = 'source-atop';
  const shade = ctx.createLinearGradient(0, size * 0.35, 0, size);
  shade.addColorStop(0, 'rgba(255,255,255,0)');
  shade.addColorStop(1, 'rgba(150,160,180,0.55)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, size, size);
  cloud = new THREE.CanvasTexture(c);
  cloud.colorSpace = THREE.SRGBColorSpace;
  return cloud;
}

const stripeCache = new Map<string, THREE.CanvasTexture>();
/** Broad stripes of two colours, for awnings. */
export function stripes(a: string, b: string): THREE.CanvasTexture {
  const key = `${a}|${b}`;
  const hit = stripeCache.get(key);
  if (hit) return hit;
  const size = 64;
  const [c, ctx] = canvas(size);
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = i % 2 ? b : a;
    ctx.fillRect((i * size) / 6, 0, size / 6 + 1, size);
  }
  const t = texture(c, 1);
  stripeCache.set(key, t);
  return t;
}

let fade: THREE.CanvasTexture | null = null;
/** An alpha map that is solid at the bottom and fades to nothing at the top (on a cylinder's uvs). */
export function fadeUp(): THREE.CanvasTexture {
  if (fade) return fade;
  const [c, ctx] = canvas(64);
  const g = ctx.createLinearGradient(0, 64, 0, 0);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.35, '#7a7a7a');
  g.addColorStop(1, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  fade = new THREE.CanvasTexture(c);
  return fade;
}

function leafShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  len: number,
  wid: number,
  angle: number,
  fill: string,
  rib: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(wid, len * 0.25, wid * 0.9, len * 0.7, 0, len);
  ctx.bezierCurveTo(-wid * 0.9, len * 0.7, -wid, len * 0.25, 0, 0);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = rib;
  ctx.lineWidth = Math.max(1, wid * 0.08);
  ctx.beginPath();
  ctx.moveTo(0, len * 0.05);
  ctx.lineTo(0, len * 0.9);
  ctx.stroke();
  ctx.restore();
}

let leaves: THREE.CanvasTexture | null = null;
/** A cluster of broad leaves on a see-through ground, for the cards that make a tree's crown. */
export function leafCluster(): THREE.CanvasTexture {
  if (leaves) return leaves;
  const size = 256;
  const [c, ctx] = canvas(size);
  const r = rng(61);
  const greens = ['#3f6b2c', '#4d7d34', '#5c8f3c', '#6b9c44', '#7caa4e', '#46722f'];
  // Twigs first, then leaves over them, darker ones underneath, lighter ones on top.
  ctx.strokeStyle = '#4a3a28';
  ctx.lineWidth = 3;
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.moveTo(size / 2, size * 0.95);
    ctx.quadraticCurveTo(size * (0.2 + r() * 0.6), size * 0.6, size * (0.1 + r() * 0.8), size * (0.1 + r() * 0.4));
    ctx.stroke();
  }
  for (let i = 0; i < 46; i++) {
    const k = i / 46;
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * size * 0.36;
    const len = size * (0.13 + r() * 0.07);
    const fill = greens[Math.min(greens.length - 1, Math.floor(k * 4 + r() * 2.5))];
    leafShape(
      ctx,
      size / 2 + Math.cos(a) * d,
      size / 2 + Math.sin(a) * d,
      len,
      len * 0.42,
      a + Math.PI / 2 + (r() - 0.5),
      fill,
      'rgba(30,50,20,0.5)',
    );
  }
  leaves = new THREE.CanvasTexture(c);
  leaves.colorSpace = THREE.SRGBColorSpace;
  leaves.anisotropy = 4;
  return leaves;
}

let needles: THREE.CanvasTexture | null = null;
/** A spray of pine needles along a twig (the twig runs down the middle, top to bottom). */
export function needleSpray(): THREE.CanvasTexture {
  if (needles) return needles;
  const size = 256;
  const [c, ctx] = canvas(size);
  const r = rng(73);
  ctx.lineCap = 'round';
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 70; i++) {
      const y = size * (0.04 + (i / 70) * 0.92);
      const w = size * 0.42 * Math.sin((i / 70) * Math.PI * 0.9 + 0.15);
      for (const side of [-1, 1]) {
        ctx.strokeStyle = pass ? ['#3d6a3a', '#4b7a44', '#355f33'][Math.floor(r() * 3)] : '#22401f';
        ctx.lineWidth = pass ? 2.2 : 3;
        ctx.beginPath();
        ctx.moveTo(size / 2, y);
        ctx.lineTo(size / 2 + side * w * (0.7 + r() * 0.3), y - size * (0.05 + r() * 0.05));
        ctx.stroke();
      }
    }
  }
  ctx.strokeStyle = '#4a3a28';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(size / 2, size);
  ctx.lineTo(size / 2, 0);
  ctx.stroke();
  needles = new THREE.CanvasTexture(c);
  needles.colorSpace = THREE.SRGBColorSpace;
  needles.anisotropy = 4;
  return needles;
}
