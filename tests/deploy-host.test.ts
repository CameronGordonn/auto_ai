// The server's address stays out of the repo (#329): deploy.sh and rollback.sh take it from DEPLOY_HOST or from that
// one line of .env, and stop with a clear message when neither is set. Each case runs in its own temporary folder.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const HOST_SH = resolve('deploy/host.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function host(dotenv: string | null, fromEnv?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-host-'));
  dirs.push(dir);
  if (dotenv !== null) writeFileSync(join(dir, '.env'), dotenv);
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  if (fromEnv !== undefined) env.DEPLOY_HOST = fromEnv;
  return spawnSync('bash', ['-c', `set -euo pipefail; source "${HOST_SH}"; echo "host=$HOST"; echo "secret=\${ANTHROPIC_API_KEY:-}"`], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
}

describe('deploy/host.sh', () => {
  it('reads only the DEPLOY_HOST line of .env, without quotes, spaces or a Windows line end', () => {
    const r = host('ANTHROPIC_API_KEY=sk-ant-test-NOT-REAL\nDEPLOY_HOST="me@203.0.113.9" \r\nPORT=8787\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('host=me@203.0.113.9\n');
    expect(r.stdout).toContain('secret=\n'); // nothing else in .env reaches the script
  });

  it('prefers DEPLOY_HOST from the environment', () => {
    expect(host('DEPLOY_HOST=me@203.0.113.9\n', 'you@198.51.100.7').stdout).toContain('host=you@198.51.100.7\n');
  });

  it('stops with a clear message when it is set nowhere', () => {
    for (const r of [host(null), host('PORT=8787\n'), host('DEPLOY_HOST=\n')]) {
      expect(r.status).toBe(1);
      expect(r.stdout).not.toContain('host=');
      expect(r.stderr).toContain('add a line DEPLOY_HOST=user@address to .env');
    }
  });

  it('both scripts use it, and no server address is written in them', () => {
    for (const f of ['deploy/deploy.sh', 'deploy/rollback.sh']) {
      const s = readFileSync(f, 'utf8');
      expect(s, f).toContain('source deploy/host.sh');
      expect(s, f).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
    }
  });
});
