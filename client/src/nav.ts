// Camera moves: smooth flights to the being or a place, and following the being as it drifts.
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

export class CameraNav {
  following = true;
  private flight: {
    fromT: THREE.Vector3;
    fromP: THREE.Vector3;
    to: () => THREE.Vector3;
    offset: THREE.Vector3;
    t0: number;
    dur: number;
  } | null = null;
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

  /** Called as a flight begins (Find, Overview, a place), before the camera is read: walking hands the camera back here. */
  beforeFlight: (() => void) | null = null;

  /** Drop any flight and stop following, so something else (walking) can take the camera. */
  release() {
    this.flight = null;
    this.setFollowing(false);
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
    this.beforeFlight?.();
    const dir = this.camera.position.clone().sub(this.controls.target).setY(0);
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 1);
    dir.normalize();
    const offset = dir.multiplyScalar(Math.cos(elevation) * distance).setY(Math.sin(elevation) * distance);
    this.flight = {
      fromT: this.controls.target.clone(),
      fromP: this.camera.position.clone(),
      to,
      offset,
      t0: performance.now(),
      dur: 1100,
    };
    // Following keeps the camera on what it flew to: Murmel, or another being (#266).
    this.followTo = follow ? to : null;
    this.setFollowing(follow);
  }
  private followTo: (() => THREE.Vector3) | null = null;

  private keys = new Set<string>();
  private lastWalk = 0;
  /** Analog input from the on-screen joystick: forward and sideways, each -1..1. */
  private axis = { fwd: 0, side: 0, run: false };

  setAxis(fwd: number, side: number, run = false) {
    this.axis = { fwd, side, run };
  }

  /** Keyboard walking: WASD / arrows move you across the ground, Q/E turn, Shift runs. */
  bindKeys(isTyping: (e: KeyboardEvent) => boolean) {
    addEventListener('keydown', (e) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) {
        this.keys.add(k);
        if (k.startsWith('arrow')) e.preventDefault();
      }
    });
    addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    addEventListener('blur', () => this.keys.clear());
  }

  /** True for a moment after you last walked (to show where "you" are). */
  walkedRecently(): boolean {
    return performance.now() - this.lastWalk < 4000 || (!this.following && this.lastWalk > 0);
  }

  private walk(dt: number, heightAt: (x: number, z: number) => number) {
    const k = this.keys;
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    const fwd = clamp((k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0) + this.axis.fwd);
    const side = clamp((k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0) + this.axis.side);
    const turn = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0);
    if (!fwd && !side && !turn) return;
    this.flight = null;
    this.lastWalk = performance.now();
    if (fwd || side) this.setFollowing(false);
    const f = this.controls.target.clone().sub(this.camera.position).setY(0).normalize();
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const speed = (k.has('shift') || this.axis.run ? 18 : 8) * dt;
    const move = f.multiplyScalar(fwd * speed).add(r.multiplyScalar(side * speed));
    const t = this.controls.target;
    const next = t.clone().add(move);
    const rad = Math.hypot(next.x, next.z);
    if (rad > 58) next.multiplyScalar(58 / rad); // stay on the island's shore
    const y = Math.max(heightAt(next.x, next.z), -0.3) + 0.8;
    const delta = new THREE.Vector3(next.x - t.x, y - t.y, next.z - t.z);
    t.add(delta);
    this.camera.position.add(delta);
    if (turn) {
      const off = this.camera.position.clone().sub(t);
      off.applyAxisAngle(new THREE.Vector3(0, 1, 0), -turn * 1.6 * dt);
      this.camera.position.copy(t).add(off);
    }
  }

  findBeing(distance = 14) {
    if (this.beingPos()) this.flyTo(() => this.beingPos()!.clone(), distance, true);
  }

  overview() {
    this.flyTo(() => new THREE.Vector3(0, 0, 0), 125, false, 0.85);
  }

  /** Call once per frame, before controls.update(). */
  update(dt: number, heightAt?: (x: number, z: number) => number) {
    if (heightAt) this.walk(dt, heightAt);
    if (this.flight) {
      const f = this.flight;
      const k = ease(Math.min(1, (performance.now() - f.t0) / f.dur));
      const to = f.to();
      this.controls.target.lerpVectors(f.fromT, to, k);
      this.camera.position.lerpVectors(f.fromP, to.clone().add(f.offset), k);
      if (k >= 1) this.flight = null;
      return;
    }
    const p = this.followTo ? this.followTo() : this.beingPos();
    if (this.following && p) {
      const delta = p
        .clone()
        .sub(this.controls.target)
        .multiplyScalar(1 - Math.exp(-dt * 2.5));
      this.controls.target.add(delta);
      this.camera.position.add(delta);
    }
  }
}
