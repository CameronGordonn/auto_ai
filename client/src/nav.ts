// Camera moves: smooth flights to the being or a place, and following the being as it drifts.
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

export class CameraNav {
  following = true;
  private flight: { fromT: THREE.Vector3; fromP: THREE.Vector3; to: () => THREE.Vector3; offset: THREE.Vector3; t0: number; dur: number } | null = null;
  private listeners: Array<(following: boolean) => void> = [];

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private beingPos: () => THREE.Vector3 | null,
  ) {
    // Rotating and zooming keep following; panning (right-drag, or shift/ctrl-drag) means "let me look elsewhere".
    controls.domElement!.addEventListener('pointerdown', (e: Event) => {
      const p = e as PointerEvent;
      if (p.button === 2 || p.shiftKey || p.ctrlKey || p.metaKey) this.setFollowing(false);
    });
    controls.addEventListener('start', () => (this.flight = null));
  }

  onFollowChange(fn: (following: boolean) => void) {
    this.listeners.push(fn);
  }

  setFollowing(on: boolean) {
    if (this.following === on) return;
    this.following = on;
    for (const fn of this.listeners) fn(on);
  }

  /** Fly to a point, ending `distance` away at a comfortable angle, keeping the current compass direction. */
  flyTo(to: () => THREE.Vector3, distance: number, follow: boolean, elevation = 0.6) {
    const dir = this.camera.position.clone().sub(this.controls.target).setY(0);
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 1);
    dir.normalize();
    const offset = dir.multiplyScalar(Math.cos(elevation) * distance).setY(Math.sin(elevation) * distance);
    this.flight = { fromT: this.controls.target.clone(), fromP: this.camera.position.clone(), to, offset, t0: performance.now(), dur: 1100 };
    this.setFollowing(follow);
  }

  findBeing(distance = 14) {
    if (this.beingPos()) this.flyTo(() => this.beingPos()!.clone(), distance, true);
  }

  overview() {
    this.flyTo(() => new THREE.Vector3(0, 0, 0), 95, false, 0.85);
  }

  /** Call once per frame, before controls.update(). */
  update(dt: number) {
    if (this.flight) {
      const f = this.flight;
      const k = ease(Math.min(1, (performance.now() - f.t0) / f.dur));
      const to = f.to();
      this.controls.target.lerpVectors(f.fromT, to, k);
      this.camera.position.lerpVectors(f.fromP, to.clone().add(f.offset), k);
      if (k >= 1) this.flight = null;
      return;
    }
    const p = this.beingPos();
    if (this.following && p) {
      const delta = p.clone().sub(this.controls.target).multiplyScalar(1 - Math.exp(-dt * 2.5));
      this.controls.target.add(delta);
      this.camera.position.add(delta);
    }
  }
}
