// The hamlet: terrain, sky, plants, every place and what's in it, and the day/night cycle.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { Circle } from './walk';
import type { Item, Location, Plant, Structure, Weather } from '../../shared/types';
import { buildLandmark, type Refs } from './gfx/landmarks';
import { buildDesign, glowMaterials } from './gfx/materials';
import { hash } from './gfx/noise';
import { updateCloudShadows } from './gfx/cloud-shadow';
import { buildPost } from './gfx/post';
import { buildSky } from './gfx/sky';
import { buildTerrain, Ground, groundOffThread } from './gfx/terrain';
import { buildFireflies, buildVegetation, grassOffThread, treesOffThread } from './gfx/vegetation';
import { buildWeather } from './gfx/weather';
import { readBack } from './gfx/warm-up';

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
  /** Round patches of ground the being's structures stand on, for walking round them (walk.ts). */
  structureSolids(): readonly Circle[];
  locationAnchors: Map<string, THREE.Vector3>;
  render(camera: THREE.Camera): void;
  /**
   * Compile every shader the scene needs, in parallel where the browser can (#249), without blocking the page. Until
   * it settles the island isn't drawn: compiling them one by one on the first frame froze phones for seconds.
   */
  compile(camera: THREE.Camera): Promise<void>;
  setSize(w: number, h: number): void;
  /** 0 by day, 1 at night. */
  night(): number;
  /** The island's weather, from the server (gfx/weather.ts eases into it). */
  setWeather(w: Weather | null, fast?: boolean): void;
}

/** Let the page breathe between the big steps of building the island: paint, scroll, take a tap (#249). */
const pause = () => new Promise<void>((done) => setTimeout(done, 0));

/**
 * Build the island. It takes a few seconds on a phone, so it pauses between its big steps (the ground, the plants, the
 * places) instead of holding the page the whole time.
 */
export async function buildWorld(locations: Location[], renderer: THREE.WebGLRenderer, quality: Quality): Promise<WorldView> {
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#bcd6e8', 0.0055);
  const night: Refs = { lanterns: [], beacon: null, water: null, frames: [] };

  const sky = buildSky();
  sky.sun.shadow.mapSize.set(quality === 'high' ? 4096 : 1024, quality === 'high' ? 4096 : 1024);
  scene.add(sky.group);

  const ground = new Ground();
  ground.setLocations(locations);
  // The ground's shape and colour are worked out in a worker while the page builds everything else (#249); the mesh
  // waits flat, out of sight behind the loading screen, until they come.
  const terrain = buildTerrain(ground, true);
  const shaped = groundOffThread(locations, terrain.positions);
  // The trees are grown, and the grass placed, in other workers; the vegetation is planted once they come, after the
  // places are built.
  const grown = treesOffThread();
  const placed = grassOffThread(locations, quality);
  scene.add(terrain.mesh, terrain.sea);
  const vegSlot = new THREE.Group(); // where the vegetation goes in the scene, as before
  scene.add(vegSlot);
  await pause();
  const fireflies = buildFireflies(ground);
  scene.add(fireflies.points);
  const post = buildPost(renderer, quality === 'high');
  const weather = buildWeather(quality);
  scene.add(weather.group);
  const viewer = new THREE.Vector3();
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
      g.rotation.y = l.foundedAt || l.kind === 'clearing' ? 0 : hash(l.id) * Math.PI * 2;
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
  await pause();
  const veg = buildVegetation(ground, quality, await grown, await placed);
  vegSlot.add(veg.group);
  await pause();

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
    const fx = weather.update(t, viewer);
    sky.overcast = fx.overcast;
    sky.haze = fx.haze;
    sky.update(dayPhase, t, renderer, scene, quality);
    terrain.update(t, sky.light);
    updateCloudShadows(t, sky.day);
    veg.update(t);
    const nightK = 1 - sky.day;
    fireflies.update(t, nightK);
    post.setNight(nightK);
    for (const m of night.lanterns) m.emissiveIntensity = 0.3 + nightK * 1.5;
    for (const m of glowMaterials) m.emissiveIntensity = 0.6 + nightK * 1.4;
    if (night.beacon) night.beacon.emissiveIntensity = (Math.sin(t * 3) > 0.6 ? 2.5 : 0.3) * (0.4 + nightK);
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
        if (shown[i] === url)
          frame.material = new THREE.MeshStandardMaterial({
            map: tex,
            emissiveMap: tex,
            emissive: new THREE.Color('#ffffff'),
            emissiveIntensity: 0.45,
            roughness: 0.8,
          });
      });
    });
  };

  // ---------- things the being built and planted ----------
  const decorGroup = new THREE.Group();
  scene.add(decorGroup);
  const decor = new Map<string, { obj: THREE.Object3D; key: string; solid?: Circle }>();
  let solids: Circle[] = [];
  const slotPos = (locationId: string, slot: number): [number, number] => {
    const base = byId.get(locationId)!.position;
    const a = (slot / 8) * Math.PI * 2 + hash(locationId) * 6.28 + 0.4;
    const r = 5.6 + (slot % 2) * 1.1;
    return [base[0] + Math.cos(a) * r, base[2] + Math.sin(a) * r];
  };
  const setDecor = (structures: Structure[], plants: Plant[]) => {
    const live = new Set<string>();
    const place = (id: string, key: string, locationId: string, slot: number, make: () => THREE.Object3D, solid = false) => {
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
      decor.set(id, { obj, key, solid: solid ? roundBounds(obj) : undefined });
    };
    for (const st of structures) {
      const key = st.kind === 'custom' ? `custom${JSON.stringify(st.design)}` : `${st.kind}${st.color}${st.name}`;
      place(
        st.id,
        key,
        st.locationId,
        st.slot,
        () => (st.kind === 'custom' && st.design ? buildDesign(st.design) : structureMesh(st, night)),
        true,
      );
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
    solids = [...decor.values()].flatMap((d) => (d.solid ? [d.solid] : []));
  };
  const setPlaceNames = (locs: Location[]) => {
    for (const l of locs) {
      const el = placeLabels.get(l.id);
      if (el && el.textContent !== l.name) el.textContent = l.name;
    }
  };

  // The ground, once the worker has it; without one, worked out here.
  terrain.finish(await shaped);

  return {
    scene,
    setItems,
    setExhibits,
    update,
    setDecor,
    setPlaceNames,
    syncLocations,
    heightAt,
    structureSolids: () => solids,
    locationAnchors,
    render: (camera) => {
      viewer.copy(camera.position);
      post.render(scene, camera);
    },
    compile: async (camera) => {
      // For the target the scene is really drawn into, as the shaders differ with it (colour space, tone mapping).
      const was = renderer.getRenderTarget();
      renderer.setRenderTarget(post.target);
      let ready: Promise<unknown>;
      try {
        ready = renderer.compileAsync(scene, camera);
      } finally {
        renderer.setRenderTarget(was);
      }
      await Promise.all([ready, post.compile()]);
      await readBack(renderer);
    },
    setSize: (w, h) => post.setSize(w, h),
    night: () => 1 - sky.day,
    setWeather: (w, fast) => weather.set(w, fast),
  };
}

/** The round patch of ground an object stands on: its box on x and z, from a thin signpost to a hut. */
function roundBounds(obj: THREE.Object3D): Circle {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const mid = box.getCenter(new THREE.Vector3());
  return { x: mid.x, z: mid.z, r: Math.min(2.5, Math.max(0.3, Math.max(size.x, size.z) / 2)) };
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
      for (const [x, z] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ])
        add(new THREE.CylinderGeometry(0.08, 0.08, 1.8, 5), wood, x, 0.9, z);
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
      for (let i = 0; i < 3; i++)
        add(new THREE.CylinderGeometry(0.35 - i * 0.05, 0.4 - i * 0.05, 0.8, 6), i % 2 ? main : wood, 0, 0.4 + i * 0.8, 0);
      add(new THREE.IcosahedronGeometry(0.3, 0), main, 0, 2.7, 0);
      break;
    case 'arch':
      add(new THREE.TorusGeometry(1.3, 0.16, 6, 16, Math.PI), main, 0, 0, 0);
      break;
    case 'wind_chime': {
      add(new THREE.CylinderGeometry(0.06, 0.08, 2.4, 5), wood, 0, 1.2, 0);
      add(new THREE.BoxGeometry(1, 0.06, 0.06), wood, 0.4, 2.35, 0);
      for (let i = 0; i < 4; i++)
        add(
          new THREE.CylinderGeometry(0.04, 0.04, 0.4 + i * 0.12, 5),
          std(st.color, { metalness: 0.6, roughness: 0.3 }),
          0.05 + i * 0.25,
          2.1 - i * 0.06,
          0,
        );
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
    if (stage >= 4)
      for (let i = 0; i < 7; i++) {
        const b = new THREE.Mesh(new THREE.SphereGeometry(0.1, 5, 4), std('#b0304a'));
        const a = hash(p.id + i) * Math.PI * 2;
        b.position.set(Math.cos(a) * 0.7, 0.5 + hash(p.id + 'y' + i) * 0.6, Math.sin(a) * 0.7);
        g.add(b);
      }
  } else if (p.kind === 'flower') {
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.2, 4).translate(0, 0.6, 0), leaf));
    const petals = new THREE.Mesh(
      new THREE.ConeGeometry(0.35, 0.3, 6).rotateX(Math.PI).translate(0, 1.3, 0),
      std(['#e88fb0', '#f2d06b', '#9fa8f0'][Math.floor(hash(p.id) * 3)]),
    );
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
