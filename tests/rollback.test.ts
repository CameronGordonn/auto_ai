// deploy/rollback.sh and deploy/keep-image.sh (#194), run for real against a fake server: ssh runs the command
// locally, docker keeps its tags in a folder, and curl reports whichever image is tagged latest.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROLLBACK = resolve(__dirname, '../deploy/rollback.sh');
const KEEP = resolve(__dirname, '../deploy/keep-image.sh');
const DEPLOY = resolve(__dirname, '../deploy/deploy.sh');
const REPO = resolve(__dirname, '..');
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
if [ -f "${state}/fail" ] && [[ "$*" == *"$(cat "${state}/fail")"* ]]; then echo "Error: boom" >&2; exit 1; fi
if [[ "$*" == "compose cp hamlet:/app/data/world.db-"* ]]; then
  if [ -f "${state}/walerr" ]; then cat "${state}/walerr" >&2; else echo "Error: Could not find the file \${4%% *} in container" >&2; fi
  exit 1
fi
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
  /** deploy.sh from the repo, uploading its committed code into the fake server's home. */
  const deployNow = () => spawnSync('bash', [DEPLOY], { env, cwd: REPO, encoding: 'utf8' });
  const calls = () => readFileSync(join(state, 'calls'), 'utf8').trim().split('\n');
  const latest = () => readFileSync(join(state, 'latest'), 'utf8');
  /** Makes the next docker command containing `part` fail. */
  const failOn = (part: string) => writeFileSync(join(state, 'fail'), part);
  /** Makes copying -wal and -shm out fail for a reason other than their absence. */
  const walUncopyable = () => writeFileSync(join(state, 'walerr'), 'Error: permission denied');
  return { rollback, keep, deployNow, calls, latest, failOn, walUncopyable, backups: join(deploy, 'backups') };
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
    // The old -wal and -shm go first, and regardless of whether chown works.
    const fixed = at(
      (c) =>
        c.includes('--user root') &&
        c.endsWith('-c rm -f /app/data/world.db-wal /app/data/world.db-shm; chown node:node /app/data/world.db'),
    );
    expect(calls.indexOf('backup')).toBeLessThan(stop);
    expect(stop).toBeLessThan(saved);
    expect(saved).toBeLessThan(copiedIn);
    expect(copiedIn).toBeLessThan(fixed);
    expect(calls.at(-1)).toBe('docker compose up -d --no-build hamlet');
    expect(r.stdout).toMatch(/the world before the restore: deploy\/backups\/world-now\.db and deploy\/backups\/pre-restore-[\d_-]+\n/);
    expect(r.stderr).toBe(''); // -wal and -shm absent after a clean stop: no warning
  });

  const restoring = (prepare: (t: ReturnType<typeof setup>) => void) => {
    const name = 'world-2026-12-01_04-17-02.db';
    const t = setup([NEW, OLD], NEW);
    writeFileSync(join(t.backups, name), 'x');
    prepare(t);
    return { t, r: t.rollback([OLD, '--restore-db', name], 'restore\n') };
  };

  it('warns when the -wal is there but cannot be copied out, and goes on', () => {
    const { r } = restoring((t) => t.walUncopyable());
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(
      /warning: \/app\/data\/world\.db-wal is there but could not be copied to deploy\/backups\/pre-restore-[\d_-]+: Error: permission denied/,
    );
  });

  it('names only the fresh backup when the world could not be copied out', () => {
    const { r } = restoring((t) => t.failOn('cp hamlet:/app/data/world.db backups/pre-restore'));
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('warning: could not copy the world');
    expect(r.stdout).toMatch(/the world before the restore: deploy\/backups\/world-now\.db\n/);
  });

  it.each([
    ['cp backups/world-2026', 'copying world-2026-12-01_04-17-02.db in'],
    ['--user root', 'removing the old -wal and -shm and giving world.db to the node user'],
  ])('when %s fails, stops, and says where the world is and what latest now points at', (part, stage) => {
    const { t, r } = restoring((u) => u.failOn(part));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`The restore stopped at: ${stage}.`);
    expect(r.stderr).toMatch(/deploy\/backups\/world-now\.db \(the fresh backup\), and its own files in deploy\/backups\/pre-restore-/);
    expect(r.stderr).toContain(`hamlet:latest now points at ${OLD} (it was ${NEW})`);
    expect(r.stderr).toContain(`'docker compose start hamlet' starts the stopped container on the image it was made from (${NEW})`);
    expect(r.stderr).toContain(`'docker compose up -d hamlet' makes a new one on hamlet:latest (${OLD})`);
    expect(t.calls()).not.toContain('docker compose up -d --no-build hamlet');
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

describe('deploy.sh', () => {
  const HEAD = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();

  it('backs up, keeps the running image, builds, trims the build cache, and checks the new version is live', () => {
    const t = setup([OLD], HEAD); // the fake site reports whatever is tagged latest: the build "made" HEAD
    const r = t.deployNow();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`live: ${HEAD}`);
    const calls = t.calls();
    const at = (c: string) => calls.findIndex((x) => x.startsWith(c));
    expect(calls[0]).toBe('backup');
    expect(at('docker compose build -q')).toBeGreaterThan(at('docker tag hamlet:latest'));
    // Every build adds to Docker's build cache, which nothing else clears (5.9 GB of a 15 GB disk by Dec 2026).
    expect(at('docker builder prune -f --max-used-space 1gb')).toBeGreaterThan(at('docker compose up -d'));
  }, 30_000);

  it('goes on when the build cache cannot be trimmed', () => {
    const t = setup([OLD], HEAD);
    t.failOn('builder prune');
    const r = t.deployNow();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`live: ${HEAD}`);
  }, 30_000);
});
