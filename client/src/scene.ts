// The hamlet: terrain, sky, plants, every place and what's in it, and the day/night cycle.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { Item, Location, Plant, Structure } from '../../shared/types';
import { buildDesign, glowMaterials, material } from './gfx/materials';
import { hash } from './gfx/noise';
import { buildPost } from './gfx/post';
import { buildSky } from './gfx/sky';
import { buildTerrain, Ground } from './gfx/terrain';
import { noiseNormal } from './gfx/textures';
import { buildFireflies, buildVegetation } from './gfx/vegetation';

export type Quality = 'high' | 'low';

const std = (color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...extra });

export interface WorldView {
  scene: THREE.Scene;
  setItems(items: Item[]): void;
  /** slot → image URL (or null to clear) for the gallery walls. */
  setExhibits(slots: Array<string | null>): void;
  update(dayPhase: number, t: number): void;
  /** Things the being built or planted. */
  setDecor(structures: Structure[], plants: Plant[]): void;
  /** Place names can change (the being names places). */
  setPlaceNames(locations: Location[]): void;
  /** Places and paths can be added (the being founds places and lays paths). */
  syncLocations(locations: Location[]): void;
  heightAt(x: number, z: number): number;
  locationAnchors: Map<string, THREE.Vector3>;
  render(camera: THREE.Camera): void;
  setSize(w: number, h: number): void;
  /** 0 by day, 1 at night. */
  night(): number;
}

export function buildWorld(locations: Location[], renderer: THREE.WebGLRenderer, quality: Quality): WorldView {
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#bcd6e8', 0.0055);
  const night: Refs = { lanterns: [], beacon: null, water: null, frames: [] };

  const sky = buildSky();
  sky.sun.shadow.mapSize.set(quality === 'high' ? 4096 : 1024, quality === 'high' ? 4096 : 1024);
  scene.add(sky.group);

  const ground = new Ground();
  ground.setLocations(locations);
  const terrain = buildTerrain(ground);
  scene.add(terrain.mesh, terrain.sea);
  const veg = buildVegetation(ground, quality);
  scene.add(veg.group);
  const fireflies = buildFireflies(ground);
  scene.add(fireflies.points);
  const post = buildPost(renderer, quality === 'high');
  const heightAt = (x: number, z: number) => ground.heightAt(x, z);

  // ---------- places ----------
  const locationAnchors = new Map<string, THREE.Vector3>();
  const placeLabels = new Map<string, HTMLDivElement>();
  const places = new Map<string, { group: THREE.Group; label: CSS2DObject; key: string }>();
  let byId = new Map(locations.map((l) => [l.id, l]));
  let groundKey = '';

  const placeKey = (l: Location) => `${l.kind}|${l.ground ?? ''}|${JSON.stringify(l.landmark ?? null)}`;
  const syncLocations = (locs: Location[]) => {
    byId = new Map(locs.map((l) => [l.id, l]));
    for (const l of locs) {
      const key = placeKey(l);
      const have = places.get(l.id);
      if (have && have.key === key) continue;
      if (have) {
        scene.remove(have.group);
        have.group.remove(have.label);
      }
      const g = new THREE.Group();
      const y = ground.placeHeight(l.position[0], l.position[2]); // each place stands on its own level ground
      g.position.set(l.position[0], y, l.position[2]);
      g.rotation.y = l.foundedAt ? 0 : hash(l.id) * Math.PI * 2;
      buildLandmark(l, g, night);
      g.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && !o.userData.noShadow) o.castShadow = o.receiveShadow = true;
      });
      let labelEl = placeLabels.get(l.id);
      if (!labelEl) {
        labelEl = document.createElement('div');
        labelEl.className = 'place-label';
        labelEl.dataset.loc = l.id;
        placeLabels.set(l.id, labelEl);
      }
      labelEl.textContent = l.name;
      labelEl.title = `Go to ${l.name}`;
      const label = have?.label ?? new CSS2DObject(labelEl);
      label.position.set(l.position[0], y + 7, l.position[2]);
      scene.add(g);
      scene.add(label);
      places.set(l.id, { group: g, label, key });
      locationAnchors.set(l.id, new THREE.Vector3(l.position[0], y, l.position[2]));
    }
    // Reshape the ground only when places or paths actually changed.
    const gk = JSON.stringify(locs.map((l) => [l.id, l.position[0], l.position[2], l.ground, [...l.neighbors].sort()]));
    if (gk !== groundKey) {
      const first = groundKey === '';
      groundKey = gk;
      ground.setLocations(locs);
      if (!first) {
        terrain.rebuild();
        veg.rebuild();
      }
    }
  };
  syncLocations(locations);

  // ---------- items ----------
  const itemGroup = new THREE.Group();
  scene.add(itemGroup);
  const itemMeshes = new Map<string, THREE.Object3D>();

  const setItems = (items: Item[]) => {
    const live = new Set<string>();
    for (const it of items) {
      if (!it.locationId || it.heldByAgent || !byId.has(it.locationId)) continue;
      live.add(it.id);
      if (itemMeshes.has(it.id)) {
        const m = itemMeshes.get(it.id)!;
        if (m.userData.loc === it.locationId) continue;
        itemGroup.remove(m);
      }
      const m = itemMesh(it);
      const base = byId.get(it.locationId)!.position;
      const a = hash(it.id) * Math.PI * 2;
      const r = 2.5 + hash(it.id + 'r') * 2;
      const x = base[0] + Math.cos(a) * r;
      const z = base[2] + Math.sin(a) * r;
      m.position.set(x, heightAt(x, z) + 0.45, z);
      m.userData.loc = it.locationId;
      itemGroup.add(m);
      itemMeshes.set(it.id, m);
    }
    for (const [id, m] of itemMeshes) {
      if (!live.has(id)) {
        itemGroup.remove(m);
        itemMeshes.delete(id);
      }
    }
  };

  // ---------- day/night ----------
  const update = (dayPhase: number, t: number) => {
    sky.update(dayPhase, t, renderer, scene, quality);
    terrain.update(t, sky.light);
    veg.update(t);
    const nightK = 1 - sky.day;
    fireflies.update(t, nightK);
    post.setNight(nightK);
    for (const m of night.lanterns) m.emissiveIntensity = 0.4 + nightK * 2.6;
    for (const m of glowMaterials) m.emissiveIntensity = 0.8 + nightK * 2.4;
    if (night.beacon) night.beacon.emissiveIntensity = (Math.sin(t * 3) > 0.6 ? 5 : 0.4) * (0.4 + nightK);
    if (night.water) {
      night.water.emissiveIntensity = 0.02 + nightK * 0.06 + Math.sin(t * 1.3) * 0.01;
      night.water.normalMap?.offset.set(t * 0.01, t * 0.006);
    }
    itemGroup.children.forEach((m, i) => {
      m.rotation.y = t * 0.5 + i;
    });
  };

  // ---------- gallery exhibits ----------
  const loader = new THREE.TextureLoader();
  const blank = new THREE.MeshStandardMaterial({ color: '#f8f6f0', roughness: 0.9 });
  const shown: Array<string | null> = [];
  const setExhibits = (slots: Array<string | null>) => {
    night.frames.forEach((frame, i) => {
      const url = slots[i] ?? null;
      if (shown[i] === url) return;
      shown[i] = url;
      const old = frame.material as THREE.MeshStandardMaterial;
      if (old !== blank) {
        old.map?.dispose();
        old.dispose();
      }
      if (!url) return void (frame.material = blank);
      loader.load(url, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        // Lightly self-lit so the art reads inside the shaded room.
        if (shown[i] === url) frame.material = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.45, roughness: 0.8 });
      });
    });
  };

  // ---------- things the being built and planted ----------
  const decorGroup = new THREE.Group();
  scene.add(decorGroup);
  const decor = new Map<string, { obj: THREE.Object3D; key: string }>();
  const slotPos = (locationId: string, slot: number): [number, number] => {
    const base = byId.get(locationId)!.position;
    const a = (slot / 8) * Math.PI * 2 + hash(locationId) * 6.28 + 0.4;
    const r = 5.6 + (slot % 2) * 1.1;
    return [base[0] + Math.cos(a) * r, base[2] + Math.sin(a) * r];
  };
  const setDecor = (structures: Structure[], plants: Plant[]) => {
    const live = new Set<string>();
    const place = (id: string, key: string, locationId: string, slot: number, make: () => THREE.Object3D) => {
      if (!byId.has(locationId)) return;
      live.add(id);
      if (decor.get(id)?.key === key) return;
      const old = decor.get(id);
      if (old) decorGroup.remove(old.obj);
      const obj = make();
      const [x, z] = slotPos(locationId, slot);
      obj.position.set(x, heightAt(x, z), z);
      // Face the middle of the place.
      const base = byId.get(locationId)!.position;
      obj.rotation.y = Math.atan2(base[0] - x, base[2] - z);
      obj.traverse((o) => ((o as THREE.Mesh).isMesh ? (o.castShadow = o.receiveShadow = true) : null));
      decorGroup.add(obj);
      decor.set(id, { obj, key });
    };
    for (const st of structures) {
      const key = st.kind === 'custom' ? `custom${JSON.stringify(st.design)}` : `${st.kind}${st.color}${st.name}`;
      place(st.id, key, st.locationId, st.slot, () => (st.kind === 'custom' && st.design ? buildDesign(st.design) : structureMesh(st, night)));
    }
    for (const pl of plants) {
      const stage = Math.min(4, Math.floor(pl.growth * 4)); // rebuild in quarter steps
      place(pl.id, `${pl.kind}${stage}`, pl.locationId, pl.slot, () => plantMesh(pl, stage));
    }
    for (const [id, d] of decor) {
      if (!live.has(id)) {
        decorGroup.remove(d.obj);
        decor.delete(id);
      }
    }
  };
  const setPlaceNames = (locs: Location[]) => {
    for (const l of locs) {
      const el = placeLabels.get(l.id);
      if (el && el.textContent !== l.name) el.textContent = l.name;
    }
  };

  return {
    scene,
    setItems,
    setExhibits,
    update,
    setDecor,
    setPlaceNames,
    syncLocations,
    heightAt,
    locationAnchors,
    render: (camera) => post.render(scene, camera),
    setSize: (w, h) => post.setSize(w, h),
    night: () => 1 - sky.day,
  };
}

function structureMesh(st: Structure, night: Refs): THREE.Object3D {
  const g = new THREE.Group();
  const main = std(st.color);
  const wood = std('#7a5a3e');
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };
  switch (st.kind) {
    case 'bench':
      add(new THREE.BoxGeometry(2.2, 0.15, 0.6), main, 0, 0.6, 0);
      for (const x of [-0.9, 0.9]) add(new THREE.BoxGeometry(0.15, 0.6, 0.5), wood, x, 0.3, 0);
      break;
    case 'lantern': {
      add(new THREE.CylinderGeometry(0.08, 0.1, 2.4, 6), wood, 0, 1.2, 0);
      const glow = new THREE.MeshStandardMaterial({ color: st.color, emissive: st.color, emissiveIntensity: 1, flatShading: true });
      night.lanterns.push(glow);
      add(new THREE.OctahedronGeometry(0.35, 0), glow, 0, 2.6, 0);
      break;
    }
    case 'sculpture':
      add(new THREE.BoxGeometry(0.9, 0.5, 0.9), std('#9a958a'), 0, 0.25, 0);
      add(new THREE.TorusKnotGeometry(0.45, 0.15, 48, 6, 2 + Math.floor(hash(st.id) * 3), 3), main, 0, 1.3, 0);
      break;
    case 'shelter':
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) add(new THREE.CylinderGeometry(0.08, 0.08, 1.8, 5), wood, x, 0.9, z);
      add(new THREE.ConeGeometry(1.9, 1.1, 4).rotateY(Math.PI / 4), main, 0, 2.3, 0);
      break;
    case 'signpost': {
      add(new THREE.CylinderGeometry(0.08, 0.1, 1.9, 5), wood, 0, 0.95, 0);
      add(new THREE.BoxGeometry(1.4, 0.5, 0.08), main, 0, 1.7, 0);
      const el = document.createElement('div');
      el.className = 'sign-label';
      el.textContent = st.description.slice(0, 80);
      const label = new CSS2DObject(el);
      label.position.set(0, 2.4, 0);
      g.add(label);
      break;
    }
    case 'garden_bed':
      add(new THREE.BoxGeometry(2, 0.3, 1.2), wood, 0, 0.15, 0);
      add(new THREE.BoxGeometry(1.8, 0.1, 1), std('#4a3a2a'), 0, 0.32, 0);
      for (let i = 0; i < 5; i++) add(new THREE.ConeGeometry(0.12, 0.4, 5), main, -0.7 + i * 0.35, 0.55, (hash(st.id + i) - 0.5) * 0.6);
      break;
    case 'totem':
      for (let i = 0; i < 3; i++) add(new THREE.CylinderGeometry(0.35 - i * 0.05, 0.4 - i * 0.05, 0.8, 6), i % 2 ? main : wood, 0, 0.4 + i * 0.8, 0);
      add(new THREE.IcosahedronGeometry(0.3, 0), main, 0, 2.7, 0);
      break;
    case 'arch':
      add(new THREE.TorusGeometry(1.3, 0.16, 6, 16, Math.PI), main, 0, 0, 0);
      break;
    case 'wind_chime': {
      add(new THREE.CylinderGeometry(0.06, 0.08, 2.4, 5), wood, 0, 1.2, 0);
      add(new THREE.BoxGeometry(1, 0.06, 0.06), wood, 0.4, 2.35, 0);
      for (let i = 0; i < 4; i++) add(new THREE.CylinderGeometry(0.04, 0.04, 0.4 + i * 0.12, 5), std(st.color, { metalness: 0.6, roughness: 0.3 }), 0.05 + i * 0.25, 2.1 - i * 0.06, 0);
      break;
    }
  }
  return g;
}

function plantMesh(p: Plant, stage: number): THREE.Object3D {
  const g = new THREE.Group();
  const scale = 0.25 + (stage / 4) * 0.75;
  const leaf = std('#5f9a4c');
  if (p.kind === 'berry_bush') {
    g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.8, 0).translate(0, 0.7, 0), leaf));
    if (stage >= 4) for (let i = 0; i < 7; i++) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.1, 5, 4), std('#b0304a'));
      const a = hash(p.id + i) * Math.PI * 2;
      b.position.set(Math.cos(a) * 0.7, 0.5 + hash(p.id + 'y' + i) * 0.6, Math.sin(a) * 0.7);
      g.add(b);
    }
  } else if (p.kind === 'flower') {
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.2, 4).translate(0, 0.6, 0), leaf));
    const petals = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.3, 6).rotateX(Math.PI).translate(0, 1.3, 0), std(['#e88fb0', '#f2d06b', '#9fa8f0'][Math.floor(hash(p.id) * 3)]));
    if (stage >= 2) g.add(petals);
  } else {
    for (let i = 0; i < 9; i++) {
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.05, 1, 3).translate(0, 0.5, 0), std('#8fae5a'));
      blade.position.set((hash(p.id + i) - 0.5) * 0.8, 0, (hash(p.id + 'z' + i) - 0.5) * 0.8);
      blade.rotation.z = (hash(p.id + 'r' + i) - 0.5) * 0.5;
      g.add(blade);
    }
  }
  g.scale.setScalar(scale);
  return g;
}

interface Refs {
  lanterns: THREE.MeshStandardMaterial[];
  beacon: THREE.MeshStandardMaterial | null;
  water: THREE.MeshStandardMaterial | null;
  frames: THREE.Mesh[];
}

function itemMesh(it: Item): THREE.Object3D {
  const visitor = it.origin === 'visitor';
  const glowy = (c: string) => std(c, { emissive: new THREE.Color(c), emissiveIntensity: visitor ? 0.6 : 0.15 });
  let m: THREE.Mesh;
  switch (it.kind) {
    case 'seed':
      m = new THREE.Mesh(new THREE.SphereGeometry(0.14, 6, 4).scale(1, 0.7, 1.3), glowy('#d6b15e'));
      break;
    case 'berry':
      m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 1), glowy('#4a5bd6'));
      break;
    case 'shell':
      m = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.35, 7), glowy('#f0e6d6'));
      break;
    case 'flower':
      m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), glowy('#e86aa0'));
      break;
    case 'note':
    case 'drawing':
    case 'chart':
      m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.02, 0.5), glowy('#f7f2e2'));
      break;
    case 'book':
      m = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.12, 0.45), glowy('#7a4b3a'));
      break;
    case 'lantern':
      m = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.18, 0.35, 8), glowy('#ffcf7a'));
      break;
    case 'key':
      m = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.035, 6, 12), glowy('#c9a24a'));
      break;
    default:
      m = new THREE.Mesh(new THREE.OctahedronGeometry(0.2, 0), glowy(visitor ? '#9ff0e0' : '#cccccc'));
  }
  m.castShadow = true;
  return m;
}

function buildLandmark(l: Location, g: THREE.Group, night: Refs) {
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };
  const wood = (c = '#6b4f3a') => material('wood', c);
  const stone = (c = '#a7a294') => material('stone', c);
  // Still water, shared by every pool: deep teal, darker toward its middle, with a soft sheen rather than
  // pinpoint glints, and only the faintest glow after dark.
  const waterMat = () => {
    if (night.water) return night.water;
    const w = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.2,
      metalness: 0.05,
      envMapIntensity: 0.6, // still water mirrors the sky, but its own depth should show
      transparent: true,
      opacity: 0.92,
      emissive: new THREE.Color('#3fb8c4'),
      emissiveIntensity: 0.02,
      normalMap: noiseNormal(5, 1.6).clone(),
      normalScale: new THREE.Vector2(0.22, 0.22),
    });
    w.normalMap!.wrapS = w.normalMap!.wrapT = THREE.RepeatWrapping;
    w.normalMap!.repeat.set(3, 3);
    w.normalMap!.needsUpdate = true;
    night.water = w;
    return w;
  };
  /** A pool's surface, its colour deepening toward the middle. */
  const poolGeometry = (r: number, segments: number) => {
    const g = new THREE.CircleGeometry(r, segments, 0, Math.PI * 2).rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const edge = new THREE.Color('#2a6f78');
    const middle = new THREE.Color('#0d3440');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      c.copy(middle).lerp(edge, Math.hypot(pos.getX(i), pos.getZ(i)) / r);
      col.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  };
  const ringOfStones = (r: number, n: number, size = 0.6) => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + hash(l.id + i) * 0.3;
      const s = add(new THREE.DodecahedronGeometry(size * (0.7 + hash(l.id + 's' + i) * 0.6), 0), stone('#9a958a'), Math.cos(a) * r, 0.15, Math.sin(a) * r);
      s.rotation.set(hash(l.id + 'x' + i) * 3, hash(l.id + 'y' + i) * 3, 0);
    }
  };
  switch (l.kind) {
    case 'burrow': {
      add(new THREE.CylinderGeometry(1.7, 2.8, 6.5, 12), wood('#5e4433'), 0, 3.2);
      const crown = material('moss', '#4f7a45');
      add(new THREE.IcosahedronGeometry(5, 2), crown, 0, 8.6);
      add(new THREE.IcosahedronGeometry(3.4, 2), crown, 3, 7.4, 1);
      add(new THREE.IcosahedronGeometry(3.2, 2), crown, -2.6, 7.8, -1.6);
      add(new THREE.SphereGeometry(1.25, 16, 10, 0, Math.PI), std('#140f0b'), 0, 0.5, 2.15);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        add(new THREE.CylinderGeometry(0.22, 0.45, 3.8, 7), wood('#5e4433'), Math.cos(a) * 2.7, 0.2, Math.sin(a) * 2.7).rotation.set(Math.sin(a) * 1.25, 0, -Math.cos(a) * 1.25);
      }
      const lamp = new THREE.MeshStandardMaterial({ color: '#ffcf7a', emissive: new THREE.Color('#ffb347'), emissiveIntensity: 1 });
      night.lanterns.push(lamp);
      add(new THREE.SphereGeometry(0.18, 10, 8), lamp, 0.9, 2.1, 2.4);
      break;
    }
    case 'water': {
      const pool = add(poolGeometry(5.6, 48), waterMat(), 0, 0.12);
      pool.userData.noShadow = true;
      add(new THREE.CircleGeometry(6.2, 48).rotateX(-Math.PI / 2), material('matte', '#cdbb92'), 0, 0.04);
      ringOfStones(6, 12);
      for (let i = 0; i < 5; i++) {
        const a = hash(l.id + 'reed' + i) * Math.PI * 2;
        for (let k = 0; k < 4; k++) add(new THREE.CylinderGeometry(0.03, 0.04, 1.3, 4), material('matte', '#6e8f4a'), Math.cos(a) * 5.4 + k * 0.12, 0.6, Math.sin(a) * 5.4).rotation.z = (k - 1.5) * 0.12;
      }
      break;
    }
    case 'steps': {
      for (let i = 0; i < 7; i++) add(new THREE.BoxGeometry(4.2 - i * 0.1, 0.55, 1.2), stone(i % 2 ? '#8f8f80' : '#87917a'), 0, 0.28 + i * 0.55, -i * 1.05);
      for (let i = 0; i < 7; i++) add(new THREE.BoxGeometry(4.3 - i * 0.1, 0.06, 1.1), material('moss', '#6f8f4a'), 0, 0.57 + i * 0.55, -i * 1.05 + 0.05);
      break;
    }
    case 'observatory': {
      add(new THREE.CylinderGeometry(3.4, 3.7, 3.2, 28), stone('#bdb6a6'), 0, 1.6);
      const dome = add(new THREE.SphereGeometry(3.4, 32, 16, 0, Math.PI * 1.75, 0, Math.PI / 2), material('metal', '#c9c2b2'), 0, 3.2);
      dome.material = (dome.material as THREE.Material).clone();
      (dome.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
      dome.rotation.y = 0.4;
      add(new THREE.CylinderGeometry(0.35, 0.5, 5, 16), material('metal', '#8a6a3a'), 1, 5.4, 0).rotation.z = -0.7;
      add(new THREE.BoxGeometry(1.2, 2, 0.2), wood('#4a3626'), 0, 1, 3.6);
      break;
    }
    case 'garden': {
      const glass = material('glass', '#d8f3ea');
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        const x = Math.cos(a) * 3.5;
        const z = Math.sin(a) * 3.5;
        const h = 1.2 + (i % 3) * 0.5;
        const jar = add(new THREE.CylinderGeometry(0.6, 0.6, h, 20, 1, true), glass, x, h / 2, z);
        jar.userData.noShadow = true;
        add(new THREE.SphereGeometry(0.62, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2), glass, x, h, z).userData.noShadow = true;
        add(new THREE.IcosahedronGeometry(0.35, 1), std(['#e86aa0', '#f2c14e', '#a77be0'][i % 3]), x, h * 0.55, z);
        add(new THREE.CylinderGeometry(0.03, 0.03, h * 0.5, 4), std('#5f9a4c'), x, h * 0.25, z);
      }
      break;
    }
    case 'market': {
      const cloths = ['#c4553d', '#3d8ac4', '#c4a83d', '#5aa05a'];
      for (let i = 0; i < 4; i++) {
        const x = (i - 1.5) * 3;
        add(new THREE.BoxGeometry(2.2, 1, 1.2), wood('#8a6a4a'), x, 0.5, 0);
        add(new THREE.BoxGeometry(2.6, 0.06, 1.9), material('cloth', cloths[i]), x, 2.4, 0).rotation.x = 0.25;
        for (const s of [-1, 1]) add(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 8), wood('#5a4030'), x + s, 1.2, -0.5);
        for (let k = 0; k < 3; k++) add(new THREE.IcosahedronGeometry(0.14, 0), std(['#d6b15e', '#e86aa0', '#4a5bd6'][(i + k) % 3]), x - 0.6 + k * 0.6, 1.12, 0.1);
      }
      for (let i = 0; i < 9; i++) {
        const mat = new THREE.MeshStandardMaterial({ color: '#ffcf7a', emissive: new THREE.Color('#ffb347'), emissiveIntensity: 1 });
        night.lanterns.push(mat);
        add(new THREE.SphereGeometry(0.17, 12, 8), mat, (i - 4) * 1.4, 3.3 - Math.sin((i / 8) * Math.PI) * 0.5, 1.2);
      }
      break;
    }
    case 'library': {
      const spines = ['#a34', '#3a7', '#46a', '#c93', '#7a4b8a'];
      for (let i = 0; i < 3; i++) {
        const shelf = new THREE.Group();
        shelf.position.set((i - 1) * 3.2, 0, 0);
        shelf.rotation.y = (i - 1) * 0.3;
        const body = new THREE.Mesh(new THREE.BoxGeometry(3, 3.2, 0.8), wood('#6e4f36'));
        body.position.y = 1.6;
        shelf.add(body);
        for (let row = 0; row < 3; row++) {
          for (let k = 0; k < 7; k++) {
            const b = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.6 + hash(l.id + i + row + k) * 0.25, 0.6), std(spines[(k + row + i) % spines.length]));
            b.position.set(-1.2 + k * 0.4, 0.55 + row * 0.95, 0.15);
            shelf.add(b);
          }
        }
        g.add(shelf);
      }
      break;
    }
    case 'tower': {
      add(new THREE.CylinderGeometry(0.7, 1.2, 14, 16), stone('#cfc8b8'), 0, 7);
      for (let i = 0; i < 4; i++) add(new THREE.CylinderGeometry(0.74 + i * 0.12, 0.78 + i * 0.12, 0.6, 16), material('matte', '#b2463c'), 0, 2 + i * 3, 0);
      add(new THREE.CylinderGeometry(1.3, 1.3, 0.4, 16), material('metal', '#4a4a4a'), 0, 14.2);
      const beacon = new THREE.MeshStandardMaterial({ color: '#ff6b5a', emissive: new THREE.Color('#ff3a2a'), emissiveIntensity: 1 });
      night.beacon = beacon;
      add(new THREE.SphereGeometry(0.5, 16, 12), beacon, 0, 14.9);
      add(new THREE.ConeGeometry(1.1, 1, 16), material('metal', '#3a3a3a'), 0, 15.9);
      break;
    }
    case 'gallery': {
      const wall = material('matte', '#ece6da');
      add(new THREE.BoxGeometry(9, 4, 0.4), wall, 0, 2, -3);
      add(new THREE.BoxGeometry(0.4, 4, 6), wall, -4.5, 2, 0);
      add(new THREE.BoxGeometry(0.4, 4, 6), wall, 4.5, 2, 0);
      add(new THREE.BoxGeometry(9.4, 0.2, 6.4), wood('#b89a76'), 0, 0.1, 0);
      add(new THREE.BoxGeometry(9.6, 0.25, 0.7), wood('#5a4030'), 0, 4.1, -3);
      for (let i = 0; i < 3; i++) {
        add(new THREE.BoxGeometry(2.5, 2.5, 0.08), wood('#3a2f25'), (i - 1) * 2.9, 2.2, -2.78);
        // Art faces +Z; PlaneGeometry UVs keep the image upright.
        night.frames.push(add(new THREE.PlaneGeometry(2.2, 2.2), std('#f8f6f0', { flatShading: false }), (i - 1) * 2.9, 2.2, -2.72));
      }
      break;
    }
    case 'clearing': {
      // A place the being founded: its ground, and the centerpiece it designed.
      if (l.ground === 'pond') {
        add(poolGeometry(3.4, 40), waterMat(), 0, 0.1).userData.noShadow = true;
        ringOfStones(3.7, 10, 0.45);
      }
      if (l.landmark) g.add(buildDesign(l.landmark));
      break;
    }
  }
}
