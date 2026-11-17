// A small top-down map: every place, the paths between them, where the being is and where it's heading.
import type { AgentState, Location } from '../../shared/types';

const WORLD_R = 52; // matches the island radius in scene.ts

export interface MiniMapHandlers {
  onPlace(id: string): void;
  onBeing(): void;
}

export class MiniMap {
  readonly el: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private size = 180;
  private locations: Location[] = [];
  private agent: AgentState | null = null;
  private glow = '#ffd27a';
  private hover: string | null = null;
  private viewDir = 0; // camera heading, so "up" on the map matches the view

  constructor(private handlers: MiniMapHandlers) {
    this.el = document.createElement('canvas');
    this.el.id = 'minimap';
    this.el.setAttribute('aria-label', 'Map of the hamlet. Click a place to look at it.');
    this.el.title = 'Map (turns with your view). Click a place to go there, or the glowing dot to find it.';
    const dpr = Math.min(2, devicePixelRatio);
    this.el.width = this.el.height = this.size * dpr;
    this.el.style.width = this.el.style.height = `${this.size}px`;
    this.ctx = this.el.getContext('2d')!;
    this.ctx.scale(dpr, dpr);
    this.el.addEventListener('pointermove', (e) => {
      this.hover = this.hit(e)?.id ?? null;
      this.el.style.cursor = this.hover ? 'pointer' : 'default';
    });
    this.el.addEventListener('pointerleave', () => (this.hover = null));
    this.el.addEventListener('click', (e) => {
      const h = this.hit(e);
      if (h?.id === '@being') handlers.onBeing();
      else if (h) handlers.onPlace(h.id);
    });
  }

  setLocations(l: Location[]) {
    this.locations = l;
  }
  setAgent(a: AgentState) {
    this.agent = a;
    this.glow = a.identity.form?.palette?.glow ?? this.glow;
  }
  setViewDirection(rad: number) {
    this.viewDir = rad;
  }

  /** World (x, z) → map pixels, rotated so the camera's forward direction points up. */
  private toMap(x: number, z: number): [number, number] {
    const c = Math.cos(this.viewDir);
    const s = Math.sin(this.viewDir);
    const rx = x * c - z * s;
    const rz = x * s + z * c;
    const k = (this.size / 2 - 8) / WORLD_R;
    return [this.size / 2 + rx * k, this.size / 2 + rz * k];
  }

  private hit(e: MouseEvent): { id: string } | null {
    const r = this.el.getBoundingClientRect();
    const mx = ((e.clientX - r.left) * this.size) / r.width; // the map may be drawn smaller on phones
    const my = ((e.clientY - r.top) * this.size) / r.height;
    if (this.agent) {
      const [bx, by] = this.toMap(this.agent.position[0], this.agent.position[2]);
      if (Math.hypot(bx - mx, by - my) < 9) return { id: '@being' };
    }
    let best: { id: string; d: number } | null = null;
    for (const l of this.locations) {
      const [x, y] = this.toMap(l.position[0], l.position[2]);
      const d = Math.hypot(x - mx, y - my);
      if (d < 14 && (!best || d < best.d)) best = { id: l.id, d };
    }
    return best;
  }

  draw(t: number) {
    const { ctx, size } = this;
    const css = getComputedStyle(document.documentElement);
    const ink = css.getPropertyValue('--ink').trim() || '#2b2620';
    const muted = css.getPropertyValue('--muted').trim() || '#776d60';
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2);
    ctx.fillStyle = '#7d9a62cc';
    ctx.fill();
    ctx.strokeStyle = '#6b5a48';
    ctx.lineWidth = 2;
    ctx.stroke();

    const byId = new Map(this.locations.map((l) => [l.id, l]));
    ctx.strokeStyle = '#e8dcc2';
    ctx.lineWidth = 2;
    const seen = new Set<string>();
    for (const l of this.locations) {
      for (const n of l.neighbors) {
        const key = [l.id, n].sort().join('|');
        const o = byId.get(n);
        if (seen.has(key) || !o) continue;
        seen.add(key);
        ctx.beginPath();
        ctx.moveTo(...this.toMap(l.position[0], l.position[2]));
        ctx.lineTo(...this.toMap(o.position[0], o.position[2]));
        ctx.stroke();
      }
    }

    // Where it's heading.
    const a = this.agent;
    if (a?.travel) {
      const dest = byId.get(a.travel.path.at(-1)!);
      if (dest) {
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = this.glow;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(...this.toMap(a.position[0], a.position[2]));
        for (const id of a.travel.path) {
          const p = byId.get(id);
          if (p) ctx.lineTo(...this.toMap(p.position[0], p.position[2]));
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const l of this.locations) {
      const [x, y] = this.toMap(l.position[0], l.position[2]);
      const here = a?.locationId === l.id && !a.travel;
      ctx.beginPath();
      ctx.arc(x, y, this.hover === l.id ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = here ? this.glow : '#f6f2ea';
      ctx.fill();
      ctx.strokeStyle = '#2b2620';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (this.hover === l.id || here) {
        ctx.fillStyle = '#000a';
        const w = ctx.measureText(l.name).width + 8;
        ctx.fillRect(x - w / 2, y - 20, w, 13);
        ctx.fillStyle = '#fff';
        ctx.fillText(l.name, x, y - 10);
      }
    }

    if (a && a.mode !== 'unborn') {
      const [x, y] = this.toMap(a.position[0], a.position[2]);
      const pulse = 6 + Math.sin(t * 3) * 2;
      ctx.beginPath();
      ctx.arc(x, y, pulse + 4, 0, Math.PI * 2);
      ctx.fillStyle = `${this.glow}55`;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = this.glow;
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    // Which way you're looking: the map turns with the camera, so "up" is always ahead of you.
    ctx.fillStyle = muted;
    ctx.beginPath();
    ctx.moveTo(size / 2, 2);
    ctx.lineTo(size / 2 - 5, 10);
    ctx.lineTo(size / 2 + 5, 10);
    ctx.fill();
  }
}
