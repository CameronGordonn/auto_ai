// deploy/rollback.sh and deploy/keep-image.sh (#194), run for real against a fake server: ssh runs the command
// locally, docker keeps its tags in a folder, and curl reports whichever image is tagged latest.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROLLBACK = resolve(__dirname, '../deploy/rollback.sh');
const KEEP = resolve(__dirname, '../deploy/keep-image.sh');
const NEW = 'bbbbbbbbbbbb';
const OLD = 'aaaaaaaaaaaa';
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** `backup`: what the server's backup.sh does: succeed, exit 1, or exit 0 without writing a backup. */
function setup(tags: string[], running: string, backup: 'ok' | 'fails' | 'silent' = 'ok') {
  const root = mkdtempSync(join(tmpdir(), 'rollback-'));
  roots.push(root);
  const bin = join(root, 'bin');
  const state = join(root, 'state');
  const deploy = join(root, 'home', 'auto_ai', 'deploy');
  for (const d of [bin, state, join(deploy, 'backups')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(state, 'tags'), ['latest', ...tags].join('\n') + '\n'); // newest first, as docker lists them
  writeFileSync(join(state, 'latest'), running);
  writeFileSync(join(state, 'calls'), '');
  const tool = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  tool('ssh', 'shift 3; exec bash -c "$*"'); // ssh -o BatchMode=yes HOST 'command'
  tool('sleep', 'exit 0');
  tool('curl', `printf '{"version":"%s"}' "$(cat "${state}/latest")"`);
  tool(
    'docker',
    `echo "docker $*" >> "${state}/calls"
case "$1" in
  image) printf 'PATH=/usr/bin\\nGIT_COMMIT=%s\\n' "$(cat "${state}/latest")" ;;
  images) cat "${state}/tags" ;;
  tag) [ "$3" = hamlet:latest ] && echo -n "\${2#hamlet:}" > "${state}/latest" ;;
esac
exit 0`,
  );
  const said = {
    ok: 'echo "[backup] wrote /app/backups/world-now.db"',
    fails: 'echo "service hamlet is not running" >&2; exit 1',
    silent: 'exit 0',
  };
  writeFileSync(join(deploy, 'backup.sh'), `#!/usr/bin/env bash\necho backup >> "${state}/calls"\n${said[backup]}\n`);
  chmodSync(join(deploy, 'backup.sh'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: join(root, 'home'), DEPLOY_HOST: 'h', DEPLOY_SITE: 'https://x' };
  const rollback = (args: string[], input = '') => spawnSync('bash', [ROLLBACK, ...args], { env, input, encoding: 'utf8' });
  const keep = (args: string[] = []) => execFileSync('bash', [KEEP, ...args], { env, encoding: 'utf8' });
  const calls = () => readFileSync(join(state, 'calls'), 'utf8').trim().split('\n');
  const latest = () => readFileSync(join(state, 'latest'), 'utf8');
  return { rollback, keep, calls, latest, backups: join(deploy, 'backups') };
}

describe('keep-image.sh', () => {
  it('tags the running image with its commit, and keeps it and the newest 2 others', () => {
    const t = setup(['555555555555', '444444444444', '333333333333', '222222222222', '111111111111'], NEW);
    expect(t.keep()).toContain(`kept hamlet:${NEW}`);
    expect(t.calls()).toContain(`docker tag hamlet:latest hamlet:${NEW}`);
    expect(t.calls().filter((c) => c.startsWith('docker rmi'))).toEqual([
      'docker rmi hamlet:333333333333',
      'docker rmi hamlet:222222222222',
      'docker rmi hamlet:111111111111',
    ]);
  });

  it('never prunes the running image, even when a rollback made it the oldest', () => {
    const t = setup(['555555555555', '444444444444', '333333333333', '222222222222', '111111111111'], '111111111111');
    t.keep();
    const removed = t.calls().filter((c) => c.startsWith('docker rmi'));
    expect(removed).toEqual(['docker rmi hamlet:333333333333', 'docker rmi hamlet:222222222222']);
  });

  it('prunes nothing with --no-prune, and keeps nothing from an image of unknown commit', () => {
    const t = setup(['555555555555', '444444444444', '333333333333', '222222222222'], 'unknown');
    expect(t.keep(['--no-prune'])).toContain('no running image with a known commit');
    expect(t.calls().some((c) => c.startsWith('docker tag') || c.startsWith('docker rmi'))).toBe(false);
  });
});

describe('rollback.sh', () => {
  it('without a commit, goes back to the newest kept image that is not running, and checks its version', () => {
    const t = setup([NEW, OLD], NEW);
    const r = t.rollback([]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`live: ${OLD}`);
    const calls = t.calls();
    // The bad image stays kept (so it can be rolled forward), then the old one becomes latest and restarts.
    expect(calls.indexOf(`docker tag hamlet:latest hamlet:${NEW}`)).toBeLessThan(calls.indexOf(`docker tag hamlet:${OLD} hamlet:latest`));
    expect(calls).toContain('docker compose up -d --no-build hamlet');
    expect(calls.some((c) => c.startsWith('docker rmi') || c.includes('compose stop') || c === 'backup')).toBe(false);
    expect(t.latest()).toBe(OLD);
  });

  it('takes a commit prefix, and refuses one it did not keep', () => {
    const t = setup([NEW, OLD], NEW);
    expect(t.rollback(['aaaaaaa']).stdout).toContain(`live: ${OLD}`);
    const u = setup([NEW, OLD], NEW);
    const r = u.rollback(['cccccccc']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('No kept image for cccccccc');
    expect(u.calls().some((c) => c.startsWith('docker tag'))).toBe(false);
  });

  it('restores a backup only after the keeper types restore, backing up the world as it is first', () => {
    const name = 'world-2026-12-01_04-17-02.db';
    const t = setup([NEW, OLD], NEW);
    writeFileSync(join(t.backups, name), 'x');
    for (const answer of ['yes\n', '']) {
      const no = t.rollback(['--restore-db', name], answer); // '' is the end of input: no answer at all
      expect(no.status).toBe(1);
      expect(no.stdout).toContain('Stopped; nothing changed.');
    }
    expect(t.calls().some((c) => c.startsWith('docker tag') || c.includes('compose') || c === 'backup')).toBe(false);

    const r = t.rollback(['--restore-db', `deploy/backups/${name}`], 'restore\n');
    expect(r.status).toBe(0);
    const calls = t.calls();
    const at = (f: (c: string) => boolean) => calls.findIndex(f);
    const stop = at((c) => c === 'docker compose stop hamlet');
    const saved = at((c) => /^docker compose cp hamlet:\/app\/data\/world\.db backups\/pre-restore-[\d_-]+\/world\.db$/.test(c));
    const copiedIn = at((c) => c === `docker compose cp backups/${name} hamlet:/app/data/world.db`);
    const fixed = at(
      (c) =>
        c.includes('--user root') &&
        c.includes('chown node:node /app/data/world.db && rm -f /app/data/world.db-wal /app/data/world.db-shm'),
    );
    expect(calls.indexOf('backup')).toBeLessThan(stop);
    expect(stop).toBeLessThan(saved);
    expect(saved).toBeLessThan(copiedIn);
    expect(copiedIn).toBeLessThan(fixed);
    expect(calls.at(-1)).toBe('docker compose up -d --no-build hamlet');
    expect(r.stdout).toMatch(/the world before the restore: deploy\/backups\/pre-restore-/);
  });

  it.each(['fails', 'silent'] as const)('touches nothing when the backup of now %s', (backup) => {
    const name = 'world-2026-12-01_04-17-02.db';
    const t = setup([NEW, OLD], NEW, backup);
    writeFileSync(join(t.backups, name), 'x');
    const r = t.rollback(['--restore-db', name], 'restore\n');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('backup of the world as it is now failed, so nothing was changed');
    expect(t.calls()).toContain('backup');
    expect(t.calls().some((c) => c.startsWith('docker tag') || c.includes('compose'))).toBe(false);
    expect(t.latest()).toBe(NEW);
  });

  it('refuses a backup that is not on the server, or not a backup name', () => {
    const t = setup([NEW, OLD], NEW);
    expect(t.rollback(['--restore-db', 'world-2020-01-01_00-00-00.db']).stderr).toContain('No backup');
    expect(t.rollback(['--restore-db', '/etc/passwd']).status).toBe(2);
    expect(t.calls().some((c) => c.startsWith('docker tag') || c.includes('compose'))).toBe(false);
  });
});
