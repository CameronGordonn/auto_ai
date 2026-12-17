/// <reference types="vite/client" />
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { MURMEL } from '../../shared/beings';
import { footprint, type XZ } from '../../shared/spots';
import type { AgentState, BeingBody, ClientMessage, Item, ServerMessage, Weather, WorldEvent, WorldSnapshot } from '../../shared/types';
import { applyMoves, castOf, formKey, hearerOf } from './beings';
import { audioReady, enableAudio, playScore, type Score } from './music';
import { buildCreature, type Creature } from './creature/builder';
import { contactShadow } from './creature/shadow';
import { fadeUp } from './gfx/textures';
import { helloText } from './hello';
import { MiniMap } from './minimap';
import { ReplayPlayer } from './replay';
import { showAdoptOffer } from './adopt';
import { CameraNav } from './nav';
import { buildWorld, type Quality, type WorldView } from './scene';
import { islandTheme, nightAt, type IslandTheme } from './theme';
import { touchJoystick } from './touch';
import { eyeHeight, WALK, Walker, type Circle, type WalkInput, type WalkWorld } from './walk';
import { climbAt, HANDOFF_S, handoff, IslandClock, type LandmarkUse, USE_S, usePose, wanderPose } from './wander';
import { host } from './panel/host';
import { loadAbilities, loadBeliefs, loadFollowLinks, loadJournal, loadWallet } from './panel/pages';
import { hasTab, inStream, showBeing, shownBeing } from './panel/whose';
import { glassLook } from './gfx/glass';
import { activeTab, wireTabs } from './panel/tabs';
import { loadGallery, loadListings, loadStudio, refreshStudio, sharedWork } from './panel/studio';
import { KEEPER_DEVICE, report } from './ui/clicks';
import { retryDelay, waitingNote } from './ui/retry';
import { type Box, tagUnderNav, viewShift, visibleBox } from './ui/viewbox';
import { $, esc, fmtTime, safeUrl, toast, unhide } from './ui/dom';

/** Per-browser preferences. Storage can be blocked (private windows), so every access is guarded. */
const pref = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage blocked */
    }
  },
};
const touchScreen = matchMedia('(pointer: coarse)').matches;
document.body.classList.toggle('touch', touchScreen);

// ---------- renderer ----------
const stage = $('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
// three r187 dropped PCFSoftShadowMap and swaps in PCFShadowMap on the first frame; asking for it outright means
// shaders compiled ahead of that frame (#249) are the ones it uses.
renderer.shadowMap.type = THREE.PCFShadowMap;
// Neutral tone mapping keeps the island's greens and blues true; ACES washed them toward pastel grey.
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1;

/** Graphics quality: remembered per browser; phones and small screens start on low. */
const quality: Quality = (() => {
  const q = pref.get('quality');
  if (q === 'high' || q === 'low') return q;
  return innerWidth < 720 || touchScreen ? 'low' : 'high';
})();
if (quality === 'low') renderer.setPixelRatio(1);
// Glass doesn't refract on the low tier: that costs a second drawing of the whole island every frame (#249).
glassLook.refract = quality === 'high';
stage.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.domElement.style.position = 'absolute';
labels.domElement.style.top = '0';
labels.domElement.style.pointerEvents = 'none';
stage.appendChild(labels.domElement);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
camera.position.set(30, 28, 40);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 6;
controls.maxDistance = 135;

let world: WorldView | null = null;

// The part of the screen the island shows through, between the buttons and the panel (#250): measured when the layout
// changes, never per frame. The camera centres on its middle, so the being isn't hidden under the panel.
let viewBox: Box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
let narrowView = innerWidth <= 720;
const shownShift: [number, number] = [0, 0];
let shiftDirty = true;
function measureView() {
  const panel = $('panel');
  let navBottom = $('nav-buttons').getBoundingClientRect().bottom;
  // The map's corner counts while it is small; opened large, it is a passing overlay, so the view doesn't jump.
  if (!document.body.classList.contains('map-open')) navBottom = Math.max(navBottom, $('map-slot').getBoundingClientRect().bottom);
  // On a phone the offer to replay the day sits just under the buttons, while it shows.
  const offer = document.getElementById('replay-offer');
  if (innerWidth <= 720 && offer && !offer.hidden) navBottom = Math.max(navBottom, offer.getBoundingClientRect().bottom);
  narrowView = innerWidth <= 720;
  viewBox = visibleBox({
    width: innerWidth,
    height: innerHeight,
    narrow: narrowView,
    panelOpen: !document.body.classList.contains('panel-closed'),
    panelLeft: panel.offsetLeft,
    panelTop: panel.offsetTop,
    navBottom,
  });
}

/**
 * While the camera follows the being, the room its tag needs over the point looked at, in pixels: from the being up to
 * the tag's anchor, plus the tag itself. The shift moves both alike, so this doesn't depend on it.
 */
const lookAt = new THREE.Vector3();
const tagTop = new THREE.Vector3();
function roomAbove(): number {
  if (!creature || !nav.following || tagEl.hidden) return 0;
  lookAt.copy(controls.target).project(camera);
  tag.getWorldPosition(tagTop).project(camera);
  const gap = ((tagTop.y - lookAt.y) / 2) * innerHeight; // screen y runs up here
  return Math.max(0, gap) + (tagHeights.get(tagEl) ?? 80) + 8;
}

/** Slide the camera's picture toward centring the visible box, easing as the panel opens or closes. */
function stepViewShift(dt: number) {
  const [tx, ty] = walker.active ? [0, 0] : viewShift(innerWidth, innerHeight, viewBox, narrowView ? roomAbove() : 0);
  const k = 1 - Math.exp(-dt * 8);
  const next: [number, number] = [shownShift[0] + (tx - shownShift[0]) * k, shownShift[1] + (ty - shownShift[1]) * k];
  for (const i of [0, 1]) if (Math.abs(next[i] - (i ? ty : tx)) < 0.5) next[i] = i ? ty : tx;
  if (!shiftDirty && next[0] === shownShift[0] && next[1] === shownShift[1]) return;
  shiftDirty = false;
  [shownShift[0], shownShift[1]] = next;
  if (next[0] === 0 && next[1] === 0) camera.clearViewOffset();
  else camera.setViewOffset(innerWidth, innerHeight, next[0], next[1], innerWidth, innerHeight);
}

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h);
  world?.setSize(w, h);
  labels.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  measureView();
  shiftDirty = true;
}
addEventListener('resize', resize);
resize();
// The buttons and panel settle after fonts load and the map is drawn, and change as the sheet is pulled taller.
new ResizeObserver(() => measureView()).observe($('nav'));
new ResizeObserver(() => measureView()).observe($('panel'));
// The replay offer is made later (replay.ts); watch it once it is on the page, as it comes and goes.
queueMicrotask(() => {
  const offer = document.getElementById('replay-offer');
  if (offer) new ResizeObserver(() => measureView()).observe(offer);
});

// ---------- state ----------
let agent: AgentState | null = null;
let dayPhase = 0.5;
/** Dev builds only: ?phase=0.5 pins the time of day (0 midnight, 0.5 noon), to check how the island looks. */
const pinnedPhase = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('phase') ?? NaN) : NaN;
let creature: Creature | null = null;
let creatureFormKey = '';
/** Any other beings on the island (#218), drawn where they are; the camera, tag and replay follow Murmel. */
const othersShown = new Map<
  string,
  { body: BeingBody; creature: Creature; key: string; tag: CSS2DObject; tagEl: HTMLButtonElement; bubble: HTMLDivElement }
>();
/** What a being said in the last 20 seconds, shown in a bubble over it (Murmel's, and another's since #188). */
function showSaid(el: HTMLDivElement, said: { text: string; at: number } | null) {
  const fresh = said && Date.now() - said.at < 20_000;
  el.style.display = fresh ? '' : 'none';
  if (fresh) el.textContent = said!.text;
}
/** The being a visitor last clicked, if not Murmel: its words go there while the view stays near it (#187). */
function hearer(): string {
  const t = controls.target;
  const others = [...othersShown.values()].map(({ body: b, creature: c }) => ({
    id: b.id,
    x: c.group.position.x,
    z: c.group.position.z,
    born: b.mode !== 'unborn' && c.group.visible,
  }));
  const m = creature && agent && agent.mode !== 'unborn' ? { x: creature.group.position.x, z: creature.group.position.z } : null;
  return hearerOf(nav.following, { x: t.x, z: t.z }, m, others);
}
/** Fly to another being (#187) and look at it, without following: Find and the tag still go to Murmel. */
function flyToOther(id: string, distance?: number, follow = false) {
  const o = othersShown.get(id);
  if (o) nav.flyTo(() => o.creature.group.position.clone(), distance ?? THREE.MathUtils.clamp(o.creature.radius * 4.5, 8, 14), follow);
}
const shownPos = new THREE.Vector3();
let shownHeading = 0;
/** The island's clock, from the server's time of day, so every visitor sees it potter about in the same way. */
const islandClock = new IslandClock();
/** Where the scene last aimed it, what it was doing then, and a glide from there when that changes. */
let aimed: XZ | null = null;
let doing = '';
let glide: { from: XZ; at: number } | null = null;
/** It is using its place's landmark (climbing, leaning in, crouching): since when, on the frame clock. */
let using: { use: LandmarkUse; locationId: string; at: number } | null = null;

// ---------- finding the being: camera moves, a name tag, a glow on the ground, a beam, a map ----------
const nav = new CameraNav(camera, controls, () => (creature && agent && agent.mode !== 'unborn' ? creature.group.position : null));
/** How far to stand from the being to see it well: closer for a small one. */
/** The top of a being's solid body (its meshes), leaving out glow sprites and halos. */
function bodyTop(group: THREE.Object3D): number {
  group.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible) return;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    box.union(part.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld));
  });
  return box.isEmpty() ? 1.2 : box.max.y - group.position.y;
}

/** How far to stand from the being to see it whole. On a phone the island shows only between the buttons and the
 * panel, so stand back as far again as that strip is short of the screen (by its square root), and never come in
 * closer than the usual distance: then the being and its tag both fit in the strip (#250). */
const near = (k = 1) =>
  (narrowView ? Math.max(k, 1) * Math.sqrt(innerHeight / Math.max(1, viewBox.bottom - viewBox.top)) : k) *
  (creature ? THREE.MathUtils.clamp(creature.radius * 4.5, 8, 14) : 14);
// Find finds it and follows it; it shows as pressed while the camera is following.
nav.onFollowChange((on) => $('find').setAttribute('aria-pressed', String(on)));
$('find').addEventListener('click', () => nav.findBeing(near()));
$('overview').addEventListener('click', () => nav.overview());
const isTyping = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest?.('input, select, textarea');
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (isTyping(e)) return void (e.target as HTMLElement).blur?.();
    const open = overlayOpen();
    closeOverlays();
    if (!open && walker.active && !escReleasedMouse()) exitWalk();
    return;
  }
  if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'f' || e.key === 'F') nav.findBeing(near());
  if (e.key === 'o' || e.key === 'O') nav.overview();
  if ((e.key === 'v' || e.key === 'V') && !overlayOpen()) toggleWalk();
  if (e.key === 'm' || e.key === 'M') setPanelOpen(document.body.classList.contains('panel-closed'));
});
nav.bindKeys(isTyping);
const qualityBtn = $<HTMLButtonElement>('quality');
qualityBtn.textContent = `Graphics: ${quality === 'high' ? 'High' : 'Low'}`;
qualityBtn.addEventListener('click', () => {
  pref.set('quality', quality === 'high' ? 'low' : 'high');
  location.reload();
});

// ---------- the panel: collapsible, remembered per browser ----------
function setPanelOpen(open: boolean) {
  document.body.classList.toggle('panel-closed', !open);
  $('panel').setAttribute('aria-hidden', String(!open));
  $('panel-open').hidden = open;
  pref.set('panel', open ? 'open' : 'closed');
  measureView();
}
$('panel-close').addEventListener('click', () => setPanelOpen(false));
$('panel-open').addEventListener('click', () => setPanelOpen(true));
setPanelOpen(pref.get('panel') !== 'closed');

// ---------- popovers (support, settings) and the welcome card ----------
const pops: Array<[button: string, pop: string]> = [
  ['support', 'support-pop'],
  ['follow', 'follow-pop'],
  ['menu', 'menu-pop'],
];
function togglePop(popId: string, open?: boolean) {
  for (const [b, p] of pops) {
    const show = p === popId ? (open ?? $(p).hidden) : false;
    $(p).hidden = !show;
    $(b).setAttribute('aria-expanded', String(show));
  }
}
for (const [b, p] of pops) $(b).addEventListener('click', (e) => (e.stopPropagation(), togglePop(p)));
document.addEventListener('pointerdown', (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest('.pop, #nav-buttons, #support, #follow, #welcome-support')) togglePop('', false);
  if (!t.closest('#map-slot')) minimap.setExpanded(false);
});
const overlayOpen = () =>
  !$('welcome').hidden || !$('support-pop').hidden || !$('follow-pop').hidden || !$('menu-pop').hidden || minimap.expanded;
function closeOverlays() {
  togglePop('', false);
  showWelcome(false);
  minimap.setExpanded(false);
}
let welcomeOpener: HTMLElement | null = null;
function showWelcome(show: boolean, more = false) {
  const was = !$('welcome').hidden;
  $('welcome').hidden = !show;
  if (show) {
    if (!was) welcomeOpener = document.activeElement as HTMLElement | null;
    ($('welcome-more') as HTMLDetailsElement).open = more;
    $('welcome-studio').focus();
  } else {
    pref.set('welcomed', '1');
    if (was) welcomeOpener?.focus?.();
    welcomeOpener = null;
  }
}
$('help').addEventListener('click', () => (togglePop('', false), showWelcome(true, true)));
// Keep keyboard focus inside the welcome card while it is open.
$('welcome').addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const f = [...$('welcome').querySelectorAll<HTMLElement>('button, summary, a[href]')].filter((el) => el.offsetParent !== null);
  if (!f.length) return;
  const [first, last] = [f[0], f[f.length - 1]];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

// Phones: the panel is a bottom sheet that can be pulled taller.
function setSheetTall(tall: boolean) {
  document.body.classList.toggle('sheet-tall', tall);
  measureView();
  $('sheet-handle').setAttribute('aria-expanded', String(tall));
  $('sheet-handle').setAttribute('aria-label', tall ? 'Make the panel shorter' : 'Make the panel taller');
}
$('sheet-handle').addEventListener('click', () => setSheetTall(!document.body.classList.contains('sheet-tall')));
{
  let y0: number | null = null;
  $('sheet-handle').addEventListener('pointerdown', (e) => (y0 = e.clientY));
  addEventListener('pointerup', (e) => {
    if (y0 === null) return;
    const dy = e.clientY - y0;
    y0 = null;
    if (Math.abs(dy) > 30) setSheetTall(dy < 0);
  });
}
$('welcome-look').addEventListener('click', () => showWelcome(false));
$('welcome-studio').addEventListener('click', () => {
  showWelcome(false);
  openStudio();
});
$('welcome-support').addEventListener('click', () => {
  showWelcome(false);
  togglePop('support-pop', true);
});
$('welcome').addEventListener('click', (e) => e.target === $('welcome') && showWelcome(false));
if (!pref.get('welcomed') && !location.pathname.startsWith('/work/')) showWelcome(true);

// Walking on touch screens.
if (touchScreen) {
  $('joystick').hidden = false;
  touchJoystick($('joystick'), (fwd, side, run) => {
    Object.assign(touchWalk, { fwd, side, run });
    if (!walker.active) nav.setAxis(fwd, side, run);
  });
}

// "You": a small wisp where you're standing when you walk around on your own.
const wispMat = new THREE.MeshBasicMaterial({ color: '#bff6ff', transparent: true, opacity: 0.85 });
const wisp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 12), wispMat);
const wispHalo = new THREE.Mesh(
  new THREE.SphereGeometry(0.42, 16, 12),
  new THREE.MeshBasicMaterial({ color: '#bff6ff', transparent: true, opacity: 0.18, depthWrite: false }),
);
wisp.add(wispHalo);
wisp.visible = false;

const tagEl = document.createElement('div');
tagEl.className = 'being-tag';
tagEl.innerHTML =
  '<div class="bubble"></div><button class="tag-pill" type="button" title="Follow it"><b></b><span></span></button><button class="tag-hello" type="button">Say hello</button>';
const bubbleEl = tagEl.querySelector<HTMLDivElement>('.bubble')!;
tagEl.querySelector('.tag-pill')!.addEventListener('click', () => nav.findBeing(near(0.75)));
tagEl.querySelector('.tag-hello')!.addEventListener('click', sayHello);

/** Open the panel at its message box, with a greeting ready to send or type over. On a phone the sheet stays
 * short: its message box is already in view, and the being stays in sight to answer. */
function sayHello() {
  report('say_hello');
  setPanelOpen(true);
  const input = $('chat-text') as HTMLInputElement;
  if (!input.value.trim()) input.value = helloText(agent?.identity.name);
  input.focus();
  input.select();
}
const tag = new CSS2DObject(tagEl);
tag.center.set(0.5, 1); // anchored at its bottom edge, just above the being
let tagHeight = 1.6;

// A soft shadow on the ground right under it, so it reads as hovering over the island.
const creatureShadow = contactShadow();
/** The ground's height, or the water's surface where the ground dips below it. */
const groundAt = (x: number, z: number) => Math.max(world!.heightAt(x, z), -0.2);

const marker = new THREE.Group();
const ringMat = new THREE.MeshBasicMaterial({
  color: '#ffd27a',
  transparent: true,
  opacity: 0.6,
  depthWrite: false,
  side: THREE.DoubleSide,
});
const ring = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.25, 48).rotateX(-Math.PI / 2), ringMat);
// A soft column of light that fades away upward, rather than a hard beam into the sky.
const beamMat = new THREE.MeshBasicMaterial({
  color: '#ffd27a',
  transparent: true,
  opacity: 0,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  alphaMap: fadeUp(),
  side: THREE.DoubleSide,
});
const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.55, 16, 20, 1, true).translate(0, 8, 0), beamMat);
marker.add(ring, beam);

const minimap = new MiniMap({
  onPlace: (id) => flyToPlace(id),
  onBeing: () => nav.findBeing(near()),
  onToggle: (open) => {
    $('map-close').hidden = !open;
    document.body.classList.toggle('map-open', open);
  },
});
$('map-slot').prepend(minimap.el);
$('map-close').addEventListener('click', () => minimap.setExpanded(false));
const narrow = matchMedia('(max-width: 720px)');
const sizeMap = () => (narrow.matches ? minimap.setSizes(76, 230) : minimap.setSizes(112, 260));
narrow.addEventListener('change', sizeMap);
sizeMap();

// "While you were away": the last day at speed, offered once the island is up (replay.ts).
let liveWeather: Weather | null = null;
const replay = new ReplayPlayer({
  world: () => world,
  // The camera stays with the being whose day it is (#266).
  follow: (on) => (replay.being === MURMEL ? nav.findBeing(on ? 30 : near()) : flyToOther(replay.being, on ? 30 : undefined, on)),
  weather: (w, fast) => world?.setWeather(w ?? liveWeather, fast),
});

function flyToPlace(id: string) {
  const anchor = world?.locationAnchors.get(id);
  if (anchor) nav.flyTo(() => anchor.clone(), 24, false);
}

/** Build, rebuild or remove the other beings' creatures to match the list. */
function syncOthers(list: BeingBody[]) {
  if (!world) return;
  const seen = new Set<string>();
  for (const b of list) {
    seen.add(b.id);
    const had = othersShown.get(b.id);
    if (had && had.key === formKey(b)) {
      had.body = b;
      had.tagEl.textContent = b.identity.name;
      showSaid(had.bubble, b.lastSaid);
      continue;
    }
    if (had) {
      had.creature.group.remove(had.tag);
      world.scene.remove(had.creature.group);
      had.creature.dispose();
    }
    const c = buildCreature(b.identity.form, { light: quality === 'high' });
    world.scene.add(c.group);
    // Its own name, the one it chose (#187), as a small tag that flies to it, under a bubble with what it just said
    // (#188: what the two beings say to each other shows like Murmel's own speech).
    const wrap = document.createElement('div');
    wrap.className = 'being-tag other';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const tagEl = document.createElement('button');
    tagEl.type = 'button';
    tagEl.className = 'other-tag';
    tagEl.title = 'Go to it';
    tagEl.textContent = b.identity.name;
    tagEl.addEventListener('click', () => selectBeing(b.id));
    wrap.append(bubble, tagEl);
    showSaid(bubble, b.lastSaid);
    const otherTag = new CSS2DObject(wrap);
    otherTag.center.set(0.5, 1);
    otherTag.position.set(0, c.radius * 2 + 0.6, 0);
    c.group.add(otherTag);
    othersShown.set(b.id, { body: b, creature: c, key: formKey(b), tag: otherTag, tagEl, bubble });
  }
  for (const [id, o] of othersShown) {
    if (seen.has(id)) continue;
    o.creature.group.remove(o.tag);
    world.scene.remove(o.creature.group);
    o.creature.dispose();
    othersShown.delete(id);
  }
  renderBeingSwitch();
  showWanted();
  // Another being's page follows its updates (Murmel's follows hers in renderAgent); gone from the island, back to hers.
  const shown = shownBeing();
  if (shown !== MURMEL) {
    const o = othersShown.get(shown);
    if (o) renderPanel(o.body);
    else selectBeing(MURMEL, false);
  }
}

/**
 * A being's page to open once it is on the island (#266): `?being=<id>` in the address (its journal page and feed link
 * there), or the maker of the work a share link opened.
 */
let wanted: string | null = new URLSearchParams(location.search).get('being') ?? $('name').dataset.being ?? null;
if (sharedWork !== null)
  void fetch(`/api/artifacts/${sharedWork}`)
    .then((r) => (r.ok ? (r.json() as Promise<{ being?: string }>) : null))
    .then((w) => {
      if (w?.being && w.being !== MURMEL) {
        wanted = w.being;
        showWanted();
      }
    })
    .catch(() => {});
function showWanted() {
  if (!wanted || wanted === MURMEL) return void (wanted = null);
  const o = othersShown.get(wanted);
  if (!o || o.body.mode === 'unborn' || !o.body.identity.name) return; // not here yet
  wanted = null;
  selectBeing(o.body.id);
}

/** The beings with a page in the panel (#264): Murmel, then any other public being once it is born and named. */
let switchKey = '';
function renderBeingSwitch() {
  const list = [
    { id: MURMEL, name: agent?.identity.name || 'Murmel' },
    ...[...othersShown.values()]
      .filter(({ body: b }) => b.mode !== 'unborn' && b.identity.name)
      .map(({ body: b }) => ({ id: b.id, name: b.identity.name })),
  ];
  const key = JSON.stringify(list);
  if (key === switchKey) return;
  switchKey = key;
  const el = $('beings');
  el.hidden = list.length < 2;
  el.innerHTML = list
    .map(
      (b) =>
        `<button type="button" role="tab" data-being="${esc(b.id)}" aria-selected="${b.id === shownBeing()}" class="${b.id === shownBeing() ? 'active' : ''}" title="${esc(b.name)}'s page: what it thinks, writes and has">${esc(b.name)}</button>`,
    )
    .join('');
}
$('beings').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-being]');
  if (b) selectBeing(b.dataset.being!);
});

/**
 * Show a being's page in the panel (#264) and, unless told not to, fly to it. Another being's page has its own needs,
 * wallet, journal, beliefs, works and abilities (#266), and only its own lines in the Mind stream; Posts and Support
 * are Murmel's.
 */
function selectBeing(id: string, fly = true) {
  const body = id === MURMEL ? agent : othersShown.get(id)?.body;
  if (!body) return;
  showBeing(id);
  document.querySelectorAll<HTMLButtonElement>('#beings button').forEach((b) => {
    const on = b.dataset.being === id;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => (b.hidden = !hasTab(b.dataset.tab!)));
  if (!hasTab(activeTab())) document.querySelector<HTMLButtonElement>('#tabs button[data-tab="feed"]')!.click();
  // Its own shop (#266): Support shows once loadListings finds something of its for sale.
  $('support').hidden = id !== MURMEL;
  void loadListings();
  for (const line of feed.children) (line as HTMLElement).hidden = !inStream((line as HTMLElement).dataset.being);
  feed.scrollTop = feed.scrollHeight;
  renderPanel(body);
  void loadWallet();
  // Its own day to replay (#266).
  if (world && replay.being !== id) void replay.load(id);
  if (activeTab() === 'journal') void loadJournal();
  if (activeTab() === 'beliefs') void loadBeliefs();
  if (activeTab() === 'studio') void loadStudio();
  if (activeTab() === 'abilities') void loadAbilities();
  if (fly) {
    if (id === MURMEL) nav.findBeing(near());
    else flyToOther(id);
  }
}

function ensureCreature(a: AgentState) {
  const key = formKey(a);
  if (!world || key === creatureFormKey) return;
  if (creature) {
    creature.group.remove(tag);
    world.scene.remove(creature.group);
    creature.dispose();
  }
  creature = buildCreature(a.identity.form, { light: quality === 'high' });
  // Just above its body: its solid parts, not the soft halo of its glow, which reaches far higher (#250).
  tagHeight = Math.max(1.2, bodyTop(creature.group) + 0.35);
  // Its shadow spans its body, not its antennae and tails: the core's own width.
  creatureShadow.setHalfWidth(
    new THREE.Box3().setFromObject(creature.body.children.find((o) => (o as THREE.Mesh).isMesh)!).getSize(new THREE.Vector3()).x / 2,
  );
  if (!creatureShadow.mesh.parent) world.scene.add(creatureShadow.mesh);
  creature.group.add(tag);
  tag.position.set(0, tagHeight, 0);
  world.scene.add(creature.group);
  if (!marker.parent) world.scene.add(marker);
  if (!wisp.parent) world.scene.add(wisp);
  const glow = a.identity.form?.palette?.glow ?? '#ffd27a';
  ringMat.color.set(glow);
  beamMat.color.set(glow);
  creatureFormKey = key;
  if (shownPos.lengthSq() === 0) shownPos.set(...a.position);
}

function placeName(id: string | undefined) {
  return (id && snapshotLocations.get(id)?.name) || '';
}

// ---------- UI ----------

/** The panel's header for the being whose page it shows (#264): its name, own words, state and needs. */
function renderPanel(a: AgentState) {
  $('name').textContent = a.identity.name || '…';
  $('self').textContent = a.identity.selfDescription;
  $('mode-badge').textContent = MODE_LABEL[a.mode] ?? a.mode;
  $('mode-badge').title = a.mode === 'hibernating' ? 'Its wallet ran out, so it is resting until money comes in.' : '';
  const here = snapshotLocations.get(a.locationId);
  $('where').textContent = a.travel ? `traveling to ${snapshotLocations.get(a.travel.path.at(-1)!)?.name}` : here ? `at ${here.name}` : '';
  ($('energy') as HTMLMeterElement).value = a.needs.energy;
  ($('satiety') as HTMLMeterElement).value = a.needs.satiety;
  ($('mood') as HTMLMeterElement).value = a.needs.mood;
  ($('chat-text') as HTMLInputElement).placeholder = `Say something to ${a.identity.name || 'it'}…`;
}

function renderAgent(a: AgentState) {
  $('unborn').hidden = a.mode !== 'unborn';
  if (shownBeing() === MURMEL) renderPanel(a);
  showSaid(bubbleEl, a.lastSaid);
  const name = a.identity.name || 'it';
  tagEl.querySelector('b')!.textContent = a.identity.name || '';
  tagEl.querySelector('span')!.textContent =
    a.mode === 'sleeping' || a.mode === 'hibernating'
      ? a.mode === 'sleeping'
        ? 'asleep'
        : 'hibernating'
      : a.travel
        ? `on the way to ${placeName(a.travel.path.at(-1))}`
        : `at ${placeName(a.locationId)}`;
  // Its tag already names the place it's at, so that place's own label steps aside.
  document
    .querySelectorAll<HTMLElement>('.place-label')
    .forEach((el) => el.classList.toggle('here', !a.travel && el.dataset.loc === a.locationId));
  tagEl.hidden = a.mode === 'unborn';
  document.querySelectorAll('.being-name').forEach((el) => (el.textContent = name));
  if (shownBeing() === MURMEL) document.querySelectorAll('.shop-name').forEach((el) => (el.textContent = name));
  minimap.setAgent(a);
  // Offerings default to wherever it is now, until you pick a place yourself.
  if (!offerWhereTouched && !a.travel) ($('offer-where') as HTMLSelectElement).value = a.locationId;
}
let offerWhereTouched = false;
const MODE_LABEL: Record<string, string> = { awake: 'Awake', sleeping: 'Asleep', hibernating: 'Hibernating', unborn: 'Not born yet' };
$('offer-where').addEventListener('change', () => (offerWhereTouched = true));

const feed = $('feed');
/**
 * While the backlog in a snapshot fills the stream (`live` false), what its events ask to reload (the studio, the
 * listings…) is noted here and done once at the end, rather than once per event.
 */
const afterBacklog = new Set<() => void>();
const soon = (load: () => void) => (live ? load() : afterBacklog.add(load));
const reloadBeliefs = () => void loadBeliefs();
const reloadJournal = () => void loadJournal();
const reloadListings = () => void loadListings();
const reloadAbilities = () => void loadAbilities();
const reloadFollowLinks = () => setTimeout(() => void loadFollowLinks(), 8000); // once the platforms answer

function addEvent(e: WorldEvent) {
  // What one being heard another say (#188) is already in the stream as the speaker's own words.
  if (e.type === 'heard' || e.type === 'received') return; // a gift between beings (#235) shows as the giver's action
  if (e.data?.social) soon(reloadFollowLinks); // its new post
  if (
    e.type === 'action' &&
    !e.data?.social &&
    !e.text.startsWith('New goal') &&
    !e.text.includes('wants a new ability') &&
    !e.text.includes('leaves a note')
  ) {
    if (e.data?.artifactId) soon(refreshStudio);
    return; // keep the stream about the mind
  }
  const div = document.createElement('div');
  div.className = `ev ${e.type}${e.data?.social ? ' own-post' : ''}`;
  div.dataset.ev = String(e.id); // so a line the keeper hides can be taken off the page (unhide)
  if (e.being) div.dataset.being = e.being; // another being's line, for its own page (#264)
  div.hidden = !inStream(e.being);
  const me = storedName().toLowerCase();
  if (me && String(e.data?.visitor ?? '').toLowerCase() === me && e.actor !== 'visitor') div.classList.add('for-me');
  const who =
    e.type === 'chat'
      ? `${esc(String(e.data?.visitor ?? 'visitor'))}: `
      : e.type === 'said'
        ? `${esc((e.being ? othersShown.get(e.being)?.body.identity.name : agent?.identity.name) ?? '')}: `
        : '';
  div.innerHTML = `<time>${fmtTime(e.at)}</time>${who}${esc(e.text)}`;
  // Someone's post elsewhere: link to it rather than repeat their words here.
  if (e.type === 'social' && typeof e.data?.url === 'string' && safeUrl(e.data.url))
    div.insertAdjacentHTML('beforeend', ` <a href="${esc(e.data.url)}" target="_blank" rel="noopener nofollow ugc">see it</a>`);
  if (e.type === 'performed' && e.data?.kind === 'writing') {
    const pre = document.createElement('blockquote');
    pre.textContent = String(e.data.text ?? '');
    div.appendChild(pre);
  }
  if (e.type === 'performed' && e.data?.kind === 'music' && live) {
    if (audioReady()) playScore(e.data.score as Score);
    else div.insertAdjacentHTML('beforeend', ' <em>(turn sound on to hear it)</em>');
  }
  // Measuring the stream forces the page to lay it out: only for a live event, not each of the backlog's (the snapshot
  // scrolls to the end once it is in).
  const atBottom = live && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  feed.appendChild(div);
  while (feed.children.length > 300) feed.firstChild!.remove();
  if (atBottom) feed.scrollTop = feed.scrollHeight;
  if (e.type === 'journal' && activeTab() === 'journal') soon(reloadJournal);
  if (e.type === 'thought' && e.data?.reflection) soon(reloadBeliefs);
  if (e.data?.artifactId || e.type === 'system') soon(refreshStudio);
  if (e.data?.exhibit) soon(loadGallery);
  if (e.type === 'system' && /released|shop|membership|tip/i.test(e.text)) soon(reloadListings);
  if (activeTab() === 'abilities' && (e.type === 'ritual' || e.type === 'system' || e.text.includes('new ability'))) soon(reloadAbilities);
}

/** Only replay music for events that arrive live, not the backlog in a snapshot. */
let live = false;

/**
 * Fill the stream with a snapshot's backlog: no layout or reload per event, but once at the end what they asked for
 * (afterBacklog), the studio, and the scroll to the newest.
 */
function takeBacklog(events: WorldEvent[]) {
  feed.innerHTML = '';
  live = false;
  events.forEach(addEvent);
  live = true;
  afterBacklog.delete(refreshStudio); // loaded just below
  afterBacklog.delete(loadGallery); // loaded just below
  afterBacklog.forEach((load) => load());
  afterBacklog.clear();
  void loadStudio();
  void loadGallery();
  feed.scrollTop = feed.scrollHeight;
}

const soundBtn = $<HTMLButtonElement>('sound');
function syncSoundButton() {
  soundBtn.textContent = audioReady() ? 'Sound: on' : 'Sound: off. Turn it on to hear its music';
}
syncSoundButton();
soundBtn.addEventListener('click', async () => {
  await enableAudio();
  syncSoundButton();
});

wireTabs();

/** Open the panel at the Studio, with room to see the works on a phone. Goes through the tab, so it counts as a Studio open. */
function openStudio() {
  setPanelOpen(true);
  setSheetTall(true);
  document.querySelector<HTMLButtonElement>('#tabs button[data-tab="studio"]')?.click();
}

// The panel's pages ask the island page only these things (panel/host.ts).
Object.assign(host, {
  beingName: () => (shownBeing() === MURMEL ? agent : othersShown.get(shownBeing())?.body)?.identity.name || 'it',
  setExhibits: (slots: Array<string | null>) => world?.setExhibits(slots),
  activeTab,
  soundChanged: syncSoundButton,
});

// A work's share page opens the Studio, where that work is waiting.
if (sharedWork !== null) openStudio();

// ---------- network ----------
let ws: WebSocket | null = null;
const send = (m: ClientMessage) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
const snapshotLocations = new Map<string, WorldSnapshot['locations'][number]>();
let snapshotSeen = false;

function storedName(): string {
  try {
    return localStorage.getItem('visitorName') ?? '';
  } catch {
    return '';
  }
}

/** Tries since the island last let this page in, for how long to wait before the next (ui/retry.ts). */
let attempts = 0;

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${KEEPER_DEVICE ? '?keeper=1' : ''}`);
  ws.onopen = () => {
    $('reconnect').hidden = true;
    const n = storedName();
    if (n) send({ type: 'hello', visitorName: n });
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data) as ServerMessage;
    // While the island is first being built, hold what arrives and take it in order once it stands.
    if (held) held.push(m);
    else take(m);
  };
  ws.onclose = (e) => {
    // Only say so if it was working before; the first load has its own "Waking the island…", or says why it waits.
    if (world) $('reconnect').hidden = false;
    else {
      const note = waitingNote(e.code);
      if (note) $('loading-text').textContent = note;
    }
    setTimeout(connect, retryDelay(attempts++));
  };
}

/** Messages that arrived while the island was first being built (#249), or null when there is no build under way. */
let held: ServerMessage[] | null = null;

function take(m: ServerMessage) {
  if (m.type === 'snapshot') {
    attempts = 0;
    $('loading-text').textContent = 'Waking the island…';
    onSnapshot(m.snapshot);
  } else if (m.type === 'moves') {
    // Between full updates, only how the beings moved: laid over the last full update, then drawn the same way.
    if (lastFull) onAgent({ ...lastFull, beings: applyMoves(lastFull.beings, m.beings), dayPhase: m.dayPhase });
  } else if (m.type === 'agent') {
    lastFull = m;
    onAgent(m);
  } else if (m.type === 'items') world?.setItems(m.items as Item[]);
  else if (m.type === 'world') {
    world?.syncLocations(m.locations);
    world?.setDecor(m.structures, m.plants);
    world?.setPlaceNames(m.locations);
    const where = $('offer-where') as HTMLSelectElement;
    for (const l of m.locations) {
      if (![...where.options].some((o) => o.value === l.id)) where.add(new Option(l.name, l.id));
    }
    minimap.setLocations(m.locations);
    for (const l of m.locations) snapshotLocations.set(l.id, l);
    for (const o of ($('offer-where') as HTMLSelectElement).options) o.textContent = snapshotLocations.get(o.value)?.name ?? o.textContent;
  } else if (m.type === 'event') {
    const use = m.event.data?.use;
    if (typeof use === 'string' && use in USE_S && typeof m.event.data?.locationId === 'string')
      using = { use: use as LandmarkUse, locationId: m.event.data.locationId, at: timer.getElapsed() };
    if (m.event.id === -1) toast(m.event.text);
    else addEvent(m.event);
  } else if (m.type === 'hidden') unhide(feed, m.id);
}

/** The island is shown (and the loading screen lifts) once its shaders are ready and a frame is drawn; see warmUp. */
let islandShown = false;
let warming = false;
/** Its shaders are compiled and read back: draw it behind the loading screen, then show it. */
let warmed = false;

/**
 * Compile the island's shaders behind the loading screen, after its first update has set its lights (#249). On a
 * phone, compiling them one at a time on the first frame froze the page for seconds. Once they are ready, the island
 * is drawn once behind the screen and only then shown: its first draw is still the slowest, and shown before it, the
 * island sat still for seconds and didn't answer a tap. If compiling never settles (a lost GPU, say), show the island
 * anyway after a while: it then compiles on its first frame, as before.
 */
function warmUp() {
  if (warming || !world) return;
  warming = true;
  const ready = () => (warmed = true);
  world.compile(camera).then(ready, ready);
  setTimeout(showIsland, 20_000);
}

/** Lift the loading screen once a frame of the island has been drawn behind it (its first draw is the slow one). */
function showIsland() {
  if (islandShown) return;
  islandShown = true;
  $('loading').classList.add('done');
  endFirstPaint();
  // Back to covering the whole screen only once it has faded out, so it never fades over the welcome card.
  setTimeout(() => {
    $('loading').hidden = true;
    document.body.classList.remove('waking');
  }, 700);
}

/** A full update of the beings, or the last one with their moves laid over it. */
function onAgent(m: Extract<ServerMessage, { type: 'agent' }>) {
  const cast = castOf(m);
  agent = cast.main;
  syncOthers(cast.others);
  dayPhase = m.dayPhase;
  islandClock.observe(m.dayPhase, performance.now());
  liveWeather = m.weather;
  if (!replay.playing) world?.setWeather(m.weather);
  ensureCreature(agent);
  renderAgent(agent);
}

/** The last full update of the beings, which 'moves' messages are laid over. */
let lastFull: Extract<ServerMessage, { type: 'agent' }> | null = null;

/**
 * The first snapshot (#249): show the panel and the welcome card at once, in the panel's part of the screen, while
 * the island's part says it is waking. Let the page paint them, then build the island (which holds the page for a few
 * seconds on a phone) and take whatever arrived meanwhile.
 */
function firstSnapshot(s: WorldSnapshot) {
  for (const l of s.locations) snapshotLocations.set(l.id, l);
  const cast = castOf(s);
  agent = cast.main;
  // The panel and card start in the island's colours, day or night, not the device's: no change once the island stands.
  shownTheme = null;
  syncTheme(nightAt(s.dayPhase));
  // The page's own being (#266), when the address or the server named another: its panel from the first paint, as the
  // server drew it, rather than Murmel's first and then a switch.
  const own = cast.others.find((b) => b.id === wanted && b.mode !== 'unborn' && b.identity.name);
  if (own) {
    showBeing(own.id);
    renderPanel(own);
  }
  renderAgent(agent);
  takeBacklog(s.recentEvents);
  document.body.classList.add('waking');
  held = [];
  // A frame to paint the panel and card first; then the island, in steps (scene.ts).
  requestAnimationFrame(() =>
    setTimeout(async () => {
      const built = await buildWorld(s.locations, renderer, quality);
      world = built;
      built.setSize(innerWidth, innerHeight);
      const where = $('offer-where') as HTMLSelectElement;
      where.innerHTML = s.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
      // Arrive from above the island, then glide down to it.
      camera.position.set(56, 88, 94);
      controls.target.set(0, 0, 0);
      // To the being whose page is open: another's, when the address or a shared work asked for it (#266).
      setTimeout(() => (shownBeing() === MURMEL ? nav.findBeing(near(1.15)) : flyToOther(shownBeing())), 400);
      void replay.load(shownBeing());
      onSnapshot(s);
      const waiting = held ?? [];
      held = null;
      waiting.forEach(take);
    }, 0),
  );
}

function onSnapshot(s: WorldSnapshot) {
  lastFull = { type: 'agent', beings: s.beings, agent: s.agent, dayPhase: s.dayPhase, weather: s.weather };
  if (!world) return firstSnapshot(s);
  minimap.setLocations(s.locations);
  world.syncLocations(s.locations);
  world.setItems(s.items);
  world.setDecor(s.structures, s.plants);
  world.setPlaceNames(s.locations);
  liveWeather = s.weather;
  world.setWeather(s.weather);
  for (const l of s.locations) snapshotLocations.set(l.id, l);
  const cast = castOf(s);
  agent = cast.main;
  syncOthers(cast.others);
  dayPhase = s.dayPhase;
  islandClock.observe(s.dayPhase, performance.now());
  // The first snapshot puts it straight where it is; after a reconnect it carries on from where it is shown.
  if (!snapshotSeen) {
    snapshotSeen = true;
    aimed = null;
    shownPos.set(...agent.position);
  }
  ensureCreature(agent);
  renderAgent(agent);
  takeBacklog(s.recentEvents);
}

$('chat').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('chat-text') as HTMLInputElement;
  const text = input.value.trim();
  if (!text) return;
  // To the being the visitor is with (#187): Murmel unless the view is near another.
  const to = hearer();
  const who = othersShown.get(to)?.body ?? agent;
  send(othersShown.has(to) ? { type: 'chat', text, to } : { type: 'chat', text });
  input.value = '';
  if (who?.mode === 'awake') toast(`${who.identity.name || 'It'} heard you. It may answer when it next thinks, usually within a minute.`);
  else if (who)
    toast(
      `${who.identity.name || 'It'} is ${who.mode === 'sleeping' ? 'asleep' : who.mode}; ${who.mode === 'sleeping' ? 'speaking may wake it, and your words will be waiting if not' : 'your words will be waiting when it wakes'}.`,
    );
});

$('offer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  send({
    type: 'offering',
    kind: ($('offer-kind') as HTMLSelectElement).value,
    locationId: ($('offer-where') as HTMLSelectElement).value,
    name: ($('offer-name') as HTMLInputElement).value,
    description: ($('offer-desc') as HTMLInputElement).value,
  });
  ($('offer-name') as HTMLInputElement).value = '';
  ($('offer-desc') as HTMLInputElement).value = '';
  const where = $('offer-where') as HTMLSelectElement;
  toast(
    `You left it at ${where.options[where.selectedIndex]?.text ?? 'the island'}. ${agent?.identity.name || 'It'} will find it when it passes by.`,
  );
});

const nameInput = $('visitor-name') as HTMLInputElement;
nameInput.value = storedName();
nameInput.addEventListener('change', () => {
  try {
    localStorage.setItem('visitorName', nameInput.value.trim());
  } catch {
    /* storage blocked */
  }
  send({ type: 'hello', visitorName: nameInput.value.trim() });
});

// Double-click anywhere, or click the being itself, to fly to it and follow.
renderer.domElement.addEventListener('dblclick', () => !walker.active && nav.findBeing(near()));
const raycaster = new THREE.Raycaster();
let downAt: [number, number] | null = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (walker.active || !downAt || !creature || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  raycaster.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
  if (raycaster.intersectObject(creature.group, true).length) return nav.findBeing(near(0.75));
  // Another being (#187): fly to it; while the view stays near it, what the visitor says goes to it.
  for (const [id, o] of othersShown)
    if (o.creature.group.visible && raycaster.intersectObject(o.creature.group, true).length) return flyToOther(id);
});
// Place names in the world are clickable.
labels.domElement.addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('.place-label')?.dataset.loc;
  if (id) flyToPlace(id);
});

const offscreen = $<HTMLButtonElement>('offscreen');
offscreen.addEventListener('click', () => nav.findBeing(near()));
const projected = new THREE.Vector3();
/** When the being is out of view, show a button at the screen edge pointing toward it. */
function updateOffscreen() {
  if (!creature || !agent || agent.mode === 'unborn') return void (offscreen.hidden = true);
  projected
    .copy(creature.group.position)
    .setY(creature.group.position.y + 0.5)
    .project(camera);
  const behind = projected.z > 1;
  // Inside the visible part of the screen (#250): clear of the panel, and on a phone of the buttons at the top and the
  // offer to replay the day just under them.
  const l = viewBox.left + 16;
  const t = viewBox.top + (narrowView ? 8 : 16);
  const r = viewBox.right - 16;
  const b = viewBox.bottom - 16;
  let px = ((projected.x + 1) / 2) * innerWidth;
  let py = ((1 - projected.y) / 2) * innerHeight;
  if (!behind && px > l && px < r && py > t && py < b) return void (offscreen.hidden = true);
  const cx = (l + r) / 2;
  const cy = (t + b) / 2;
  if (behind) {
    px = 2 * cx - px;
    py = 2 * cy - py;
  }
  const angle = Math.atan2(py - cy, px - cx);
  const k = Math.min(((r - l) / 2 - 70) / Math.abs(Math.cos(angle) || 1e-6), ((b - t) / 2 - 24) / Math.abs(Math.sin(angle) || 1e-6));
  // Only touch the page when the pointer has really moved (#249): rewriting it every frame made the browser lay the
  // page out again every frame, a phone's whole frame budget some frames.
  const left = `${Math.round(cx + Math.cos(angle) * k)}px`;
  const top = `${Math.round(cy + Math.sin(angle) * k)}px`;
  const html = `<span class="arrow" style="transform: rotate(${angle.toFixed(2)}rad)">➜</span> ${esc(agent.identity.name || 'it')}`;
  if (offscreen.style.left !== left) offscreen.style.left = left;
  if (offscreen.style.top !== top) offscreen.style.top = top;
  if (html !== shownOffscreen) offscreen.innerHTML = shownOffscreen = html;
  offscreen.hidden = false;
}
let shownOffscreen = '';

/** Tag heights, measured now and then (reading them every frame would lay the page out every frame). */
const tagHeights = new WeakMap<HTMLElement, number>();
let tagClock = 0;
const tagAt = new THREE.Vector3();
/** On a phone, a being's tag hides rather than slide under the buttons at the top (#250). */
function tuckTags() {
  const measure = tagClock++ % 30 === 0;
  for (const obj of [tag, ...[...othersShown.values()].map((o) => o.tag)]) {
    const el = obj.element;
    if (measure || !tagHeights.has(el)) tagHeights.set(el, el.offsetHeight);
    obj.getWorldPosition(tagAt).project(camera);
    const under = tagAt.z < 1 && tagUnderNav(((1 - tagAt.y) / 2) * innerHeight, tagHeights.get(el)!, viewBox, narrowView);
    if (el.classList.contains('tucked') !== under) el.classList.toggle('tucked', under);
  }
}
let mapClock = 0;

connect();
void loadWallet();
void loadListings();
void showAdoptOffer();
setInterval(loadWallet, 15_000);
setInterval(loadListings, 5 * 60_000);

// ---------- frame loop ----------
// The panel takes the island's day or night, checked about once a second from the sky.
let shownTheme: IslandTheme | null = null;
let themeClock = -1;
function syncTheme(night: number | null) {
  const next = islandTheme(night, shownTheme, matchMedia('(prefers-color-scheme: dark)').matches);
  if (next !== shownTheme) document.documentElement.dataset.island = shownTheme = next;
  // The first time the sky sets the colours they change at once; only later dusks and dawns ease (style.css).
  if (night !== null && document.documentElement.classList.contains('no-transition')) endFirstPaint();
}
/** Colours ease again, from the frame after the first ones were set. */
function endFirstPaint() {
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('no-transition')));
}
syncTheme(null);

// ---------- walking and flying (the maths is in walk.ts) ----------
const walker = new Walker();
const walkKeys = new Set<string>();
/** The touch controls: joystick, and the Jump and Down buttons. */
const touchWalk = { fwd: 0, side: 0, run: false, jump: false, down: false };
const walkWorld: WalkWorld = { heightAt: (x, z) => world!.heightAt(x, z), solids: [] };
const WALK_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'shift', 'c']);
const walkBtn = $<HTMLButtonElement>('walk');
const flyBtn = $<HTMLButtonElement>('fly');
const canvas = renderer.domElement;
const pointerLocked = () => document.pointerLockElement === canvas;
let unlockedAt = 0;
let shownFly = false;

/** What stands in the way: landmarks, the beings' structures, and every being's body (#187). */
function currentSolids(): Circle[] {
  const out = [...(world?.structureSolids() ?? [])];
  for (const l of snapshotLocations.values()) out.push({ x: l.position[0], z: l.position[2], r: footprint(l) });
  if (creature && agent && agent.mode !== 'unborn') {
    out.push({ x: creature.group.position.x, z: creature.group.position.z, r: creature.radius * 0.8 });
  }
  for (const { body: b, creature: c } of othersShown.values())
    if (b.mode !== 'unborn') out.push({ x: c.group.position.x, z: c.group.position.z, r: c.radius * 0.8 });
  return out;
}

function syncWalkUi() {
  const on = walker.active;
  document.body.classList.toggle('walking', on);
  document.body.classList.toggle('flying', on && walker.fly);
  walkBtn.setAttribute('aria-pressed', String(on));
  flyBtn.hidden = !on;
  flyBtn.setAttribute('aria-pressed', String(on && walker.fly));
  $('walk-mode').hidden = !on;
  $('walk-mode').textContent = walker.fly ? 'Fly' : 'Walk';
  $('jump-btn').textContent = walker.fly ? 'Up' : 'Jump';
  shownFly = walker.fly;
}

function showWalkHint() {
  if (pref.get('walkHint')) return;
  pref.set('walkHint', '1');
  const el = $('walk-hint');
  el.textContent = touchScreen
    ? 'Walk with the left thumb and drag anywhere else to look. Jump jumps; two taps on it, or the Fly button, switches flight.'
    : 'WASD or the arrow keys move. The mouse looks. Space jumps and Shift runs. Tap Space twice to fly (Space up, Shift or C down). V or Esc leaves.';
  el.hidden = false;
  setTimeout(() => (el.hidden = true), 10000);
}

function enterWalk() {
  if (walker.active || !world) return;
  if (replay.playing) return toast('The replay is playing. Skip it to walk the island.');
  // Start where you are looking, facing the way you were facing.
  let dx = controls.target.x - camera.position.x;
  let dz = controls.target.z - camera.position.z;
  if (Math.hypot(dx, dz) < 0.5) {
    const d = camera.getWorldDirection(new THREE.Vector3());
    [dx, dz] = [d.x, d.z];
  }
  walkWorld.solids = currentSolids();
  walker.enter(controls.target.x, controls.target.z, Math.atan2(-dx, -dz), eyeHeight(creature?.radius ?? 1.5), walkWorld);
  nav.release();
  nav.setAxis(0, 0);
  controls.enabled = false;
  camera.rotation.order = 'YXZ';
  (document.activeElement as HTMLElement | null)?.blur?.();
  togglePop('', false);
  if (!touchScreen) lockPointer();
  syncWalkUi();
  showWalkHint();
}

/** Hand the camera back to the orbit controls: a little way behind and above where you stood, looking the way you were. */
function exitWalk() {
  if (!walker.active) return;
  const [fx, fz] = walker.forward;
  const ahead: XZ = [walker.x + fx * 8, walker.z + fz * 8];
  const behind: XZ = [walker.x - fx * 6, walker.z - fz * 6];
  controls.target.set(ahead[0], groundAt(...ahead), ahead[1]);
  camera.position.set(behind[0], Math.max(walker.y, groundAt(...behind)) + 5, behind[1]);
  camera.rotation.order = 'XYZ';
  walker.exit();
  walkKeys.clear();
  touchWalk.jump = touchWalk.down = false;
  controls.enabled = true;
  if (pointerLocked()) document.exitPointerLock();
  syncWalkUi();
}
nav.beforeFlight = exitWalk;

const toggleWalk = () => (walker.active ? exitWalk() : enterWalk());
walkBtn.addEventListener('click', toggleWalk);
flyBtn.addEventListener('click', () => walker.setFly(!walker.fly));

function lockPointer() {
  try {
    const p = canvas.requestPointerLock() as unknown;
    if (p instanceof Promise) p.catch(() => undefined);
  } catch {
    /* no pointer lock here: dragging looks instead */
  }
}
document.addEventListener('pointerlockchange', () => {
  if (!pointerLocked()) {
    unlockedAt = performance.now();
    walkKeys.clear();
  }
});
/** Esc lets go of the mouse first; only a further Esc leaves walking. */
const escReleasedMouse = () => performance.now() - unlockedAt < 250;

document.addEventListener('mousemove', (e) => {
  if (walker.active && pointerLocked()) walker.look(e.movementX, e.movementY, WALK.mouseLook);
});
// Without the mouse locked (touch, or a browser that won't), dragging on the island looks around.
const drags = new Map<number, [number, number]>();
canvas.addEventListener('pointerdown', (e) => {
  if (!walker.active) return;
  if (e.pointerType === 'mouse' && !pointerLocked()) lockPointer();
  drags.set(e.pointerId, [e.clientX, e.clientY]);
});
canvas.addEventListener('pointermove', (e) => {
  const last = drags.get(e.pointerId);
  if (!last || !walker.active || pointerLocked()) return;
  walker.look(e.clientX - last[0], e.clientY - last[1], e.pointerType === 'mouse' ? WALK.mouseLook : WALK.touchLook);
  drags.set(e.pointerId, [e.clientX, e.clientY]);
});
for (const ev of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(ev, (e) => drags.delete(e.pointerId));

addEventListener('keydown', (e) => {
  if (!walker.active || isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (!WALK_KEYS.has(k)) return;
  e.preventDefault(); // Space and the arrows must not scroll or press a focused button
  walkKeys.add(k);
  if (k === ' ' && !e.repeat) walker.tapSpace(performance.now() / 1000);
});
addEventListener('keyup', (e) => {
  walkKeys.delete(e.key.toLowerCase());
  if (walker.active && e.key === ' ' && !isTyping(e)) e.preventDefault();
});
addEventListener('blur', () => walkKeys.clear());
document.addEventListener('visibilitychange', () => document.hidden && walkKeys.clear());

// Touch: Jump (Up in flight; two quick taps switch flight) and Down.
const holdButton = (id: string, on: (down: boolean) => void) => {
  const el = $(id);
  const set = (down: boolean) => (e: Event) => (e.preventDefault(), on(down));
  el.addEventListener('pointerdown', (e) => (el.setPointerCapture(e.pointerId), set(true)(e)));
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, set(false));
};
holdButton('jump-btn', (down) => {
  touchWalk.jump = down;
  if (down) walker.tapSpace(performance.now() / 1000);
});
holdButton('down-btn', (down) => (touchWalk.down = down));

function walkInput(): WalkInput {
  const k = walkKeys;
  const unit = (v: number) => Math.max(-1, Math.min(1, v));
  const key = (...names: string[]) => (names.some((n) => k.has(n)) ? 1 : 0);
  return {
    fwd: unit(key('w', 'arrowup') - key('s', 'arrowdown') + touchWalk.fwd),
    side: unit(key('d', 'arrowright') - key('a', 'arrowleft') + touchWalk.side),
    jump: k.has(' ') || touchWalk.jump,
    // The joystick pushed all the way runs; in flight there's no running, so that doesn't go down.
    sprint: k.has('shift') || (touchWalk.run && !walker.fly),
    down: k.has('c') || touchWalk.down,
  };
}

/** One frame of walking: move, then put the camera at the eyes. */
function stepWalk(dt: number) {
  walkWorld.solids = walker.fly ? [] : currentSolids();
  walker.update(dt, walkInput(), walkWorld);
  camera.position.set(walker.x, walker.y + walker.eye, walker.z);
  camera.rotation.set(walker.pitch, walker.yaw, 0);
  if (walker.fly !== shownFly) syncWalkUi();
}

const timer = new THREE.Timer();
const target = new THREE.Vector3();
renderer.setAnimationLoop((ts) => {
  timer.update(ts);
  const dt = Math.min(timer.getDelta(), 0.1);
  const t = timer.getElapsed();
  // While the replay plays, the being and clock shown are the replayed ones; `agent` stays the live being (the chat uses it).
  // It is Murmel's day, or another being's (#266): then that being is the one replayed, and Murmel is out of the picture.
  const replaying = replay.playing ? replay.being : null;
  const replayBase = replaying && replaying !== MURMEL ? (othersShown.get(replaying)?.body ?? agent) : replaying ? agent : null;
  const [replayed, shownPhase] = replayBase ? replay.frame(replayBase, dayPhase) : [null, dayPhase];
  const shownAgent = replaying === MURMEL ? replayed : agent;
  if (world && shownAgent && creature) {
    // Awake between journeys, it potters about its place (wander.ts); it glides between that and its route. Not in a
    // replay: those positions are on the replay's clock, so it is shown just where the replay has it.
    const live = !replay.playing;
    const place = snapshotLocations.get(shownAgent.locationId);
    const clock = islandClock.now(performance.now());
    // A landmark in use (climbing, leaning in, crouching): not during a replay, whose being is on another clock.
    const use =
      live && using && using.locationId === shownAgent.locationId && !shownAgent.travel && shownAgent.mode === 'awake'
        ? usePose(using.use, t - using.at)
        : null;
    if (!use) using = null;
    const idle = live && shownAgent.mode === 'awake' && !shownAgent.travel && !!place && clock !== null && !use;
    const home: XZ = [shownAgent.position[0], shownAgent.position[2]];
    const pose = idle
      ? wanderPose({
          place: place!,
          home,
          others: [...snapshotLocations.values()].filter((o) => o !== place),
          locomotion: shownAgent.identity.form.locomotion,
          idle,
          clock: clock!,
        })
      : { at: home, heading: null, moving: false };
    const now = !live ? 'replay' : shownAgent.travel ? 'travel' : idle ? 'idle' : use ? 'use' : 'still';
    if (now !== doing) {
      if (aimed && live) glide = { from: aimed, at: t };
      doing = now;
    }
    if (!live) glide = null;
    // Climbing, it goes in to the landmark and holds on to it.
    let aim = use && place && use.reach > 0 ? climbAt(place, home, use) : pose.at;
    if (glide) {
      aim = handoff(glide.from, aim, t - glide.at);
      if (t - glide.at > HANDOFF_S) glide = null;
    }
    aimed = aim;
    target.set(aim[0], shownAgent.position[1], aim[1]);
    shownPos.lerp(target, 1 - Math.exp(-dt * 6));
    // Using its landmark, it turns to it.
    const facing = use && place ? Math.atan2(place.position[0] - shownPos.x, place.position[2] - shownPos.z) : null;
    let dh = (facing ?? pose.heading ?? shownAgent.heading) - shownHeading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    shownHeading += dh * (1 - Math.exp(-dt * 5));
    const asleep = shownAgent.mode !== 'awake';
    const groundY = Math.max(world.heightAt(shownPos.x, shownPos.z), -0.2);
    creature.group.position.set(
      shownPos.x,
      groundY + creature.rideHeight * (asleep && shownAgent.identity.form.locomotion !== 'fly' ? 0.6 : asleep ? 0.25 : 1),
      shownPos.z,
    );
    creature.group.rotation.y = shownHeading;
    creature.update(asleep ? t * 0.3 : t, !!shownAgent.travel || pose.moving, asleep);
    if (use) {
      creature.group.position.y += use.lift;
      creature.body.rotation.x += use.lean;
      creature.body.scale.y *= use.squash;
    }
    creature.setNight(world.night());
    // Only the being whose day is replayed is in it.
    creature.group.visible = !replaying || replaying === MURMEL;
    // Other beings stand where the server has them, live; in a replay of one's own day, it is where the replay has it.
    for (const [id, { body: real, creature: c }] of othersShown) {
      const b = replaying === id && replayed ? replayed : real;
      c.group.visible = (!replaying || replaying === id) && b.mode !== 'unborn';
      if (!c.group.visible) continue;
      const sleeping = b.mode !== 'awake';
      c.group.position.set(b.position[0], Math.max(world.heightAt(b.position[0], b.position[2]), -0.2) + c.rideHeight, b.position[2]);
      c.group.rotation.y = b.heading;
      c.update(sleeping ? t * 0.3 : t, !!b.travel, sleeping);
      c.setNight(world.night());
    }
    world.update(Number.isFinite(pinnedPhase) ? pinnedPhase : shownPhase, t);
    if (t - themeClock > 1) {
      themeClock = t;
      syncTheme(world.night());
    }
    // Murmel's ring and shadow go with it: out of another being's replay.
    marker.visible = shownAgent.mode !== 'unborn' && creature.group.visible;
    marker.position.set(shownPos.x, groundY + 0.06, shownPos.z);
    creatureShadow.mesh.visible = shownAgent.mode !== 'unborn' && creature.group.visible;
    creatureShadow.place(shownPos.x, shownPos.z, groundAt, creature.group.position.y, world.night());
    wisp.visible = !walker.active && !nav.following && nav.walkedRecently();
    if (wisp.visible) {
      wisp.position.copy(controls.target).setY(controls.target.y + 0.3 + Math.sin(t * 2.4) * 0.12);
      wispHalo.scale.setScalar(1 + Math.sin(t * 3) * 0.12);
    }
    ring.scale.setScalar(1 + Math.sin(t * 2.2) * 0.08);
    ringMat.opacity = 0.45 + Math.sin(t * 2.2) * 0.15;
    // The beam fades in as you zoom out, so it can be spotted from across the island.
    beamMat.opacity = THREE.MathUtils.clamp((camera.position.distanceTo(creature.group.position) - 22) / 60, 0, 0.5);
    updateOffscreen();
    if (t - mapClock > 1 / 15) {
      mapClock = t;
      const f = walker.active ? camera.getWorldDirection(target) : controls.target.clone().sub(camera.position);
      minimap.setViewDirection(-Math.PI / 2 - Math.atan2(f.z, f.x));
      minimap.draw(t);
    }
  }
  if (walker.active && replay.playing) exitWalk();
  if (walker.active) stepWalk(dt);
  else {
    nav.update(dt, world ? (x, z) => world!.heightAt(x, z) : undefined);
    controls.update();
  }
  stepViewShift(dt);
  if (world && (islandShown || warmed)) {
    world.render(camera);
    labels.render(world.scene, camera);
    tuckTags();
    if (!islandShown) setTimeout(showIsland, 0);
  } else {
    if (world) warmUp();
    renderer.render(new THREE.Scene(), camera);
  }
});
