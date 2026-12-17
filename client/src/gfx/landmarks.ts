// The island's places, each built from simple shapes but with enough small things about it (doors, lamps, crates,
// lily pads, railings) to read as somewhere lived in. Each is merged into a few meshes afterwards (merge.ts).
import * as THREE from 'three';
import type { Location } from '../../../shared/types';
import { buildDesign } from './materials';
import { mergeStatic } from './merge';
import { landmarkKit } from './landmark-kit';
import { burrow, garden, steps, water } from './landmarks-natural';
import { gallery, library, market, observatory, tower } from './landmarks-built';

/** Things in the places that the day/night cycle and the gallery change later. */
export interface Refs {
  lanterns: THREE.MeshStandardMaterial[];
  beacon: THREE.MeshStandardMaterial | null;
  water: THREE.MeshStandardMaterial | null;
  frames: THREE.Mesh[];
}

export function buildLandmark(l: Location, g: THREE.Group, night: Refs): void {
  const k = landmarkKit(l, g, night);
  // Places with an open front (the reading nook, the gallery) turn it toward the middle of the island, where
  // visitors come from; the rest keep their own turn.
  if (l.kind === 'library' || l.kind === 'gallery') g.rotation.y = Math.atan2(-l.position[0], -l.position[2]);

  switch (l.kind) {
    case 'burrow':
      burrow(k);
      break;
    case 'water':
      water(k);
      break;
    case 'steps':
      steps(k);
      break;
    case 'observatory':
      observatory(k);
      break;
    case 'garden':
      garden(k);
      break;
    case 'market':
      market(k);
      break;
    case 'library':
      library(k);
      break;
    case 'tower':
      tower(k);
      break;
    case 'gallery':
      gallery(k);
      break;
    case 'clearing': {
      const { add, waterMat, poolGeometry, ringOfStones } = k;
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
