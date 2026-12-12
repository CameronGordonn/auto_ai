// Getting the island's shaders ready behind the loading screen, so its first frame after the screen lifts is quick.
import type * as THREE from 'three';

/**
 * Do each compiled shader's first-use readback now, one per task. three reads a program's logs and uniforms back from
 * the GPU on its first draw. Done for all of them at once, that held the first frame for seconds after the loading
 * screen lifted: the island showed but didn't move or answer a tap. One per task keeps the page live meanwhile.
 */
export async function readBack(renderer: THREE.WebGLRenderer, next: () => Promise<unknown> = nextTask) {
  for (const program of renderer.info.programs ?? []) {
    program.getUniforms();
    await next();
  }
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
