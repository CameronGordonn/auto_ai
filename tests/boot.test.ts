import { describe, expect, it, vi } from 'vitest';
import { boot, type BootDeps } from '../client/src/boot';

// #237: a browser that can't draw the 3D island still gets a page that connects and shows the panel.
function deps(over: Partial<BootDeps> = {}) {
  const d = {
    hasWebGL: vi.fn(() => true),
    island: vi.fn(async () => ({})),
    plain: vi.fn(async (_why: 'no_webgl' | 'island_failed') => {}),
    ...over,
  };
  return d;
}

describe('starting the page (#237)', () => {
  it('starts the 3D island when the browser has WebGL', async () => {
    const d = deps();
    expect(await boot(d)).toBe('island');
    expect(d.island).toHaveBeenCalledOnce();
    expect(d.plain).not.toHaveBeenCalled();
  });

  it('opens the plain page, without loading the island, when there is no WebGL', async () => {
    const d = deps({ hasWebGL: vi.fn(() => false) });
    expect(await boot(d)).toBe('plain');
    expect(d.island).not.toHaveBeenCalled();
    expect(d.plain).toHaveBeenCalledWith('no_webgl');
  });

  it('falls back to the plain page when the island throws while starting (e.g. the renderer cannot get a context)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const d = deps({
      island: vi.fn(async () => {
        throw new Error('Error creating WebGL context.');
      }),
    });
    expect(await boot(d)).toBe('plain');
    expect(d.plain).toHaveBeenCalledWith('island_failed');
    err.mockRestore();
  });
});
