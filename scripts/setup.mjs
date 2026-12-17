// First-time setup for running your own island: `npm run setup`.
// Creates .env from .env.example with a random ADMIN_TOKEN and no API key (the free mock brain).
// It never opens an existing .env.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIN_NODE_MAJOR = 20;

function nextSteps(log, tokenHint) {
  log('');
  log('Next steps:');
  log('  1. npm run dev                       (server on :8787, website on :5173)');
  log('  2. Open http://localhost:5173        to see the island.');
  log(`  3. Open http://localhost:5173/admin.html for the keeper's desk. ${tokenHint}`);
  log('');
  log('It runs on a free mock brain. To give it a real mind, set ANTHROPIC_API_KEY in .env,');
  log('then follow "First live run" in the README (it starts with a $1 wallet).');
}

/** Returns an exit code. `dir` is the repo root, `nodeVersion` like "20.11.0". */
export function setup({ dir, nodeVersion = process.versions.node, log = console.log } = {}) {
  const major = Number.parseInt(String(nodeVersion).split('.')[0], 10);
  let minMajor = MIN_NODE_MAJOR;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const m = /(\d+)/.exec(pkg.engines?.node ?? '');
    if (m) minMajor = Number.parseInt(m[1], 10);
  } catch {
    // no readable package.json: fall back to the default
  }
  if (!(major >= minMajor)) {
    log(`Node ${minMajor} or newer is needed; you have ${nodeVersion}. Please upgrade Node and try again.`);
    return 1;
  }

  const envPath = join(dir, '.env');
  if (existsSync(envPath)) {
    log('You already have a .env; setup leaves it alone.');
    nextSteps(log, 'The token is ADMIN_TOKEN in your .env.');
    return 0;
  }

  const examplePath = join(dir, '.env.example');
  if (!existsSync(examplePath)) {
    log('.env.example is missing, so there is nothing to copy. Run this from the repository root.');
    return 1;
  }

  const token = randomBytes(32).toString('hex');
  let text = readFileSync(examplePath, 'utf8')
    // No API key, so the free mock brain runs: comment out any key the example sets.
    .replace(/^([ \t]*)(ANTHROPIC_API_KEY[ \t]*=.*)$/gm, '$1# $2');
  const tokenLine = /^[ \t]*#?[ \t]*ADMIN_TOKEN[ \t]*=.*$/m;
  text = tokenLine.test(text) ? text.replace(tokenLine, `ADMIN_TOKEN=${token}`) : `${text.replace(/\n*$/, '\n')}ADMIN_TOKEN=${token}\n`;
  writeFileSync(envPath, text, { mode: 0o600, flag: 'wx' });

  log('Created .env (mock brain, no API key, a random ADMIN_TOKEN).');
  nextSteps(log, 'The token is ADMIN_TOKEN in .env.');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = setup({ dir: resolve(fileURLToPath(import.meta.url), '..', '..') });
}
