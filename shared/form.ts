// Body-spec validation. Any spec that passes `validateBodySpec` must render.
import {
  APPENDAGE_KINDS,
  CORE_SHAPES,
  GLOW_PATTERNS,
  LOCOMOTIONS,
  MATERIALS,
  PLACEMENTS,
  type BodySpec,
} from './types.js';

export const MAX_APPENDAGE_GROUPS = 6;

/** Placeholder form used before the being has chosen its own (a plain glowing seed). */
export const SEED_FORM: BodySpec = {
  core: { shape: 'sphere', size: 0.5, segments: 1, segmentTaper: 1 },
  palette: { primary: '#d8d2c4', secondary: '#9c9484', glow: '#fff3c4' },
  material: 'matte',
  appendages: [],
  eyes: { count: 0, size: 0.1 },
  glowPattern: 'pulse',
  locomotion: 'float',
  voice: 'a faint hum',
};

const HEX = /^#[0-9a-fA-F]{6}$/;

export type ValidationResult = { ok: true; spec: BodySpec } | { ok: false; errors: string[] };

function inRange(n: unknown, lo: number, hi: number): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
}

function oneOf<T extends string>(v: unknown, opts: readonly T[]): v is T {
  return typeof v === 'string' && (opts as readonly string[]).includes(v);
}

export function validateBodySpec(input: unknown): ValidationResult {
  const errors: string[] = [];
  const s = input as Partial<BodySpec> | null;
  if (!s || typeof s !== 'object') return { ok: false, errors: ['spec must be an object'] };

  const c = s.core;
  if (!c || typeof c !== 'object') errors.push('core is required');
  else {
    if (!oneOf(c.shape, CORE_SHAPES)) errors.push(`core.shape must be one of ${CORE_SHAPES.join(', ')}`);
    if (!inRange(c.size, 0.3, 2)) errors.push('core.size must be 0.3..2');
    if (!Number.isInteger(c.segments) || !inRange(c.segments, 1, 6)) errors.push('core.segments must be an integer 1..6');
    if (!inRange(c.segmentTaper, 0.5, 1.2)) errors.push('core.segmentTaper must be 0.5..1.2');
  }

  const p = s.palette;
  if (!p || typeof p !== 'object') errors.push('palette is required');
  else for (const k of ['primary', 'secondary', 'glow'] as const) {
    if (typeof p[k] !== 'string' || !HEX.test(p[k])) errors.push(`palette.${k} must be #rrggbb`);
  }

  if (!oneOf(s.material, MATERIALS)) errors.push(`material must be one of ${MATERIALS.join(', ')}`);

  if (!Array.isArray(s.appendages)) errors.push('appendages must be an array');
  else {
    if (s.appendages.length > MAX_APPENDAGE_GROUPS) errors.push(`at most ${MAX_APPENDAGE_GROUPS} appendage groups`);
    s.appendages.forEach((a, i) => {
      if (!a || typeof a !== 'object') return errors.push(`appendages[${i}] must be an object`);
      if (!oneOf(a.kind, APPENDAGE_KINDS)) errors.push(`appendages[${i}].kind must be one of ${APPENDAGE_KINDS.join(', ')}`);
      if (!Number.isInteger(a.count) || !inRange(a.count, 1, 8)) errors.push(`appendages[${i}].count must be an integer 1..8`);
      if (!inRange(a.length, 0.1, 2)) errors.push(`appendages[${i}].length must be 0.1..2`);
      if (!oneOf(a.placement, PLACEMENTS)) errors.push(`appendages[${i}].placement must be one of ${PLACEMENTS.join(', ')}`);
    });
  }

  const e = s.eyes;
  if (!e || typeof e !== 'object') errors.push('eyes is required');
  else {
    if (!Number.isInteger(e.count) || !inRange(e.count, 0, 8)) errors.push('eyes.count must be an integer 0..8');
    if (!inRange(e.size, 0.05, 0.4)) errors.push('eyes.size must be 0.05..0.4');
  }

  if (!oneOf(s.glowPattern, GLOW_PATTERNS)) errors.push(`glowPattern must be one of ${GLOW_PATTERNS.join(', ')}`);
  if (!oneOf(s.locomotion, LOCOMOTIONS)) errors.push(`locomotion must be one of ${LOCOMOTIONS.join(', ')}`);
  if (typeof s.voice !== 'string' || s.voice.length < 1 || s.voice.length > 120) errors.push('voice must be 1..120 chars');

  if (errors.length) return { ok: false, errors };
  // Return a clean copy containing only known fields.
  const v = s as BodySpec;
  return {
    ok: true,
    spec: {
      core: { shape: v.core.shape, size: v.core.size, segments: v.core.segments, segmentTaper: v.core.segmentTaper },
      palette: { primary: v.palette.primary, secondary: v.palette.secondary, glow: v.palette.glow },
      material: v.material,
      appendages: v.appendages.map((a) => ({ kind: a.kind, count: a.count, length: a.length, placement: a.placement })),
      eyes: { count: v.eyes.count, size: v.eyes.size },
      glowPattern: v.glowPattern,
      locomotion: v.locomotion,
      voice: v.voice,
    },
  };
}

/** JSON Schema for the body spec, used for LLM structured output / tool input. */
export const BODY_SPEC_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['core', 'palette', 'material', 'appendages', 'eyes', 'glowPattern', 'locomotion', 'voice'],
  properties: {
    core: {
      type: 'object',
      additionalProperties: false,
      required: ['shape', 'size', 'segments', 'segmentTaper'],
      properties: {
        shape: { type: 'string', enum: [...CORE_SHAPES] },
        size: { type: 'number', description: '0.3 to 2' },
        segments: { type: 'integer', description: '1 to 6 chained body segments' },
        segmentTaper: { type: 'number', description: '0.5 to 1.2; each segment is scaled by this relative to the previous' },
      },
    },
    palette: {
      type: 'object',
      additionalProperties: false,
      required: ['primary', 'secondary', 'glow'],
      properties: {
        primary: { type: 'string', description: '#rrggbb' },
        secondary: { type: 'string', description: '#rrggbb' },
        glow: { type: 'string', description: '#rrggbb' },
      },
    },
    material: { type: 'string', enum: [...MATERIALS] },
    appendages: {
      type: 'array',
      description: `0 to ${MAX_APPENDAGE_GROUPS} groups`,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'count', 'length', 'placement'],
        properties: {
          kind: { type: 'string', enum: [...APPENDAGE_KINDS] },
          count: { type: 'integer', description: '1 to 8' },
          length: { type: 'number', description: '0.1 to 2, relative to core size' },
          placement: { type: 'string', enum: [...PLACEMENTS] },
        },
      },
    },
    eyes: {
      type: 'object',
      additionalProperties: false,
      required: ['count', 'size'],
      properties: {
        count: { type: 'integer', description: '0 to 8' },
        size: { type: 'number', description: '0.05 to 0.4' },
      },
    },
    glowPattern: { type: 'string', enum: [...GLOW_PATTERNS] },
    locomotion: { type: 'string', enum: [...LOCOMOTIONS] },
    voice: { type: 'string', description: 'short description of how you sound, max 120 chars' },
  },
} as const;
