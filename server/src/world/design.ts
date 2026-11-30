// Validation for the being's own 3D designs: a small, bounded language of shapes, sizes and materials.
import { DESIGN_MATERIALS, DESIGN_SHAPES, type Design, type DesignPart, type Vec3 } from '../../../shared/types.js';

export interface DesignLimits {
  maxParts: number;
  /** Parts must stay within ±extent meters of the center on x and z. */
  extent: number;
  maxHeight: number;
  maxPartSize: number;
}

/** Things built at a place, beside its landmark. */
export const STRUCTURE_LIMITS: DesignLimits = { maxParts: 24, extent: 2.5, maxHeight: 6, maxPartSize: 4 };
/** The centerpiece of a place the being founds. */
export const LANDMARK_LIMITS: DesignLimits = { maxParts: 40, extent: 6, maxHeight: 14, maxPartSize: 10 };

const HEX = /^#[0-9a-fA-F]{6}$/;
const r2 = (n: number) => Math.round(n * 100) / 100;

function vec(v: unknown, what: string): Vec3 | string {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === 'number' && Number.isFinite(n)))
    return `${what} must be three numbers`;
  return [r2(v[0]), r2(v[1]), r2(v[2])];
}

/** Returns the cleaned design, or an error the being can act on. */
export function validateDesign(input: unknown, limits: DesignLimits): { ok: true; design: Design } | { ok: false; error: string } {
  const parts = (input as { parts?: unknown })?.parts ?? input;
  if (!Array.isArray(parts) || parts.length === 0) return { ok: false, error: 'a design needs at least one part' };
  if (parts.length > limits.maxParts) return { ok: false, error: `at most ${limits.maxParts} parts` };
  const out: DesignPart[] = [];
  for (const [i, raw] of parts.entries()) {
    const p = raw as Record<string, unknown>;
    const where = `part ${i + 1}`;
    if (!(DESIGN_SHAPES as readonly string[]).includes(String(p.shape)))
      return { ok: false, error: `${where}: shape must be one of ${DESIGN_SHAPES.join(', ')}` };
    if (!(DESIGN_MATERIALS as readonly string[]).includes(String(p.material ?? 'matte')))
      return { ok: false, error: `${where}: material must be one of ${DESIGN_MATERIALS.join(', ')}` };
    if (!HEX.test(String(p.color))) return { ok: false, error: `${where}: color must look like #a1b2c3` };
    const at = vec(p.at, `${where} at`);
    const size = vec(p.size, `${where} size`);
    const rot = p.rot === undefined ? ([0, 0, 0] as Vec3) : vec(p.rot, `${where} rot`);
    if (typeof at === 'string') return { ok: false, error: at };
    if (typeof size === 'string') return { ok: false, error: size };
    if (typeof rot === 'string') return { ok: false, error: rot };
    if (size.some((s) => s < 0.05 || s > limits.maxPartSize))
      return { ok: false, error: `${where}: each size must be 0.05 to ${limits.maxPartSize} m` };
    const reach = Math.max(size[0], size[2]) / 2;
    if (Math.abs(at[0]) + reach > limits.extent + 0.01 || Math.abs(at[2]) + reach > limits.extent + 0.01) {
      return { ok: false, error: `${where}: must stay within ${limits.extent} m of the center` };
    }
    if (at[1] - size[1] / 2 < -0.5 || at[1] + size[1] / 2 > limits.maxHeight + 0.01)
      return { ok: false, error: `${where}: must stay between the ground and ${limits.maxHeight} m up` };
    out.push({
      shape: p.shape as DesignPart['shape'],
      at,
      size,
      rot: rot.map((d) => ((d % 360) + 360) % 360) as Vec3,
      color: String(p.color).toLowerCase(),
      material: (p.material ?? 'matte') as DesignPart['material'],
    });
  }
  return { ok: true, design: { parts: out } };
}

/** JSON schema for a design's parts, shared by the build and found tools. */
export function partsSchema(limits: DesignLimits) {
  const v3 = (d: string) => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: d });
  return {
    type: 'array',
    maxItems: limits.maxParts,
    description: `Up to ${limits.maxParts} parts. Meters; y is height above ground. Stay within ±${limits.extent} m on x/z and below ${limits.maxHeight} m.`,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['shape', 'at', 'size', 'color', 'material'],
      properties: {
        shape: {
          type: 'string',
          enum: [...DESIGN_SHAPES],
          description:
            'Every shape fills its size box. dome = half sphere sitting on its flat side; torus = flat ring lying on the ground (size y is its thickness; rot [90,0,0] stands it up); arch = half ring standing upright (size z is its depth); pyramid = 4-sided; capsule = rounded pill.',
        },
        at: v3('[x, y, z] center of the part'),
        size: v3(`[width, height, depth], each 0.05 to ${limits.maxPartSize}`),
        rot: v3('[x, y, z] rotation in degrees (optional)'),
        color: { type: 'string', description: '#rrggbb' },
        material: { type: 'string', enum: [...DESIGN_MATERIALS] },
      },
    },
  };
}
