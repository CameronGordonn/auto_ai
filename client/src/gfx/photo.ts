// Photographic surfaces (bark, rock, stone wall, plaster, slate, planks): small CC0 textures from Poly Haven
// (see photo/CREDITS.md), wrapped onto any shape by projecting them from three sides in world space, so a plank
// or a stone keeps its real size whatever box, cylinder or merged mesh it lands on.
import * as THREE from 'three';
import barkColor from './photo/bark_color.jpg?url';
import barkNormal from './photo/bark_normal.jpg?url';
import planksColor from './photo/planks_color.jpg?url';
import planksNormal from './photo/planks_normal.jpg?url';
import plasterColor from './photo/plaster_color.jpg?url';
import plasterNormal from './photo/plaster_normal.jpg?url';
import rockColor from './photo/rock_color.jpg?url';
import rockNormal from './photo/rock_normal.jpg?url';
import slateColor from './photo/slate_color.jpg?url';
import slateNormal from './photo/slate_normal.jpg?url';
import stonewallColor from './photo/stonewall_color.jpg?url';
import stonewallNormal from './photo/stonewall_normal.jpg?url';

export type PhotoKind = 'bark' | 'planks' | 'plaster' | 'rock' | 'slate' | 'stonewall';

/** Each surface's files, and how many world units one copy of its texture covers. */
/** `bright` lifts a photo that came out darker than the island's light wants; a tint can only darken it. */
const SURFACES: Record<PhotoKind, { color: string; normal: string; size: number; normalScale: number; roughness: number; bright: number }> =
  {
    bark: { color: barkColor, normal: barkNormal, size: 1.6, normalScale: 1.2, roughness: 0.95, bright: 1.1 },
    planks: { color: planksColor, normal: planksNormal, size: 2.2, normalScale: 0.8, roughness: 0.85, bright: 1.2 },
    plaster: { color: plasterColor, normal: plasterNormal, size: 3, normalScale: 0.6, roughness: 0.95, bright: 1.3 },
    rock: { color: rockColor, normal: rockNormal, size: 3.2, normalScale: 1.1, roughness: 0.95, bright: 1.25 },
    slate: { color: slateColor, normal: slateNormal, size: 2.4, normalScale: 1, roughness: 0.75, bright: 1.1 },
    stonewall: { color: stonewallColor, normal: stonewallNormal, size: 3.2, normalScale: 1.1, roughness: 0.92, bright: 1.1 },
  };

const textures = new Map<string, THREE.Texture>();
function load(url: string, color: boolean): THREE.Texture {
  let t = textures.get(url);
  if (t) return t;
  // Outside a browser (tests) there is nothing to load an image with; any texture will do there.
  t = typeof document === 'undefined' ? new THREE.Texture() : new THREE.TextureLoader().load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  textures.set(url, t);
  return t;
}

const TRI_VERT = /* glsl */ `
#include <project_vertex>
mat4 triM = modelMatrix;
#ifdef USE_INSTANCING
  triM = modelMatrix * instanceMatrix;
#endif
vTriPos = (triM * vec4(transformed, 1.0)).xyz;
vTriN = normalize(mat3(triM) * objectNormal);`;

const TRI_MAP = /* glsl */ `
vec3 triW = pow(abs(normalize(vTriN)), vec3(4.0));
triW /= triW.x + triW.y + triW.z;
vec3 tp = vTriPos / triSize;
vec4 triC = texture2D(map, tp.zy) * triW.x + texture2D(map, tp.xz) * triW.y + texture2D(map, tp.xy) * triW.z;
diffuseColor *= triC;`;

// Whiteout blending of the three projected normal maps (after Ben Golus), then into view space.
const TRI_NORMAL = /* glsl */ `
vec3 triN = normalize(vTriN);
vec3 nX = texture2D(normalMap, tp.zy).xyz * 2.0 - 1.0;
vec3 nY = texture2D(normalMap, tp.xz).xyz * 2.0 - 1.0;
vec3 nZ = texture2D(normalMap, tp.xy).xyz * 2.0 - 1.0;
nX.xy *= triNormalScale; nY.xy *= triNormalScale; nZ.xy *= triNormalScale;
nX = vec3(nX.xy + triN.zy, abs(nX.z) * triN.x);
nY = vec3(nY.xy + triN.xz, abs(nY.z) * triN.y);
nZ = vec3(nZ.xy + triN.xy, abs(nZ.z) * triN.z);
vec3 triWorldN = normalize(nX.zyx * triW.x + nY.xzy * triW.y + nZ.xyz * triW.z);
normal = normalize((viewMatrix * vec4(triWorldN, 0.0)).xyz);`;

/** Give a material with a map and a normal map world-space, three-sided projection of both. */
export function triplanar(mat: THREE.MeshStandardMaterial, size: number, normalScale: number): void {
  const before = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    shader.uniforms.triSize = { value: size };
    shader.uniforms.triNormalScale = { value: normalScale };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTriPos;\nvarying vec3 vTriN;')
      .replace('#include <project_vertex>', TRI_VERT);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float triSize;\nuniform float triNormalScale;\nvarying vec3 vTriPos;\nvarying vec3 vTriN;',
      )
      .replace('#include <map_fragment>', TRI_MAP)
      .replace('#include <normal_fragment_maps>', TRI_NORMAL);
  };
  mat.customProgramCacheKey = () => `${key()}|tri`;
}

/** A new (unshared) photographic material, for one that will have its own shader changes, like swaying in the wind. */
export function photoMaterial(kind: PhotoKind, tint = '#ffffff', strength = 0.5, scale = 1): THREE.MeshStandardMaterial {
  const s = SURFACES[kind];
  const color = new THREE.Color('#ffffff').lerp(new THREE.Color(tint), strength).multiplyScalar(s.bright);
  const m = new THREE.MeshStandardMaterial({ color, map: load(s.color, true), normalMap: load(s.normal, false), roughness: s.roughness });
  triplanar(m, s.size * scale, s.normalScale);
  return m;
}

const cache = new Map<string, THREE.MeshStandardMaterial>();
/**
 * A photographic surface, lightly tinted toward a colour (the photo's own colour shows through), shared by
 * kind and tint so a landmark's parts merge. `scale` makes the texture bigger or smaller than life.
 */
export function photo(kind: PhotoKind, tint = '#ffffff', opts: { strength?: number; scale?: number } = {}): THREE.MeshStandardMaterial {
  const strength = opts.strength ?? 0.5;
  const scale = opts.scale ?? 1;
  const key = `${kind}|${tint}|${strength}|${scale}`;
  let m = cache.get(key);
  if (m) return m;
  m = photoMaterial(kind, tint, strength, scale);
  cache.set(key, m);
  return m;
}
