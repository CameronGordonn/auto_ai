// Warns the keeper before the server's disk fills (#319): Docker's build cache had quietly grown to 5.9 GB of 15 GB.
import { statfs } from 'node:fs/promises';
import type { Alerts } from './alerts.js';

const GB = 1024 ** 3;

/** Low when under 15% free or under 1.5 GB free. */
export function diskLow(free: number, total: number): boolean {
  return free < 0.15 * total || free < 1.5 * GB;
}

type StatFs = (path: string) => Promise<{ bavail: number; blocks: number; bsize: number }>;

/** Never throws. Resolves true if the disk was low. */
export async function checkDisk(path: string, alerts: Alerts, now = Date.now(), stat: StatFs = (p) => statfs(p)): Promise<boolean> {
  try {
    const s = await stat(path);
    const free = Number(s.bavail) * Number(s.bsize);
    const total = Number(s.blocks) * Number(s.bsize);
    if (!(total > 0) || !diskLow(free, total)) return false;
    const msg = `${(free / GB).toFixed(1)} GB free of ${(total / GB).toFixed(1)} GB (${Math.round((free / total) * 100)}%). Run: docker builder prune -f --max-used-space 1gb`;
    console.warn(`[disk] low: ${msg}`);
    await alerts.send(
      'disk-low',
      "The server's disk is nearly full",
      msg,
      {
        priority: 'high',
        cooldownMs: 24 * 3600_000,
      },
      now,
    );
    return true;
  } catch (e) {
    console.warn('[disk] check failed:', String(e).slice(0, 200));
    return false;
  }
}
