import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { walletHtml } from '../client/src/runway-words';

const root = join(__dirname, '..');
const files = (dir: string, out: string[] = []): string[] => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (f === 'node_modules' || f === 'dist' || f === 'desk' || f === 'admin.html' || f === 'admin.ts') continue;
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(html|ts|json|webmanifest)$/.test(f)) out.push(p);
  }
  return out;
};

describe('visitor-facing copy is honest about money', () => {
  it('never says it simply pays for its own thinking', () => {
    for (const f of [...files(join(root, 'client')), ...files(join(root, 'server/src/net'))]) {
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!/to pay for its own thinking|pays for its own thinking|pay for its own thoughts/.test(line)) continue;
        expect(line, `${f}: ${line.trim()}`).toMatch(/tries to|hopes to|hoping to/);
      }
    }
  });

  it('the wallet says plainly when nothing has sold', () => {
    const w = { balance: 9, spentToday: 0.1, incomeLast7d: 0, hibernating: false };
    expect(walletHtml(w, undefined, 'Murmel')).toContain('Nothing has sold this week');
    expect(walletHtml({ ...w, incomeLast7d: 4 }, undefined, 'Murmel')).not.toContain('Nothing has sold');
  });
});
