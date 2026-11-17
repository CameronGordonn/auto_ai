// The hamlet: terrain, landmarks for each location, items, and the day/night cycle.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { Item, Location, Plant, Structure } from '../../shared/types';

const ISLAND_RADIUS = 52;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

const std = (color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.9, flatShading: true, ...extra });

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
  locationAnchors: Map<string, THREE.Vector3>;
}

export function buildWorld(locations: Location[]): WorldView {
  const scene = new THREE.Scene();
  const night: Refs = { lanterns: [], beacon: null, water: null, frames: [] };

  // ---------- lights & sky ----------
  const hemi = new THREE.HemisphereLight('#cfe3ff', '#4a3d2e', 0.8);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff1d6', 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 200 });
  scene.add(sun, sun.target);
  scene.fog = new THREE.Fog('#a9c4d8', 50, 140);

  // ---------- terrain: an island that crumbles into fog at the edge ----------
  const ground = new THREE.CircleGeometry(ISLAND_RADIUS, 96, 0, Math.PI * 2);
  ground.rotateX(-Math.PI / 2);
  const gp = ground.attributes.position;
  const colors: number[] = [];
  const cA = new THREE.Color('#7d9a62');
  const cB = new THREE.Color('#a8b86f');
  const tmp = new THREE.Color();
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i);
    const z = gp.getZ(i);
    const n = Math.sin(x * 0.21) * Math.cos(z * 0.17) + Math.sin((x + z) * 0.07);
    gp.setY(i, n * 0.35 - Math.max(0, Math.hypot(x, z) - ISLAND_RADIUS + 6) * 0.6);
    tmp.copy(cA).lerp(cB, (n + 2) / 4);
    colors.push(tmp.r, tmp.g, tmp.b);
  }
  ground.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  ground.computeVertexNormals();
  const groundMesh = new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);
  // cliff skirt
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(ISLAND_RADIUS, ISLAND_RADIUS * 0.55, 18, 64, 1, true), std('#6b5a48', { side: THREE.DoubleSide }));
  skirt.position.y = -9.3;
  scene.add(skirt);

  // ---------- paths ----------
  const pathMat = std('#c9b48f');
  const seen = new Set<string>();
  const byId = new Map(locations.map((l) => [l.id, l]));
  for (const l of locations) {
    for (const n of l.neighbors) {
      const key = [l.id, n].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      const o = byId.get(n)!;
      const a = new THREE.Vector3(...l.position);
      const b = new THREE.Vector3(...o.position);
      const len = a.distanceTo(b);
      const p = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, len), pathMat);
      p.position.copy(a).add(b).multiplyScalar(0.5).setY(0.32);
      p.lookAt(b.x, 0.32, b.z);
      p.receiveShadow = true;
      scene.add(p);
    }
  }

  // ---------- landmarks ----------
  const locationAnchors = new Map<string, THREE.Vector3>();
  const placeLabels = new Map<string, HTMLDivElement>();
  for (const l of locations) {
    const g = new THREE.Group();
    g.position.set(...l.position);
    g.rotation.y = hash(l.id) * Math.PI * 2;
    buildLandmark(l, g, night);
    g.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true;
    });
    scene.add(g);
    const labelEl = document.createElement('div');
    labelEl.className = 'place-label';
    labelEl.textContent = l.name;
    labelEl.dataset.loc = l.id;
    labelEl.title = `Go to ${l.name}`;
    placeLabels.set(l.id, labelEl);
    const label = new CSS2DObject(labelEl);
    label.position.set(l.position[0], 7, l.position[2]);
    scene.add(label);
    locationAnchors.set(l.id, new THREE.Vector3(...l.position));
  }

  // ---------- scattered trees & rocks for texture ----------
  const treeMat = std('#5d7f4a');
  const trunkMat = std('#6b4f3a');
  const rockMat = std('#9a958a');
  for (let i = 0; i < 70; i++) {
    const a = hash('t' + i) * Math.PI * 2;
    const r = 8 + hash('r' + i) * (ISLAND_RADIUS - 12);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (locations.some((l) => Math.hypot(l.position[0] - x, l.position[2] - z) < 7)) continue;
    if (hash('k' + i) < 0.7) {
      const t = new THREE.Group();
      const h = 1.5 + hash('h' + i) * 2.5;
      t.add(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.25, h, 6).translate(0, h / 2, 0), trunkMat));
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(1 + hash('c' + i), 0), treeMat);
      crown.position.y = h + 0.6;
      t.add(crown);
      t.position.set(x, 0, z);
      t.traverse((o) => ((o as THREE.Mesh).isMesh ? (o.castShadow = true) : null));
      scene.add(t);
    } else {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.4 + hash('s' + i) * 0.8, 0), rockMat);
      rock.position.set(x, 0.2, z);
      rock.rotation.set(hash('x' + i) * 3, hash('y' + i) * 3, 0);
      scene.add(rock);
    }
  }

  // ---------- items ----------
  const itemGroup = new THREE.Group();
  scene.add(itemGroup);
  const itemMeshes = new Map<string, THREE.Object3D>();

  const setItems = (items: Item[]) => {
    const live = new Set<string>();
    for (const it of items) {
      if (!it.locationId || it.heldByAgent) continue;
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
      m.position.set(base[0] + Math.cos(a) * r, 0.45, base[2] + Math.sin(a) * r);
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
  const skyDay = new THREE.Color('#a9c4d8');
  const skyDusk = new THREE.Color('#e3a27c');
  const skyNight = new THREE.Color('#141a2e');
  const sky = new THREE.Color();
  const update = (dayPhase: number, t: number) => {
    const sunAngle = (dayPhase - 0.25) * Math.PI * 2; // 6am rises, 6pm sets
    const elevation = Math.sin(sunAngle);
    sun.position.set(Math.cos(sunAngle) * 80, Math.max(elevation, -0.2) * 80 + 5, 30);
    const day = THREE.MathUtils.smoothstep(elevation, -0.15, 0.25);
    const dusk = 1 - Math.abs(elevation) / 0.3;
    sky.copy(skyNight).lerp(skyDay, day);
    if (dusk > 0) sky.lerp(skyDusk, Math.min(0.6, dusk * 0.6));
    scene.background = sky;
    (scene.fog as THREE.Fog).color.copy(sky);
    sun.intensity = 2.2 * day;
    hemi.intensity = 0.25 + 0.75 * day;
    const nightGlow = 1 - day;
    for (const m of night.lanterns) m.emissiveIntensity = 0.3 + nightGlow * 2.5;
    if (night.beacon) night.beacon.emissiveIntensity = (Math.sin(t * 3) > 0.6 ? 4 : 0.3) * (0.4 + nightGlow);
    if (night.water) night.water.emissiveIntensity = 0.1 + nightGlow * 0.5 + Math.sin(t * 1.3) * 0.05;
    itemGroup.children.forEach((m, i) => (m.rotation.y = t * 0.5 + i));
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
        // Lightly self-lit so the art reads inside the shaded room.
        if (shown[i] === url) frame.material = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.55, roughness: 0.8 });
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
    const r = 5.2 + (slot % 2) * 0.9;
    return [base[0] + Math.cos(a) * r, base[2] + Math.sin(a) * r];
  };
  const setDecor = (structures: Structure[], plants: Plant[]) => {
    const live = new Set<string>();
    const place = (id: string, key: string, locationId: string, slot: number, make: () => THREE.Object3D) => {
      live.add(id);
      if (decor.get(id)?.key === key) return;
      const old = decor.get(id);
      if (old) decorGroup.remove(old.obj);
      const obj = make();
      const [x, z] = slotPos(locationId, slot);
      obj.position.set(x, 0, z);
      obj.rotation.y = hash(id) * Math.PI * 2;
      obj.traverse((o) => ((o as THREE.Mesh).isMesh ? (o.castShadow = true) : null));
      decorGroup.add(obj);
      decor.set(id, { obj, key });
    };
    for (const st of structures) place(st.id, `${st.kind}${st.color}${st.name}`, st.locationId, st.slot, () => structureMesh(st, night));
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

  return { scene, setItems, setExhibits, update, setDecor, setPlaceNames, locationAnchors };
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
  switch (l.kind) {
    case 'burrow': {
      add(new THREE.CylinderGeometry(1.6, 2.6, 6, 9), std('#6b4f3a'), 0, 3);
      add(new THREE.IcosahedronGeometry(5, 1), std('#4f7a45'), 0, 8.5);
      add(new THREE.SphereGeometry(1.2, 10, 8, 0, Math.PI), std('#1f1712'), 0, 0.6, 2.05).rotation.y = 0;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        add(new THREE.CylinderGeometry(0.25, 0.45, 3.5, 5), std('#5e4433'), Math.cos(a) * 2.6, 0.3, Math.sin(a) * 2.6).rotation.set(Math.sin(a) * 1.2, 0, -Math.cos(a) * 1.2);
      }
      break;
    }
    case 'water': {
      const water = std('#4fa3b8', { roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.85, emissive: new THREE.Color('#3fd0e0'), emissiveIntensity: 0.1, flatShading: false });
      night.water = water;
      add(new THREE.CircleGeometry(5.5, 32).rotateX(-Math.PI / 2), water, 0, 0.42);
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        add(new THREE.DodecahedronGeometry(0.6, 0), std('#9a958a'), Math.cos(a) * 5.8, 0.3, Math.sin(a) * 5.8);
      }
      break;
    }
    case 'steps': {
      for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(4, 0.6, 1.2), std(i % 2 ? '#8a8a7a' : '#7d8a68'), 0, 0.3 + i * 0.6, -i * 1.1);
      break;
    }
    case 'observatory': {
      add(new THREE.CylinderGeometry(3.4, 3.6, 3, 16), std('#b8b1a2'), 0, 1.5);
      const dome = add(new THREE.SphereGeometry(3.4, 16, 8, 0, Math.PI * 1.7, 0, Math.PI / 2), std('#d9d2c2', { side: THREE.DoubleSide }), 0, 3);
      dome.rotation.y = 0.4;
      add(new THREE.CylinderGeometry(0.35, 0.5, 5, 10), std('#7a5a3a', { metalness: 0.6, roughness: 0.4 }), 1, 5.2, 0).rotation.z = -0.7;
      break;
    }
    case 'garden': {
      const glass = new THREE.MeshPhysicalMaterial({ color: '#cfeee6', transmission: 0.9, roughness: 0.05, thickness: 0.3, transparent: true });
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        const x = Math.cos(a) * 3.5;
        const z = Math.sin(a) * 3.5;
        const h = 1.2 + (i % 3) * 0.5;
        add(new THREE.CylinderGeometry(0.6, 0.6, h, 12, 1, true), glass, x, h / 2, z);
        add(new THREE.SphereGeometry(0.35, 8, 6), std(['#e86aa0', '#f2c14e', '#a77be0'][i % 3]), x, h * 0.7, z);
      }
      break;
    }
    case 'market': {
      for (let i = 0; i < 4; i++) {
        const x = (i - 1.5) * 3;
        add(new THREE.BoxGeometry(2.2, 1, 1.2), std('#8a6a4a'), x, 0.5, 0);
        add(new THREE.BoxGeometry(2.6, 0.08, 1.8), std(['#c4553d', '#3d8ac4', '#c4a83d', '#5aa05a'][i]), x, 2.4, 0).rotation.x = 0.25;
        for (const s of [-1, 1]) add(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 5), std('#5a4030'), x + s, 1.2, -0.5);
      }
      for (let i = 0; i < 9; i++) {
        const mat = std('#ffcf7a', { emissive: new THREE.Color('#ffb347'), emissiveIntensity: 1 });
        night.lanterns.push(mat);
        add(new THREE.SphereGeometry(0.18, 8, 6), mat, (i - 4) * 1.4, 3.3 - Math.sin((i / 8) * Math.PI) * 0.5, 1.2);
      }
      break;
    }
    case 'library': {
      for (let i = 0; i < 3; i++) {
        const shelf = add(new THREE.BoxGeometry(3, 3, 0.8), std('#6e4f36'), (i - 1) * 3.2, 1.5, 0);
        shelf.rotation.y = (i - 1) * 0.3;
        for (let k = 0; k < 6; k++) add(new THREE.BoxGeometry(0.3, 0.7, 0.6), std(['#a34', '#3a7', '#46a', '#c93'][k % 4]), (i - 1) * 3.2 - 1.1 + k * 0.42, 2.2 - (k % 2) * 1.1, 0.25);
      }
      break;
    }
    case 'tower': {
      add(new THREE.CylinderGeometry(0.6, 1.1, 14, 8), std('#c9c3b5'), 0, 7);
      add(new THREE.CylinderGeometry(1.2, 1.2, 0.4, 8), std('#5a5a5a'), 0, 14.2);
      const beacon = std('#ff6b5a', { emissive: new THREE.Color('#ff3a2a'), emissiveIntensity: 1 });
      night.beacon = beacon;
      add(new THREE.SphereGeometry(0.5, 12, 8), beacon, 0, 14.9);
      break;
    }
    case 'gallery': {
      const wall = std('#ece6da');
      add(new THREE.BoxGeometry(9, 4, 0.4), wall, 0, 2, -3);
      add(new THREE.BoxGeometry(0.4, 4, 6), wall, -4.5, 2, 0);
      add(new THREE.BoxGeometry(0.4, 4, 6), wall, 4.5, 2, 0);
      add(new THREE.BoxGeometry(9.4, 0.2, 6.4), std('#d8cfbf'), 0, 0.1, 0);
      for (let i = 0; i < 3; i++) {
        add(new THREE.BoxGeometry(2.5, 2.5, 0.08), std('#3a2f25'), (i - 1) * 2.9, 2.2, -2.78);
        // Art faces +Z; PlaneGeometry UVs keep the image upright.
        night.frames.push(add(new THREE.PlaneGeometry(2.2, 2.2), std('#f8f6f0', { flatShading: false }), (i - 1) * 2.9, 2.2, -2.72));
      }
      break;
    }
  }
}
