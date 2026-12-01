// The API key for live evals, and nothing else. `.env` is parsed (never loaded into process.env), so none of the
// keeper's other settings (ritual auto-approval, cost logging, prices…) can reach an eval island: live and mock islands
// are configured the same way.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'dotenv';

/** Checked in this order: a key of its own first, then Murmel's. */
export const KEY_NAMES = ['EVAL_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY'] as const;

export interface FoundKey {
  name: (typeof KEY_NAMES)[number];
  /** Where it came from, for the log: the shell environment or the .env file. */
  from: 'environment' | '.env';
  key: string;
}

/** The first key set, in the environment or else in the .env text. Only the two key names are ever read. */
export function findApiKey(env: Record<string, string | undefined>, dotenvText: string | null): FoundKey | null {
  const file = dotenvText === null ? {} : parse(dotenvText);
  for (const name of KEY_NAMES) {
    const fromEnv = env[name]?.trim();
    if (fromEnv) return { name, from: 'environment', key: fromEnv };
    const fromFile = file[name]?.trim();
    if (fromFile) return { name, from: '.env', key: fromFile };
  }
  return null;
}

/** The text of `.env` in the working directory, or null if there is none. */
export function readDotenv(dir = process.cwd()): string | null {
  const path = join(dir, '.env');
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}
