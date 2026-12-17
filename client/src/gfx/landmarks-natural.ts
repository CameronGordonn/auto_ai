// The island's natural places (split from landmarks.ts, #180): the burrow, the pool, the steps and the garden.
import * as THREE from 'three';
import { material } from './materials';
import { photo } from './photo';
import { lamp, paint, type Kit } from './landmark-kit';

export function burrow(k: Kit): void {
  const { night, r, add, wood, stone, leaf, mushroom, fern } = k;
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
}

export function water(k: Kit): void {
  const { g, r, add, wood, leaf, waterMat, poolGeometry, ringOfStones } = k;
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
    add(new THREE.BoxGeometry(1.3, 0.08, 0.36), wood('#8a7058'), 0, 0.32, 6.6 - k * 0.42, jetty).rotation.z = (r('pl' + k) - 0.5) * 0.04;
  for (const [x, z] of [
    [-0.6, 6.4],
    [0.6, 6.4],
    [-0.6, 4.6],
    [0.6, 4.6],
  ])
    add(new THREE.CylinderGeometry(0.07, 0.07, 0.7, 6), wood('#6a5442'), x, 0.1, z, jetty);
}

export function steps(k: Kit): void {
  const { r, add, stone, leaf, fern, postLamp } = k;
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
}

export function garden(k: Kit): void {
  const { g, r, add, wood, stone, leaf } = k;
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
    add(new THREE.TorusGeometry(0.62, 0.035, 6, 24).rotateX(Math.PI / 2), paint('#b08a4a', { metal: 0.8, rough: 0.35 }), x, h + 0.18, z);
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
}
