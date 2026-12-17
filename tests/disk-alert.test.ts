// The server's disk watch (#319): a phone alert, at most once a day, when the disk holding the world is nearly full.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Alerts } from '../server/src/notify/alerts.js';
import { checkDisk, diskLow } from '../server/src/notify/disk.js';

const GB = 1024 ** 3;
const fakeStat = (freeGb: number, totalGb: number) => async () => ({
  bavail: freeGb * 1024,
  blocks: totalGb * 1024,
  bsize: GB / 1024,
});

function setup() {
  const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
  const alerts = new Alerts('a-long-random-topic-name', 'https://ntfy.example', fetchFn);
  return { fetchFn, alerts };
}

afterEach(() => vi.restoreAllMocks());

describe('diskLow', () => {
  it('is low under 15 percent or under 1.5 GB', () => {
    expect(diskLow(10 * GB, 100 * GB)).toBe(true);
    expect(diskLow(1 * GB, 5 * GB)).toBe(true);
    expect(diskLow(20 * GB, 100 * GB)).toBe(false);
    expect(diskLow(2 * GB, 10 * GB)).toBe(false);
  });
});

describe('checkDisk', () => {
  it('alerts when low by percent', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetchFn, alerts } = setup();
    expect(await checkDisk('/data', alerts, 1000, fakeStat(10, 100))).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.message).toContain('10.0 GB free of 100.0 GB (10%)');
    expect(body.message).toContain('docker builder prune');
    expect(body.priority).toBe(4);
  });

  it('alerts when low by absolute size', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetchFn, alerts } = setup();
    expect(await checkDisk('/data', alerts, 1000, fakeStat(1, 5))).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when there is plenty', async () => {
    const { fetchFn, alerts } = setup();
    expect(await checkDisk('/data', alerts, 1000, fakeStat(50, 100))).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sends at most once a day', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetchFn, alerts } = setup();
    await checkDisk('/data', alerts, 1000, fakeStat(5, 100));
    await checkDisk('/data', alerts, 1000 + 3600_000, fakeStat(5, 100));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await checkDisk('/data', alerts, 1000 + 25 * 3600_000, fakeStat(5, 100));
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('swallows and logs statfs errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetchFn, alerts } = setup();
    const stat = async () => {
      throw new Error('boom');
    };
    expect(await checkDisk('/data', alerts, 1000, stat)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[disk] check failed:', expect.stringContaining('boom'));
  });
});
