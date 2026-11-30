// deploy/pull-backups.sh runs an optional local hook after a pull that brought new copies (#128).
// The real script runs with a fake rsync on PATH that "pulls" from a local folder.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve(__dirname, '../deploy/pull-backups.sh');

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'pull-'));
  const server = join(root, 'server');
  const dest = join(root, 'dest');
  const bin = join(root, 'bin');
  for (const d of [server, dest, bin]) mkdirSync(d);
  // Copies every world-*.db from the fake server into the last argument (the destination).
  writeFileSync(
    join(bin, 'rsync'),
    `#!/usr/bin/env bash\nfor a; do last="$a"; done\ncp -n "${server}"/world-*.db "$last" 2>/dev/null; exit 0\n`,
  );
  chmodSync(join(bin, 'rsync'), 0o755);
  const run = () =>
    execFileSync('bash', [SCRIPT, 'hamlet@example', dest], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
  const hook = (body: string) => {
    writeFileSync(join(dest, 'post-pull.sh'), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dest, 'post-pull.sh'), 0o755);
  };
  const backup = (name: string) => writeFileSync(join(server, name), 'x');
  const log = () => readFileSync(join(dest, 'pull.log'), 'utf8');
  return { dest, run, hook, backup, log };
}

describe('pull-backups.sh post-pull hook', () => {
  it('runs the hook only after a pull that brought new copies', () => {
    const t = setup();
    t.hook(`echo ran >> "${t.dest}/hook-ran"`);
    t.backup('world-2026-11-29_12-17-02.db');
    t.run();
    expect(readFileSync(join(t.dest, 'hook-ran'), 'utf8')).toBe('ran\n');
    expect(t.log()).toContain('post-pull hook ok');
    t.run(); // nothing new: no second run
    expect(readFileSync(join(t.dest, 'hook-ran'), 'utf8')).toBe('ran\n');
  });

  it('logs a failing hook without failing the pull', () => {
    const t = setup();
    t.hook('exit 3');
    t.backup('world-2026-11-29_12-17-02.db');
    expect(t.run()).toContain('ok: 1 new');
    expect(t.log()).toContain('post-pull hook FAILED (exit 3)');
  });

  it('does nothing without an executable hook', () => {
    const t = setup();
    writeFileSync(join(t.dest, 'post-pull.sh'), 'echo should-not-run > hook-ran\n'); // not executable
    t.backup('world-2026-11-29_12-17-02.db');
    t.run();
    expect(existsSync(join(t.dest, 'hook-ran'))).toBe(false);
    expect(t.log()).not.toContain('post-pull hook');
  });
});
