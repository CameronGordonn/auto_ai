// The island's built places (split from landmarks.ts, #180): the observatory, market, reading nook, tower and gallery.
import * as THREE from 'three';
import { material } from './materials';
import { photo } from './photo';
import { awning, lamp, paint, type Kit } from './landmark-kit';

export function observatory(k: Kit): void {
  const { night, add, wood, stone, postLamp } = k;
  // A round stone tower on a plinth, windows round it, a ribbed copper dome open to the sky, a brass telescope.
  add(new THREE.CylinderGeometry(4.1, 4.3, 0.5, 40), stone('#a39d8e'), 0, 0.25);
  add(new THREE.CylinderGeometry(3.4, 3.6, 3.2, 40), stone('#bdb6a6'), 0, 1.85);
  add(new THREE.TorusGeometry(3.45, 0.14, 8, 48).rotateX(Math.PI / 2), stone('#9d978a'), 0, 3.45);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.6;
    const w = add(new THREE.BoxGeometry(0.55, 0.9, 0.1), lamp(night, '#f3d79a', '#ffb347'), Math.cos(a) * 3.52, 2.2, Math.sin(a) * 3.52);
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
}

export function market(k: Kit): void {
  const { g, night, add, wood, crate, barrel } = k;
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
}

export function library(k: Kit): void {
  const { g, night, r, add, wood, leaf } = k;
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
}

export function tower(k: Kit): void {
  const { night, r, add, wood, stone, rock, plaster } = k;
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
}

export function gallery(k: Kit): void {
  const { night, add, wood, stone, plaster, leaf } = k;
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
    const frame = add(new THREE.PlaneGeometry(2.2, 2.2), new THREE.MeshStandardMaterial({ color: '#f8f6f0' }), (i - 1) * 2.9, 2.6, -2.72);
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
}
