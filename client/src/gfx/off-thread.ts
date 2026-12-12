// Runs a job in a copy of the island's worker (island-worker.ts). Resolves to null where there is no worker to be had
// (an old browser, a test) or it fails: the caller then does the work itself, as before.
import type { IslandJob } from './island-worker';

export function offThread<T>(job: IslandJob, transfer: Transferable[] = []): Promise<T | null> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./island-worker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(null);
      return;
    }
    const done = (r: T | null) => {
      worker.terminate();
      resolve(r);
    };
    worker.onmessage = (e: MessageEvent<T>) => done(e.data);
    worker.onerror = () => done(null);
    worker.postMessage(job, transfer);
  });
}
