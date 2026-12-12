// The island's places, each built from simple shapes but with enough small things about it (doors, lamps, crates,
// lily pads, railings) to read as somewhere lived in. Each is merged into a few meshes afterwards (merge.ts).
import * as THREE from 'three';
import type { Location } from '../../../shared/types';
import { buildDesign, material } from './materials';
import { mergeStatic } from './merge';
import { hash } from './noise';
import { photo } from './photo';
import { noiseNormal, stripes } from './textures';

/** Things in the places that the day/night cycle and the gallery change later. */
export interface Refs {
  lanterns: THREE.MeshStandardMaterial[];
  beacon: THREE.MeshStandardMaterial | null;
  water: THREE.MeshStandardMaterial | null;
  frames: THREE.Mesh[];
}

const paints = new Map<string, THREE.MeshStandardMaterial>();
/** A plain painted material, shared by colour, so parts that share it merge into one mesh. */
function paint(color: string, opts: { flat?: boolean; rough?: number; metal?: number } = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${opts.flat ?? false}|${opts.rough ?? 0.8}|${opts.metal ?? 0}`;
  let m = paints.get(key);
  if (!m)
    paints.set(
      key,
      (m = new THREE.MeshStandardMaterial({
        color,
        roughness: opts.rough ?? 0.8,
        metalness: opts.metal ?? 0,
        flatShading: opts.flat ?? false,
      })),
    );
  return m;
}

const awnings = new Map<string, THREE.Material>();
/** Striped canvas for a market awning. */
function awning(color: string): THREE.Material {
  let m = awnings.get(color);
  if (!m)
    awnings.set(color, (m = new THREE.MeshStandardMaterial({ map: stripes(color, '#f4ecdc'), roughness: 0.9, side: THREE.DoubleSide })));
  return m;
}

/** A warm lamp that brightens after dark. */
function lamp(night: Refs, color = '#ffcf7a', glow = '#ffb347'): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, emissive: new THREE.Color(glow), emissiveIntensity: 1 });
  night.lanterns.push(m);
  return m;
}

export function buildLandmark(l: Location, g: THREE.Group, night: Refs): void {
  const r = (k: string | number) => hash(`${l.id}:${k}`);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = g) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  // Photographic surfaces, tinted toward each part's colour (photo.ts).
  const wood = (c = '#6b4f3a') => photo('planks', c, { strength: 0.55 });
  const stone = (c = '#a7a294') => photo('stonewall', c, { strength: 0.35 });
  const rock = (c = '#a7a294') => photo('rock', c, { strength: 0.25 });
  const plaster = (c = '#f4ede0') => photo('plaster', c, { strength: 0.3 });
  const leaf = (c: string) => material('moss', c);

  // ---- small shared pieces ----
  const waterMat = () => {
    if (night.water) return night.water;
    const w = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.12,
      metalness: 0.05,
      envMapIntensity: 0.9,
      transparent: true,
      opacity: 0.9,
      emissive: new THREE.Color('#3fb8c4'),
      emissiveIntensity: 0.02,
      normalMap: noiseNormal(5, 1.6).clone(),
      normalScale: new THREE.Vector2(0.08, 0.08), // still water: only the faintest ripple
    });
    w.normalMap!.wrapS = w.normalMap!.wrapT = THREE.RepeatWrapping;
    w.normalMap!.repeat.set(2, 2);
    w.normalMap!.needsUpdate = true;
    night.water = w;
    return w;
  };
  /** A pool's surface, its colour deepening toward the middle. */
  const poolGeometry = (rad: number, segments: number) => {
    const geo = new THREE.CircleGeometry(rad, segments).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const edge = new THREE.Color('#2f8a8a');
    const middle = new THREE.Color('#0d3440');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      c.copy(middle).lerp(edge, Math.pow(Math.hypot(pos.getX(i), pos.getZ(i)) / rad, 1.5));
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return geo;
  };
  const ringOfStones = (rad: number, n: number, size = 0.6) => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r(i) * 0.3;
      const s = add(new THREE.DodecahedronGeometry(size * (0.7 + r('s' + i) * 0.6), 1), rock(), Math.cos(a) * rad, 0.12, Math.sin(a) * rad);
      s.scale.y = 0.65;
      s.rotation.set(r('x' + i) * 3, r('y' + i) * 3, 0);
    }
  };
  const mushroom = (x: number, z: number, s: number, cap = '#c8452f') => {
    add(new THREE.CylinderGeometry(0.06 * s, 0.08 * s, 0.3 * s, 8), paint('#efe6d2'), x, 0.15 * s, z);
    add(new THREE.SphereGeometry(0.2 * s, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), paint(cap), x, 0.28 * s, z);
  };
  const fern = (x: number, z: number, s: number) => {
    for (let k = 0; k < 6; k++) {
      const f = add(new THREE.ConeGeometry(0.12 * s, 0.9 * s, 4).translate(0, 0.45 * s, 0), leaf('#4e7d3a'), x, 0, z);
      f.rotation.set(0.9, (k / 6) * Math.PI * 2, 0, 'YXZ');
    }
  };
  const postLamp = (x: number, z: number, h = 1.8, y = 0) => {
    add(new THREE.CylinderGeometry(0.06, 0.08, h, 8), paint('#3b3430', { metal: 0.5, rough: 0.5 }), x, y + h / 2, z);
    add(new THREE.BoxGeometry(0.32, 0.36, 0.32), lamp(night), x, y + h + 0.18, z);
    add(new THREE.ConeGeometry(0.28, 0.2, 4).rotateY(Math.PI / 4), paint('#3b3430', { metal: 0.5, rough: 0.5 }), x, y + h + 0.46, z);
  };
  const crate = (x: number, z: number, y = 0, s = 0.6, turn = 0) => {
    const c = add(new THREE.BoxGeometry(s, s, s), wood('#9a7a52'), x, y + s / 2, z);
    c.rotation.y = turn;
    return c;
  };
  const barrel = (x: number, z: number) => {
    add(new THREE.CylinderGeometry(0.34, 0.3, 0.8, 14), wood('#7a5636'), x, 0.4, z);
    for (const y of [0.15, 0.65])
      add(new THREE.TorusGeometry(0.33, 0.025, 6, 18).rotateX(Math.PI / 2), paint('#4a4440', { metal: 0.6, rough: 0.4 }), x, y, z);
  };

  // Places with an open front (the reading nook, the gallery) turn it toward the middle of the island, where
  // visitors come from; the rest keep their own turn.
  if (l.kind === 'library' || l.kind === 'gallery') g.rotation.y = Math.atan2(-l.position[0], -l.position[2]);

  switch (l.kind) {
    case 'burrow': {
      // A great old tree with a round door in its trunk, a lit window above, roots and toadstools about it.
      const bark = photo('bark', '#7a5a44', { strength: 0.3 });
      const trunk = new THREE.CylinderGeometry(1.7, 2.7, 6.5, 18, 5);
      const tp = trunk.attributes.position;
      for (let i = 0; i < tp.count; i++) {
        const a = Math.atan2(tp.getZ(i), tp.getX(i));
        const k = 1 + Math.sin(a * 5 + tp.getY(i) * 0.6) * 0.06;
        tp.setXYZ(i, tp.getX(i) * k, tp.getY(i), tp.getZ(i) * k);
      }
      trunk.computeVertexNormals();
      add(trunk, bark, 0, 3.2);
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + 0.3;
        if (Math.abs(Math.atan2(Math.sin(a - Math.PI / 2), Math.cos(a - Math.PI / 2))) < 0.5) continue; // leave the door clear
        add(new THREE.CylinderGeometry(0.2, 0.5, 3.6, 8), bark, Math.cos(a) * 2.6, 0.25, Math.sin(a) * 2.6).rotation.set(
          Math.sin(a) * 1.2,
          0,
          -Math.cos(a) * 1.2,
        );
      }
      const greens = ['#4f7a45', '#5b8a4a', '#43693c'];
      const crown: Array<[number, number, number, number]> = [
        [0, 8.8, 0, 4.4],
        [2.9, 7.6, 1.2, 3.1],
        [-2.7, 7.9, -1.4, 3.2],
        [1.2, 7.5, -2.8, 2.8],
        [-1.6, 7.4, 2.6, 2.7],
        [0.4, 10.6, 0.6, 2.8],
        [3.2, 9.4, -1.6, 2.2],
        [-3.3, 9.3, 1.3, 2.3],
      ];
      crown.forEach(([x, y, z, s], i) => add(new THREE.IcosahedronGeometry(s, 3), leaf(greens[i % 3]), x, y, z));
      // The door: round, planked, in a frame, with a brass knob and a stone step.
      add(new THREE.CircleGeometry(1.1, 28, 0, Math.PI), paint('#140f0b'), 0, 0.9, 2.6);
      add(new THREE.CircleGeometry(0.92, 28, 0, Math.PI), wood('#8a5a32'), 0, 0.92, 2.66);
      for (let k = -2; k <= 2; k++)
        add(new THREE.BoxGeometry(0.03, 0.8 - Math.abs(k) * 0.14, 0.02), paint('#5a3a22'), k * 0.36, 1.32 - Math.abs(k) * 0.07, 2.68);
      add(new THREE.TorusGeometry(1.02, 0.11, 8, 28, Math.PI), wood('#4a3424'), 0, 0.9, 2.64);
      add(new THREE.SphereGeometry(0.08, 10, 8), paint('#d4a84a', { metal: 0.8, rough: 0.3 }), 0.5, 1.3, 2.72);
      add(new THREE.CylinderGeometry(0.9, 1.0, 0.18, 14), stone('#9d978a'), 0, 0.09, 3.3);
      // A round window, lit after dark.
      add(new THREE.CircleGeometry(0.42, 20), lamp(night), 0.3, 3.9, 2.33).rotation.x = -0.14;
      add(new THREE.TorusGeometry(0.45, 0.07, 6, 20), wood('#4a3424'), 0.3, 3.9, 2.34).rotation.x = -0.14;
      for (const a of [0, Math.PI / 2]) add(new THREE.BoxGeometry(0.84, 0.04, 0.03), wood('#4a3424'), 0.3, 3.9, 2.36).rotation.z = a;
      // A lantern hung by the door.
      add(new THREE.BoxGeometry(0.06, 0.06, 0.5), paint('#3b3430', { metal: 0.5 }), 1.25, 2.3, 2.45);
      add(new THREE.SphereGeometry(0.17, 12, 8), lamp(night), 1.25, 1.95, 2.65);
      for (let i = 0; i < 6; i++) {
        const a = r('m' + i) * Math.PI * 2;
        mushroom(Math.cos(a) * (3 + r('md' + i)), Math.sin(a) * (3 + r('md' + i)), 0.8 + r('ms' + i) * 1.2, i % 3 ? '#c8452f' : '#e3b04a');
      }
      fern(-1.8, 2.7, 1.1);
      fern(2.2, 2.4, 0.9);
      break;
    }
    case 'water': {
      // A still pool in a ring of stones, with lily pads, reeds and cattails, and a little plank jetty.
      add(poolGeometry(5.6, 56), waterMat(), 0, 0.12).userData.noShadow = true;
      add(new THREE.RingGeometry(5.4, 6.4, 56).rotateX(-Math.PI / 2), material('matte', '#cdbb92'), 0, 0.05);
      ringOfStones(6.1, 14);
      for (let i = 0; i < 9; i++) {
        const a = r('lily' + i) * Math.PI * 2;
        const d = 1.8 + r('lilyd' + i) * 3;
        const pad = add(
          new THREE.CircleGeometry(0.32 + r('lilys' + i) * 0.25, 14, 0.35, Math.PI * 2 - 0.7).rotateX(-Math.PI / 2),
          paint('#4f8a3c'),
          Math.cos(a) * d,
          0.14,
          Math.sin(a) * d,
        );
        pad.rotation.y = r('lilyr' + i) * 6;
        pad.userData.noShadow = true;
        if (i % 3 === 0) {
          for (let k = 0; k < 6; k++) {
            const p = add(
              new THREE.ConeGeometry(0.07, 0.22, 4).translate(0, 0.11, 0),
              paint(i % 2 ? '#f3b6c8' : '#fbf3e4'),
              Math.cos(a) * d,
              0.15,
              Math.sin(a) * d,
            );
            p.rotation.set(0.7, (k / 6) * Math.PI * 2, 0, 'YXZ');
          }
        }
      }
      for (let i = 0; i < 5; i++) {
        const a = r('reed' + i) * Math.PI * 2;
        const cx = Math.cos(a) * 5.3;
        const cz = Math.sin(a) * 5.3;
        for (let k = 0; k < 7; k++) {
          const h = 1.1 + r(`rh${i}${k}`) * 0.7;
          const x = cx + (r(`rx${i}${k}`) - 0.5) * 0.8;
          const z = cz + (r(`rz${i}${k}`) - 0.5) * 0.8;
          const s = add(new THREE.CylinderGeometry(0.025, 0.04, h, 5).translate(0, h / 2, 0), leaf('#6e8f4a'), x, 0.05, z);
          s.rotation.z = (r(`rt${i}${k}`) - 0.5) * 0.3;
          if (k % 3 === 0) add(new THREE.CapsuleGeometry(0.06, 0.22, 4, 8), paint('#6a4530'), x + Math.sin(s.rotation.z) * -h, h + 0.05, z);
        }
      }
      // The jetty: a few planks on posts, reaching out over the water.
      const jetty = new THREE.Group();
      jetty.rotation.y = r('jetty') * Math.PI * 2;
      g.add(jetty);
      for (let k = 0; k < 6; k++)
        add(new THREE.BoxGeometry(1.3, 0.08, 0.36), wood('#8a7058'), 0, 0.32, 6.6 - k * 0.42, jetty).rotation.z =
          (r('pl' + k) - 0.5) * 0.04;
      for (const [x, z] of [
        [-0.6, 6.4],
        [0.6, 6.4],
        [-0.6, 4.6],
        [0.6, 4.6],
      ])
        add(new THREE.CylinderGeometry(0.07, 0.07, 0.7, 6), wood('#6a5442'), x, 0.1, z, jetty);
      break;
    }
    case 'steps': {
      // Old stone steps up the hillside, moss on every tread, low walls each side and a lamp at the foot and top.
      for (let i = 0; i < 7; i++) {
        add(new THREE.BoxGeometry(4.2 - i * 0.1, 0.55, 1.2), stone(i % 2 ? '#8f8f80' : '#87917a'), 0, 0.28 + i * 0.55, -i * 1.05);
        add(new THREE.BoxGeometry(3.4 - i * 0.1, 0.05, 0.7), leaf('#6f8f4a'), (r('ms' + i) - 0.5) * 0.6, 0.57 + i * 0.55, -i * 1.05 + 0.1);
      }
      for (const side of [-1, 1]) {
        for (let i = 0; i < 7; i++) add(new THREE.BoxGeometry(0.5, 0.9, 1.1), stone('#7e7b70'), side * 2.4, 0.45 + i * 0.55, -i * 1.05);
        for (let i = 0; i < 7; i += 2)
          add(new THREE.IcosahedronGeometry(0.4, 1), leaf('#557d3e'), side * 2.4, 0.95 + i * 0.55, -i * 1.05 + 0.2).scale.y = 0.5;
        fern(side * 3.3, 0.6, 1);
        fern(side * 3.2, -4, 0.8);
      }
      postLamp(-2.4, 1.0, 1.6);
      postLamp(2.4, -6.3, 1.4, 3.8);
      break;
    }
    case 'observatory': {
      // A round stone tower on a plinth, windows round it, a ribbed copper dome open to the sky, a brass telescope.
      add(new THREE.CylinderGeometry(4.1, 4.3, 0.5, 40), stone('#a39d8e'), 0, 0.25);
      add(new THREE.CylinderGeometry(3.4, 3.6, 3.2, 40), stone('#bdb6a6'), 0, 1.85);
      add(new THREE.TorusGeometry(3.45, 0.14, 8, 48).rotateX(Math.PI / 2), stone('#9d978a'), 0, 3.45);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.6;
        const w = add(
          new THREE.BoxGeometry(0.55, 0.9, 0.1),
          lamp(night, '#f3d79a', '#ffb347'),
          Math.cos(a) * 3.52,
          2.2,
          Math.sin(a) * 3.52,
        );
        w.rotation.y = -a + Math.PI / 2;
        add(new THREE.BoxGeometry(0.75, 0.12, 0.25), stone('#9d978a'), Math.cos(a) * 3.56, 1.7, Math.sin(a) * 3.56).rotation.y =
          -a + Math.PI / 2;
      }
      const copper = paint('#6f9f8e', { rough: 0.45, metal: 0.55 });
      const dome = add(new THREE.SphereGeometry(3.4, 40, 16, 0, Math.PI * 1.78, 0, Math.PI / 2), copper, 0, 3.45);
      dome.material = new THREE.MeshStandardMaterial({ color: '#6f9f8e', roughness: 0.45, metalness: 0.55, side: THREE.DoubleSide });
      dome.rotation.y = 0.4;
      for (let i = 0; i < 6; i++)
        add(new THREE.TorusGeometry(3.43, 0.06, 6, 32, Math.PI), paint('#4f7a6c', { metal: 0.6, rough: 0.4 }), 0, 3.45, 0).rotation.y =
          (i / 6) * Math.PI + 0.25;
      add(new THREE.SphereGeometry(0.25, 12, 8), paint('#d4a84a', { metal: 0.8, rough: 0.3 }), 0, 6.9, 0);
      const brass = paint('#b08a4a', { metal: 0.85, rough: 0.35 });
      add(new THREE.CylinderGeometry(0.35, 0.5, 5, 18), brass, 1, 5.6, 0).rotation.z = -0.7;
      add(new THREE.TorusGeometry(0.52, 0.06, 6, 18).rotateY(Math.PI / 2), brass, 2.85, 7.15, 0).rotation.z = -0.7;
      // The door, arched, at the top of two steps.
      add(new THREE.BoxGeometry(1.2, 1.8, 0.2), wood('#4a3626'), 0, 1.4, 3.55);
      add(new THREE.CircleGeometry(0.6, 16, 0, Math.PI), wood('#4a3626'), 0, 2.3, 3.651);
      add(new THREE.BoxGeometry(1.8, 0.2, 0.8), stone('#a39d8e'), 0, 0.1, 4.5);
      postLamp(-1.4, 4.4, 1.5);
      break;
    }
    case 'garden': {
      // Bell jars round a raised round bed, each with a plant inside, and a potting bench.
      const glass = material('glass', '#d8f3ea');
      const bloom = ['#e86aa0', '#f2c14e', '#a77be0', '#f08a4b'];
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        const x = Math.cos(a) * 3.7;
        const z = Math.sin(a) * 3.7;
        const h = 1.2 + (i % 3) * 0.5;
        add(new THREE.CylinderGeometry(0.72, 0.72, 0.18, 20), stone('#9d978a'), x, 0.09, z);
        add(new THREE.CylinderGeometry(0.6, 0.6, h, 24, 1, true), glass, x, h / 2 + 0.18, z).userData.noShadow = true;
        add(new THREE.SphereGeometry(0.62, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2), glass, x, h + 0.18, z).userData.noShadow = true;
        add(
          new THREE.TorusGeometry(0.62, 0.035, 6, 24).rotateX(Math.PI / 2),
          paint('#b08a4a', { metal: 0.8, rough: 0.35 }),
          x,
          h + 0.18,
          z,
        );
        add(new THREE.SphereGeometry(0.1, 10, 8), paint('#b08a4a', { metal: 0.8, rough: 0.35 }), x, h + 0.86, z);
        add(new THREE.CylinderGeometry(0.03, 0.03, h * 0.5, 5), leaf('#5f9a4c'), x, h * 0.25 + 0.18, z);
        for (let k = 0; k < 4; k++)
          add(
            new THREE.SphereGeometry(0.16, 8, 6),
            leaf('#5f9a4c'),
            x + Math.cos(k * 1.7) * 0.2,
            0.3 + k * 0.12,
            z + Math.sin(k * 1.7) * 0.2,
          ).scale.set(1, 0.4, 1.6);
        add(new THREE.IcosahedronGeometry(0.3, 1), paint(bloom[i % 4]), x, h * 0.55 + 0.18, z);
      }
      add(new THREE.CylinderGeometry(1.8, 1.9, 0.5, 28), stone('#a39d8e'), 0, 0.25);
      add(new THREE.CylinderGeometry(1.65, 1.65, 0.1, 28), paint('#4a3a2a', { rough: 1 }), 0, 0.5);
      for (let k = 0; k < 9; k++) {
        const a = r('bed' + k) * Math.PI * 2;
        const d = r('bedd' + k) * 1.3;
        add(
          new THREE.IcosahedronGeometry(0.28 + r('beds' + k) * 0.2, 1),
          leaf(k % 2 ? '#5f9a4c' : '#4f8a42'),
          Math.cos(a) * d,
          0.7,
          Math.sin(a) * d,
        );
        if (k % 2) add(new THREE.IcosahedronGeometry(0.12, 0), paint(bloom[k % 4]), Math.cos(a) * d, 1.0, Math.sin(a) * d);
      }
      const bench = new THREE.Group();
      bench.position.set(0, 0, -5.4);
      g.add(bench);
      add(new THREE.BoxGeometry(2.2, 0.1, 0.7), wood('#8a6a4a'), 0, 0.85, 0, bench);
      for (const [x, z] of [
        [-1, -0.3],
        [1, -0.3],
        [-1, 0.3],
        [1, 0.3],
      ])
        add(new THREE.BoxGeometry(0.1, 0.85, 0.1), wood('#6a5038'), x, 0.42, z, bench);
      for (let k = 0; k < 4; k++) {
        add(new THREE.CylinderGeometry(0.14, 0.1, 0.22, 10), paint('#b8653f'), -0.75 + k * 0.5, 1.01, 0, bench);
        add(new THREE.IcosahedronGeometry(0.15, 1), leaf('#5f9a4c'), -0.75 + k * 0.5, 1.2, 0, bench);
      }
      break;
    }
    case 'market': {
      // Four stalls in a gentle arc under striped awnings, goods on the counters, crates and barrels about,
      // and a string of lamps between two tall poles.
      const cloths = ['#c4553d', '#3d7fb4', '#c49a3d', '#5a9a5a'];
      const goods = ['#d6b15e', '#e86aa0', '#4a5bd6', '#e0703a', '#8bc34a'];
      for (let i = 0; i < 4; i++) {
        const stall = new THREE.Group();
        const u = i - 1.5;
        stall.position.set(u * 3.1, 0, -Math.abs(u) * 0.7);
        stall.rotation.y = -u * 0.12;
        g.add(stall);
        add(new THREE.BoxGeometry(2.3, 0.95, 1.1), wood('#8a6a4a'), 0, 0.48, 0, stall);
        add(new THREE.BoxGeometry(2.4, 0.08, 1.2), wood('#6a5038'), 0, 0.98, 0, stall);
        for (const s of [-1.1, 1.1])
          for (const z of [-0.55, 0.55])
            add(new THREE.CylinderGeometry(0.05, 0.05, z < 0 ? 2.6 : 2.2, 8), wood('#5a4030'), s, z < 0 ? 1.3 : 1.1, z, stall);
        const roof = add(new THREE.PlaneGeometry(2.7, 1.6), awning(cloths[i]), 0, 2.4, 0.1, stall);
        roof.rotation.x = -Math.PI / 2 + 0.28;
        // A scalloped edge along the front.
        for (let k = 0; k < 7; k++)
          add(new THREE.CircleGeometry(0.2, 10, Math.PI, Math.PI), awning(cloths[i]), -1.2 + k * 0.4, 2.2, 0.88, stall);
        for (let k = 0; k < 5; k++) {
          const c = goods[(i + k) % goods.length];
          if (k % 2) add(new THREE.CylinderGeometry(0.1, 0.1, 0.24, 10), paint(c, { rough: 0.3 }), -0.8 + k * 0.4, 1.14, 0.1, stall);
          else
            for (let q = 0; q < 3; q++)
              add(new THREE.SphereGeometry(0.1, 8, 6), paint(c), -0.8 + k * 0.4 + (q - 1) * 0.11, 1.12 + (q === 1 ? 0.1 : 0), 0.15, stall);
        }
        add(new THREE.BoxGeometry(0.5, 0.25, 0.4), wood('#9a7a52'), 0.6, 1.14, -0.2, stall);
      }
      crate(-6.3, 0.6, 0, 0.6, 0.3);
      crate(-6.4, 1.3, 0, 0.55, -0.2);
      crate(-6.35, 0.9, 0.6, 0.5, 0.5);
      barrel(6.2, 0.8);
      barrel(6.7, 0.1);
      crate(6.0, -0.6, 0, 0.55, 0.4);
      // The string of lamps.
      const poles: Array<[number, number]> = [
        [-5.6, 1.6],
        [5.6, 1.6],
      ];
      for (const [x, z] of poles) add(new THREE.CylinderGeometry(0.08, 0.1, 3.8, 8), wood('#5a4030'), x, 1.9, z);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-5.6, 3.7, 1.6),
        new THREE.Vector3(-2.8, 3.25, 1.75),
        new THREE.Vector3(0, 3.1, 1.8),
        new THREE.Vector3(2.8, 3.25, 1.75),
        new THREE.Vector3(5.6, 3.7, 1.6),
      ]);
      add(new THREE.TubeGeometry(curve, 40, 0.015, 4), paint('#2a2522'));
      const bulbs = [lamp(night), lamp(night, '#ffd9a0', '#ff9a52')];
      for (let i = 1; i < 12; i++) {
        const p = curve.getPoint(i / 12);
        add(new THREE.SphereGeometry(0.13, 10, 8), bulbs[i % 2], p.x, p.y - 0.14, p.z);
      }
      break;
    }
    case 'library': {
      // A reading nook of driftwood: shelves in a half ring under a slatted pergola hung with vines, an armchair,
      // a little table with a lamp, and books stacked about.
      const drift = wood('#9a8a74');
      const spines = ['#a34a44', '#3a7a5a', '#46609a', '#c9933a', '#7a4b8a', '#d8cfb8'];
      for (let i = 0; i < 5; i++) {
        const a = Math.PI + (i / 4) * Math.PI; // a half ring behind the middle
        const shelf = new THREE.Group();
        shelf.position.set(Math.cos(a) * 3.8, 0, Math.sin(a) * 3.8 * 0.85);
        shelf.rotation.y = -a - Math.PI / 2;
        g.add(shelf);
        // An open case: back, sides, top, and a board under each row of books.
        add(new THREE.BoxGeometry(2.1, 3, 0.04), paint('#3a2a1e'), 0, 1.5, -0.3, shelf);
        add(new THREE.BoxGeometry(2.1, 3, 0.05), drift, 0, 1.5, -0.345, shelf); // driftwood boards on the back
        for (const x of [-1.01, 1.01]) add(new THREE.BoxGeometry(0.08, 3, 0.7), wood('#6e4f36'), x, 1.5, 0, shelf);
        add(new THREE.BoxGeometry(2.2, 0.1, 0.76), wood('#6e4f36'), 0, 3.02, 0, shelf);
        for (let row = 0; row < 4; row++) {
          add(new THREE.BoxGeometry(1.95, 0.06, 0.66), wood('#6e4f36'), 0, 0.2 + row * 0.7, 0, shelf);
          let x = -0.85;
          let k = 0;
          while (x < 0.8) {
            const w = 0.09 + r(`bw${i}${row}${k}`) * 0.08;
            const h = 0.4 + r(`bh${i}${row}${k}`) * 0.2;
            const b = add(
              new THREE.BoxGeometry(w, h, 0.45),
              paint(spines[Math.floor(r(`bc${i}${row}${k}`) * spines.length)]),
              x + w / 2,
              0.23 + row * 0.7 + h / 2,
              0.02,
              shelf,
            );
            if (r(`bl${i}${row}${k}`) > 0.9) b.rotation.z = 0.25;
            x += w + 0.015;
            k++;
          }
        }
      }
      // The pergola: four posts, two beams, slats across, vines on the posts.
      for (const [x, z] of [
        [-4.7, -4.1],
        [4.7, -4.1],
        [-4.7, 2.1],
        [4.7, 2.1],
      ]) {
        add(new THREE.CylinderGeometry(0.14, 0.17, 3.9, 8), drift, x, 1.95, z);
        for (let k = 0; k < 4; k++)
          add(
            new THREE.IcosahedronGeometry(0.3, 1),
            leaf(k % 2 ? '#4e7d3a' : '#5f9a4c'),
            x + (r(`v${x}${z}${k}`) - 0.5) * 0.3,
            0.8 + k * 0.85,
            z + 0.1,
          );
      }
      for (const z of [-4.1, 2.1]) add(new THREE.BoxGeometry(10, 0.22, 0.22), drift, 0, 3.95, z);
      for (let k = 0; k < 10; k++) add(new THREE.BoxGeometry(0.14, 0.14, 7), drift, -4.5 + k * 1.0, 4.13, -1);
      for (let k = 0; k < 7; k++)
        add(
          new THREE.IcosahedronGeometry(0.45, 1),
          leaf(k % 2 ? '#557d3e' : '#4e7d3a'),
          -4 + r('tv' + k) * 8,
          4.3,
          -3.6 + r('tz' + k) * 5,
        ).scale.y = 0.45;
      // The armchair, the table and its lamp, and books on the ground.
      const chair = new THREE.Group();
      chair.position.set(-1.2, 0, 0.2);
      chair.rotation.y = 0.5;
      g.add(chair);
      const plush = paint('#7a3b3b', { rough: 0.95 });
      add(new THREE.BoxGeometry(1.1, 0.45, 1), plush, 0, 0.35, 0, chair);
      add(new THREE.BoxGeometry(1.1, 0.9, 0.25), plush, 0, 0.8, -0.45, chair);
      for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.22, 0.4, 1), plush, s * 0.55, 0.65, 0, chair);
      add(new THREE.CylinderGeometry(0.4, 0.4, 0.06, 18), wood('#6a5038'), 0.4, 0.72, 0.6);
      add(new THREE.CylinderGeometry(0.06, 0.08, 0.7, 8), wood('#6a5038'), 0.4, 0.36, 0.6);
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 6), paint('#3b3430', { metal: 0.5 }), 0.5, 0.95, 0.6);
      add(new THREE.CylinderGeometry(0.1, 0.2, 0.2, 12, 1, true), lamp(night), 0.5, 1.2, 0.6);
      for (let k = 0; k < 4; k++)
        add(new THREE.BoxGeometry(0.45, 0.09, 0.32), paint(spines[k % spines.length]), 1.4, 0.05 + k * 0.09, -0.4).rotation.y =
          r('st' + k) * 0.6;
      break;
    }
    case 'tower': {
      // A lighthouse: striped tower on a stone base, a door and small windows, a railed gallery and a glass lantern room.
      add(new THREE.CylinderGeometry(2.2, 2.5, 0.9, 24), stone('#9d978a'), 0, 0.45);
      add(new THREE.CylinderGeometry(0.75, 1.25, 13.2, 24), plaster(), 0, 7.5);
      for (let i = 0; i < 4; i++) {
        const y = 2.4 + i * 3;
        const rad = 1.25 - ((y - 0.9) / 13.2) * 0.5;
        add(new THREE.CylinderGeometry(rad - 0.04, rad + 0.04, 0.9, 24), material('matte', '#b2463c'), 0, y, 0);
      }
      add(new THREE.BoxGeometry(0.7, 1.3, 0.2), wood('#4a3626'), 0, 1.55, 1.22).rotation.x = -0.04;
      for (let i = 0; i < 4; i++) {
        const y = 4 + i * 2.8;
        const a = i * 1.9;
        const rad = 1.25 - ((y - 0.9) / 13.2) * 0.5 + 0.02;
        add(new THREE.BoxGeometry(0.3, 0.45, 0.08), lamp(night, '#f3d79a'), Math.sin(a) * rad, y, Math.cos(a) * rad).rotation.y = a;
      }
      const iron = paint('#3a3a3a', { metal: 0.6, rough: 0.45 });
      add(new THREE.CylinderGeometry(1.5, 1.2, 0.3, 24), iron, 0, 14.2);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        add(new THREE.CylinderGeometry(0.025, 0.025, 0.7, 4), iron, Math.cos(a) * 1.42, 14.7, Math.sin(a) * 1.42);
      }
      add(new THREE.TorusGeometry(1.42, 0.035, 4, 32).rotateX(Math.PI / 2), iron, 0, 15.05);
      add(new THREE.CylinderGeometry(0.85, 0.85, 1.3, 16, 1, true), material('glass', '#e8f4f6'), 0, 15.0).userData.noShadow = true;
      const beacon = new THREE.MeshStandardMaterial({ color: '#ff6b5a', emissive: new THREE.Color('#ff3a2a'), emissiveIntensity: 1 });
      night.beacon = beacon;
      add(new THREE.SphereGeometry(0.5, 16, 12), beacon, 0, 14.95);
      add(new THREE.ConeGeometry(1.1, 1, 24), iron, 0, 16.15);
      add(new THREE.SphereGeometry(0.15, 10, 8), iron, 0, 16.75);
      for (let i = 0; i < 6; i++) {
        const a = r('tr' + i) * Math.PI * 2;
        add(new THREE.DodecahedronGeometry(0.5 + r('trs' + i) * 0.5, 1), rock(), Math.cos(a) * 3, 0.2, Math.sin(a) * 3).scale.y = 0.6;
      }
      break;
    }
    case 'gallery': {
      // A little pavilion of a gallery: a plinth with steps, three walls hung with Murmel's work, columns across the
      // open front, a pitched roof, a bench to sit on and planters by the door.
      const wall = plaster();
      add(new THREE.BoxGeometry(10, 0.4, 7.4), stone('#c9c2b2'), 0, 0.2, 0);
      add(new THREE.BoxGeometry(4, 0.27, 0.5), stone('#c9c2b2'), 0, 0.135, 3.95);
      add(new THREE.BoxGeometry(4, 0.13, 0.45), stone('#c9c2b2'), 0, 0.065, 4.4);
      add(new THREE.BoxGeometry(9, 4, 0.4), wall, 0, 2.4, -3);
      add(new THREE.BoxGeometry(0.4, 4, 6.2), wall, -4.5, 2.4, 0);
      add(new THREE.BoxGeometry(0.4, 4, 6.2), wall, 4.5, 2.4, 0);
      add(new THREE.BoxGeometry(9.4, 0.18, 6.6), wood('#b89a76'), 0, 0.45, 0);
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        const x = i * 1.9 + (i > 0 ? 0.3 : -0.3);
        add(new THREE.CylinderGeometry(0.2, 0.24, 4, 16), wall, x, 2.4, 3.0);
        add(new THREE.BoxGeometry(0.55, 0.18, 0.55), stone('#c9c2b2'), x, 0.6, 3.0);
        add(new THREE.BoxGeometry(0.55, 0.18, 0.55), stone('#c9c2b2'), x, 4.35, 3.0);
      }
      add(new THREE.BoxGeometry(9.8, 0.45, 7), wall, 0, 4.65, 0);
      // The roof: two slopes and gable ends.
      const roofMat = photo('slate', '#7d8b9a', { strength: 0.35 });
      for (const s of [-1, 1]) {
        const slope = add(new THREE.BoxGeometry(10.6, 0.2, 4.3), roofMat, 0, 5.75, s * 1.85);
        slope.rotation.x = s * 0.5;
      }
      const gable = new THREE.Shape([new THREE.Vector2(-3.5, 0), new THREE.Vector2(3.5, 0), new THREE.Vector2(0, 1.75)]);
      for (const x of [-4.9, 4.9])
        add(new THREE.ExtrudeGeometry(gable, { depth: 0.2, bevelEnabled: false }).rotateY(Math.PI / 2), wall, x - 0.1, 4.85, 0);
      add(new THREE.BoxGeometry(10.8, 0.2, 0.25), paint('#4a5664'), 0, 6.75, 0);
      for (let i = 0; i < 3; i++) {
        add(new THREE.BoxGeometry(2.5, 2.5, 0.08), wood('#3a2f25'), (i - 1) * 2.9, 2.6, -2.78);
        // Art faces +Z; PlaneGeometry UVs keep the image upright.
        const frame = add(
          new THREE.PlaneGeometry(2.2, 2.2),
          new THREE.MeshStandardMaterial({ color: '#f8f6f0' }),
          (i - 1) * 2.9,
          2.6,
          -2.72,
        );
        frame.userData.keep = true;
        night.frames.push(frame);
        add(new THREE.BoxGeometry(0.3, 0.1, 0.25), lamp(night, '#fff3d6', '#ffe0a0'), (i - 1) * 2.9, 4.05, -2.6);
      }
      // The side walls (#266): three smaller frames each, for the next beings' work, after the back wall's three.
      for (const side of [-1, 1]) {
        for (let i = 0; i < 3; i++) {
          const z = (i - 1) * 1.95;
          add(new THREE.BoxGeometry(0.08, 1.95, 1.95), wood('#3a2f25'), side * 4.26, 2.6, z);
          const frame = add(new THREE.PlaneGeometry(1.7, 1.7), new THREE.MeshStandardMaterial({ color: '#f8f6f0' }), side * 4.2, 2.6, z);
          frame.rotation.y = -side * (Math.PI / 2); // facing into the room
          frame.userData.keep = true;
          night.frames.push(frame);
          add(new THREE.BoxGeometry(0.25, 0.1, 0.3), lamp(night, '#fff3d6', '#ffe0a0'), side * 4.1, 3.75, z);
        }
      }
      add(new THREE.BoxGeometry(2.4, 0.12, 0.6), wood('#6a5038'), 0, 0.95, 0.6);
      for (const x of [-1, 1]) add(new THREE.BoxGeometry(0.12, 0.45, 0.5), wood('#6a5038'), x, 0.72, 0.6);
      for (const x of [-3.4, 3.4]) {
        add(new THREE.CylinderGeometry(0.4, 0.32, 0.6, 14), paint('#b8653f'), x, 0.3, 4.6);
        add(new THREE.IcosahedronGeometry(0.55, 2), leaf('#4f7a45'), x, 1.0, 4.6);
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
      return; // the being's own design stays as it built it
    }
  }
  mergeStatic(g);
}
