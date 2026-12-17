import { mkdtempSync, writeFileSync, readFileSync, chmodSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { setup } from '../scripts/setup.mjs';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'setup-test-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(join(d, '.env'), 0o600);
    } catch {
      /* no .env */
    }
    rmSync(d, { recursive: true, force: true });
  }
});

const EXAMPLE = '# ---- Brain ----\n# ANTHROPIC_API_KEY=sk-ant-...\nPORT=8787\n# ADMIN_TOKEN=\nOTHER=1\n';
const token = (s: string) => /^ADMIN_TOKEN=(.*)$/m.exec(s)![1];

describe('npm run setup', () => {
  it('creates .env from .env.example with a random token, mode 600, no API key', () => {
    const dir = tmp();
    writeFileSync(join(dir, '.env.example'), EXAMPLE + 'ANTHROPIC_API_KEY=sk-live\n');
    const out: string[] = [];
    expect(setup({ dir, nodeVersion: '20.1.0', log: (s: string) => out.push(s) })).toBe(0);
    const env = readFileSync(join(dir, '.env'), 'utf8');
    expect(env).toMatch(/^ADMIN_TOKEN=[0-9a-f]{64}$/m);
    expect(env).not.toMatch(/^ANTHROPIC_API_KEY=/m);
    expect(env).toContain('PORT=8787');
    expect(env).toContain('OTHER=1');
    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
    expect(out.join('\n')).toContain('npm run dev');
    expect(out.join('\n')).toContain('admin.html');
    expect(out.join('\n')).not.toMatch(/[0-9a-f]{64}/);

    const dir2 = tmp();
    writeFileSync(join(dir2, '.env.example'), EXAMPLE);
    setup({ dir: dir2, nodeVersion: '22.0.0', log: () => {} });
    expect(token(readFileSync(join(dir2, '.env'), 'utf8'))).not.toBe(token(env));
  });

  it('leaves an existing .env untouched and unread', () => {
    const dir = tmp();
    writeFileSync(join(dir, '.env.example'), EXAMPLE);
    writeFileSync(join(dir, '.env'), 'ANTHROPIC_API_KEY=secret\n');
    chmodSync(join(dir, '.env'), 0o000);
    const out: string[] = [];
    expect(setup({ dir, nodeVersion: '20.1.0', log: (s: string) => out.push(s) })).toBe(0);
    expect(out.join('\n')).toContain('You already have a .env; setup leaves it alone.');
    chmodSync(join(dir, '.env'), 0o600);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('ANTHROPIC_API_KEY=secret\n');
  });

  it('refuses an old Node version and writes nothing', () => {
    const dir = tmp();
    writeFileSync(join(dir, '.env.example'), EXAMPLE);
    const out: string[] = [];
    expect(setup({ dir, nodeVersion: '18.19.0', log: (s: string) => out.push(s) })).toBe(1);
    expect(out.join('\n')).toMatch(/Node 20 or newer/);
    expect(existsSync(join(dir, '.env'))).toBe(false);
  });

  it('reads the minimum Node major from package.json engines when present', () => {
    const dir = tmp();
    writeFileSync(join(dir, '.env.example'), EXAMPLE);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ engines: { node: '>=22' } }));
    expect(setup({ dir, nodeVersion: '20.5.0', log: () => {} })).toBe(1);
    expect(setup({ dir, nodeVersion: '22.1.0', log: () => {} })).toBe(0);
  });
});
