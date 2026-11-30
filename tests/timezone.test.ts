import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The island's days follow local time, so the time zone is part of its behaviour and must be stated, not inherited.
describe('the island time zone', () => {
  const docker = /^ENV TZ=(\S+)$/m.exec(readFileSync('Dockerfile', 'utf8'))?.[1];
  const example = /^TZ=(\S+)$/m.exec(readFileSync('.env.example', 'utf8'))?.[1];

  it('is set in the Dockerfile, so a container never falls back to UTC', () => {
    expect(docker).toBeTruthy();
  });

  it('matches .env.example, and is a real IANA zone', () => {
    expect(example).toBe(docker);
    expect(Intl.supportedValuesOf('timeZone')).toContain(docker);
  });
});
