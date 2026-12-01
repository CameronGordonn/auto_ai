// A small checker for tool arguments against the tools' JSON schemas. It covers exactly the keywords the tool
// schemas use (tests/evals.test.ts fails if a schema starts using one it doesn't know), so it needs no dependency.
// It answers "would the model's call have passed the schema?", which is separate from whether the handler accepted it.

/** Every keyword the checker understands. `description` is documentation only. */
export const SUPPORTED_KEYWORDS = new Set([
  'type',
  'description',
  'properties',
  'required',
  'additionalProperties',
  'enum',
  'items',
  'minItems',
  'maxItems',
]);

type Schema = Record<string, unknown>;

const typeOf = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' && Number.isInteger(v) ? 'integer' : typeof v;

function matchesType(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  if (t === 'number') return actual === 'number' || actual === 'integer';
  return actual === t;
}

/** Problems with `value` against `schema`, as readable paths ("form.core.size: expected number"). Empty means valid. */
export function schemaErrors(schema: Schema, value: unknown, path = ''): string[] {
  const at = path || '(input)';
  const errs: string[] = [];
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? (schema.type as string[]) : [String(schema.type)];
  if (types.length && !types.some((t) => matchesType(value, t))) return [`${at}: expected ${types.join(' or ')}, got ${typeOf(value)}`];
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => e === value))
    errs.push(`${at}: ${JSON.stringify(value)} is not one of the allowed values`);

  if (typeOf(value) === 'object') {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const k of (schema.required ?? []) as string[]) if (!(k in obj)) errs.push(`${path ? `${path}.` : ''}${k}: required`);
    for (const [k, v] of Object.entries(obj)) {
      const sub = `${path ? `${path}.` : ''}${k}`;
      if (props[k]) errs.push(...schemaErrors(props[k], v, sub));
      else if (schema.additionalProperties === false) errs.push(`${sub}: not allowed`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object')
        errs.push(...schemaErrors(schema.additionalProperties as Schema, v, sub));
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) errs.push(`${at}: at least ${schema.minItems} items`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errs.push(`${at}: at most ${schema.maxItems} items`);
    if (schema.items && typeof schema.items === 'object')
      value.forEach((item, i) => errs.push(...schemaErrors(schema.items as Schema, item, `${path}[${i}]`)));
  }
  return errs;
}

/** Keywords a schema uses that the checker doesn't understand (so a new one can't be silently ignored). */
export function unsupportedKeywords(schema: unknown): string[] {
  const found = new Set<string>();
  const walk = (s: unknown) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return;
    for (const [k, v] of Object.entries(s)) {
      if (!SUPPORTED_KEYWORDS.has(k)) found.add(k);
      if (k === 'properties') for (const p of Object.values(v as Record<string, unknown>)) walk(p);
      else if (k === 'items' || k === 'additionalProperties') walk(v);
    }
  };
  walk(schema);
  return [...found];
}
