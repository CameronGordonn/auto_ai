// The season's colour on the island's greens (grass, leaves, the ground), and snow lying on them in winter.
// Shared uniforms, so weather.ts can move every material at once, and smoothly, with no recompiles.
import * as THREE from 'three';
import type { Season } from '../../../shared/types';

export const seasonUniforms = {
  /** What the greens are multiplied by: fresh in spring, dry in summer, ochre in autumn, muted in winter. */
  uSeasonTint: { value: new THREE.Color(1, 1, 1) },
  /** 0..1: how much snow lies on the ground. */
  uSnowCover: { value: 0 },
};

/** The tint for each season. Only green parts take it, so paths, sand and stone keep their own colours. */
export const SEASON_TINT: Record<Season, THREE.Color> = {
  spring: new THREE.Color(0.98, 1.06, 0.88),
  summer: new THREE.Color(1.08, 1.02, 0.78),
  autumn: new THREE.Color(2.1, 0.92, 0.3),
  winter: new THREE.Color(0.92, 0.9, 0.86),
};

/** Give a material the season's colour, and snow that covers it by `snow` (0..1) at full cover. */
export function addSeason(mat: THREE.Material, snow: number) {
  const before = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${key()}|season${snow}`;
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    shader.uniforms.uSeasonTint = seasonUniforms.uSeasonTint;
    shader.uniforms.uSnowCover = seasonUniforms.uSnowCover;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSeasonTint;\nuniform float uSnowCover;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float green = clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) * 10.0, 0.0, 1.0);
          vec3 tinted = diffuseColor.rgb * uSeasonTint;
          float grey = dot(tinted, vec3(0.3, 0.59, 0.11));
          diffuseColor.rgb = mix(diffuseColor.rgb, tinted, green);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.94) * (0.75 + grey * 0.5), uSnowCover * ${snow.toFixed(2)});
        }`,
      );
  };
}
