/// <reference types="vite/client" />
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { AgentState, ClientMessage, Item, ServerMessage, WorldEvent, WorldSnapshot } from '../../shared/types';
import { isViaSource } from '../../shared/via';
import { audioReady, enableAudio, playScore, type Score } from './music';
import { buildCreature, type Creature } from './creature/builder';
import { contactShadow } from './creature/shadow';
import { fadeUp } from './gfx/textures';
import { helloText } from './hello';
import { walletHtml, type WalletView } from './runway-words';
import type { PublicRunway } from '../../shared/runway';
import { MiniMap } from './minimap';
import { CameraNav } from './nav';
import { buildWorld, type Quality, type WorldView } from './scene';
import { islandTheme, type IslandTheme } from './theme';
import { touchJoystick } from './touch';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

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
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
controls.maxDistance = 110;

let world: WorldView | null = null;

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h);
  world?.setSize(w, h);
  labels.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------- state ----------
let agent: AgentState | null = null;
let dayPhase = 0.5;
/** Dev builds only: ?phase=0.5 pins the time of day (0 midnight, 0.5 noon), to check how the island looks. */
const pinnedPhase = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('phase') ?? NaN) : NaN;
let creature: Creature | null = null;
let creatureFormKey = '';
const shownPos = new THREE.Vector3();
let shownHeading = 0;

// ---------- finding the being: camera moves, a name tag, a glow on the ground, a beam, a map ----------
const nav = new CameraNav(camera, controls, () => (creature && agent && agent.mode !== 'unborn' ? creature.group.position : null));
/** How far to stand from the being to see it well: closer for a small one. */
const near = (k = 1) => k * (creature ? THREE.MathUtils.clamp(creature.radius * 4.5, 8, 14) : 14);
// Find finds it and follows it; it shows as pressed while the camera is following.
nav.onFollowChange((on) => $('find').setAttribute('aria-pressed', String(on)));
$('find').addEventListener('click', () => nav.findBeing(near()));
$('overview').addEventListener('click', () => nav.overview());
const isTyping = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest?.('input, select, textarea');
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return closeOverlays();
  if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'f' || e.key === 'F') nav.findBeing(near());
  if (e.key === 'o' || e.key === 'O') nav.overview();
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
}
$('panel-close').addEventListener('click', () => setPanelOpen(false));
$('panel-open').addEventListener('click', () => setPanelOpen(true));
setPanelOpen(pref.get('panel') !== 'closed');

// ---------- popovers (support, settings) and the welcome card ----------
const pops: Array<[button: string, pop: string]> = [
  ['support', 'support-pop'],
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
  if (!t.closest('.pop, #nav-buttons, #support, #welcome-support')) togglePop('', false);
  if (!t.closest('#map-slot')) minimap.setExpanded(false);
});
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
    $('welcome-go').focus();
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
$('welcome-go').addEventListener('click', () => {
  showWelcome(false);
  nav.findBeing(near(0.9));
});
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
  touchJoystick($('joystick'), (fwd, side, run) => nav.setAxis(fwd, side, run));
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

function flyToPlace(id: string) {
  const anchor = world?.locationAnchors.get(id);
  if (anchor) nav.flyTo(() => anchor.clone(), 24, false);
}

function ensureCreature(a: AgentState) {
  const key = JSON.stringify(a.identity.form);
  if (!world || key === creatureFormKey) return;
  if (creature) {
    creature.group.remove(tag);
    world.scene.remove(creature.group);
    creature.dispose();
  }
  creature = buildCreature(a.identity.form, { light: quality === 'high' });
  const box = new THREE.Box3().setFromObject(creature.group);
  tagHeight = Math.max(1.2, box.max.y + 0.35);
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
const fmtTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function renderAgent(a: AgentState) {
  $('unborn').hidden = a.mode !== 'unborn';
  $('name').textContent = a.identity.name || '…';
  $('self').textContent = a.identity.selfDescription;
  $('mode-badge').textContent = MODE_LABEL[a.mode] ?? a.mode;
  $('mode-badge').title = a.mode === 'hibernating' ? 'Its wallet ran out, so it is resting until money comes in.' : '';
  const here = snapshotLocations.get(a.locationId);
  $('where').textContent = a.travel ? `traveling to ${snapshotLocations.get(a.travel.path.at(-1)!)?.name}` : here ? `at ${here.name}` : '';
  ($('energy') as HTMLMeterElement).value = a.needs.energy;
  ($('satiety') as HTMLMeterElement).value = a.needs.satiety;
  ($('mood') as HTMLMeterElement).value = a.needs.mood;
  const fresh = a.lastSaid && Date.now() - a.lastSaid.at < 20_000;
  bubbleEl.style.display = fresh ? '' : 'none';
  if (fresh) bubbleEl.textContent = a.lastSaid!.text;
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
  ($('chat-text') as HTMLInputElement).placeholder = `Say something to ${name}…`;
  $('welcome-self').textContent = a.identity.selfDescription ? `In its own words: “${a.identity.selfDescription}”` : '';
  minimap.setAgent(a);
  // Offerings default to wherever it is now, until you pick a place yourself.
  if (!offerWhereTouched && !a.travel) ($('offer-where') as HTMLSelectElement).value = a.locationId;
}
let offerWhereTouched = false;
const MODE_LABEL: Record<string, string> = { awake: 'Awake', sleeping: 'Asleep', hibernating: 'Hibernating', unborn: 'Not born yet' };
$('offer-where').addEventListener('change', () => (offerWhereTouched = true));

const feed = $('feed');
function addEvent(e: WorldEvent) {
  if (e.data?.social) setTimeout(() => void loadFollowLinks(), 8000); // its new post, once the platforms answer
  if (
    e.type === 'action' &&
    !e.data?.social &&
    !e.text.startsWith('New goal') &&
    !e.text.includes('wants a new ability') &&
    !e.text.includes('leaves a note')
  ) {
    if (e.data?.artifactId) refreshStudio();
    return; // keep the stream about the mind
  }
  const div = document.createElement('div');
  div.className = `ev ${e.type}${e.data?.social ? ' own-post' : ''}`;
  const me = storedName().toLowerCase();
  if (me && String(e.data?.visitor ?? '').toLowerCase() === me && e.actor !== 'visitor') div.classList.add('for-me');
  const who =
    e.type === 'chat' ? `${esc(String(e.data?.visitor ?? 'visitor'))}: ` : e.type === 'said' ? `${esc(agent?.identity.name ?? '')}: ` : '';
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
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  feed.appendChild(div);
  while (feed.children.length > 300) feed.firstChild!.remove();
  if (atBottom) feed.scrollTop = feed.scrollHeight;
  if (e.type === 'journal' && activeTab === 'journal') loadJournal();
  if (e.type === 'thought' && e.data?.reflection) loadBeliefs();
  if (e.data?.artifactId || e.type === 'system') refreshStudio();
  if (e.type === 'system' && /released|shop|membership|tip/i.test(e.text)) void loadListings();
  if (activeTab === 'abilities' && (e.type === 'ritual' || e.type === 'system' || e.text.includes('new ability'))) void loadAbilities();
}

/** Only replay music for events that arrive live, not the backlog in a snapshot. */
let live = false;

async function loadWallet() {
  try {
    const { status, runway } = (await (await fetch('/api/wallet')).json()) as { status: WalletView; runway?: PublicRunway };
    // The server's runway, so the page and the being's own numbers can't disagree. Links are checked again here.
    const r = runway ? { ...runway, supportUrl: safeUrl(runway.supportUrl ?? '') ?? null } : undefined;
    $('wallet').innerHTML = walletHtml(status, r, agent?.identity.name || 'it');
  } catch {
    /* server restarting */
  }
}

interface DigestView {
  day: string;
  sentences: string[];
  quote: string | null;
  today: boolean;
  prev: string;
  next: string | null;
}
let digestDay: string | null = null; // null = today

/** "Today on the island": a short summary of a day, built from its records. */
async function digestCard(): Promise<string> {
  try {
    const r = await fetch(`/api/digest${digestDay ? `?day=${encodeURIComponent(digestDay)}` : ''}`);
    if (!r.ok) return '';
    const d: DigestView = await r.json();
    const label = d.today
      ? 'Today on the island'
      : new Date(`${d.day}T12:00:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
    return `<div class="digest"><div class="digest-head"><button type="button" data-day="${esc(d.prev)}" title="Day before">‹</button><b>${esc(label)}</b>${d.next ? `<button type="button" data-day="${esc(d.next)}" title="Next day">›</button>` : '<span></span>'}</div>${d.sentences.map((s) => `<p>${esc(s)}</p>`).join('')}${d.quote ? `<blockquote>${esc(d.quote)}</blockquote>` : ''}</div>`;
  } catch {
    return '';
  }
}

async function loadJournal() {
  const [entries, card] = await Promise.all([
    (await fetch('/api/journal')).json() as Promise<Array<{ at: number; text: string }>>,
    digestCard(),
  ]);
  $('journal').innerHTML =
    card +
    '<p class="journal-page"><a href="/journal" target="_blank" rel="noopener">Read the whole journal on one page</a></p>' +
    (entries.length
      ? entries
          .reverse()
          .map((e) => `<div class="entry"><time>${new Date(e.at).toLocaleString()}</time>${esc(e.text)}</div>`)
          .join('')
      : '<p class="ev">Nothing written yet. It writes in its journal when it stops to look back on its day.</p>');
}
$('journal').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('.digest-head button[data-day]') as HTMLButtonElement | null;
  if (!b) return;
  const today = new Date();
  const t = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  digestDay = b.dataset.day === t ? null : b.dataset.day!;
  void loadJournal();
});

interface WorkSummary {
  id: number;
  kind: 'art' | 'code' | 'writing' | 'music';
  source?: string;
  title: string;
  statement: string;
  status: string;
  exhibitSlot: number | null;
}

interface Listing {
  id: number;
  kind: 'work' | 'bundle' | 'membership' | 'tip_jar';
  channel: string;
  title: string;
  priceUsd: number | null;
  payWhatYouWant?: boolean;
  url: string | null;
  artifactId: number | null;
  artifactIds?: number[] | null;
}
let listings: Listing[] = [];
const safeUrl = (u: string | null) => (u && /^https:\/\//.test(u) ? u : null);
const priceText = (l: Listing) =>
  l.kind === 'tip_jar'
    ? 'any amount'
    : l.kind === 'membership'
      ? `$${l.priceUsd ?? '?'} a month`
      : l.payWhatYouWant
        ? `$${l.priceUsd ?? 0} or more`
        : `$${l.priceUsd ?? '?'}`;

/** What's for sale, for the Support popover and the Studio's Buy links. */
interface SocialPost {
  at: number;
  text: string;
  artifactId: number | null;
  links: Array<{ platform: string; url: string }>;
}

/** Its own social accounts and posts: follow links (Support popover, welcome card) and the Posts tab. */
async function loadFollowLinks() {
  let accounts: Array<{ platform: string; handle: string; url: string }>;
  let posts: SocialPost[];
  try {
    const d = await (await fetch('/api/social')).json();
    accounts = d.accounts ?? [];
    posts = d.posts ?? [];
  } catch {
    return;
  }
  const links = accounts.filter((a) => safeUrl(a.url));
  const anchors = (cls = '') =>
    links
      .map(
        (a) =>
          `<a${cls ? ` class="${cls}"` : ''} href="${esc(safeUrl(a.url)!)}" target="_blank" rel="noopener me" title="@${esc(a.handle)}">${esc(a.platform)}</a>`,
      )
      .join(cls ? ' ' : ', ');
  const name = agent?.identity.name || 'it';
  $('follow-links').hidden = false;
  $('follow-links').innerHTML =
    `Follow it ${links.length ? `on ${anchors()}, or ` : ''}by <a href="/feed.xml" target="_blank" rel="noopener">RSS</a>.`;
  $('welcome-follow').hidden = !links.length;
  $('welcome-follow').innerHTML = links.length ? `It has its own accounts too: ${anchors()}` : '';
  const when = (at: number) => `${new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })} ${fmtTime(at)}`;
  $('posts').innerHTML =
    `<div class="follow-row">${links.length ? `Follow ${esc(name)} ${anchors('follow-btn')}` : ''}<a class="follow-btn" href="/feed.xml" target="_blank" rel="noopener" title="Journal, works and posts as an RSS feed">RSS</a></div>` +
    (posts.length
      ? posts
          .map(
            (p) =>
              `<div class="ev social-post"><time>${when(p.at)}</time>${esc(p.text)}` +
              (p.artifactId !== null ? `<img class="post-art" loading="lazy" alt="" src="/api/artifacts/${p.artifactId}/art.svg" />` : '') +
              `<div class="post-links">${p.links
                .filter((l) => safeUrl(l.url))
                .map((l) => `<a href="${esc(safeUrl(l.url)!)}" target="_blank" rel="noopener">on ${esc(l.platform)}</a>`)
                .join(', ')}</div></div>`,
          )
          .join('')
      : `<p class="ev">${links.length ? 'Nothing posted yet.' : 'It has no social accounts yet.'}</p>`);
  // A work that isn't art has no picture: drop the empty image.
  $('posts')
    .querySelectorAll<HTMLImageElement>('img.post-art')
    .forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
}

async function loadListings() {
  try {
    const all: Listing[] = await (await fetch('/api/releases')).json();
    listings = all.filter((l) => l.channel === 'shop' && safeUrl(l.url));
  } catch {
    return;
  }
  const tip = listings.find((l) => l.kind === 'tip_jar');
  const support = listings.filter((l) => l.kind === 'membership');
  const things = listings.filter((l) => l.kind === 'work' || l.kind === 'bundle');
  const row = (l: Listing) =>
    `<li><a href="${esc(safeUrl(l.url)!)}" target="_blank" rel="noopener" data-click="buy:${l.id}">${esc(l.title)}</a><span class="price">${esc(priceText(l))}</span></li>`;
  const donate = $('donate') as HTMLAnchorElement;
  donate.hidden = !tip;
  if (tip) {
    donate.href = safeUrl(tip.url)!;
    donate.textContent = `Leave a tip${(tip.priceUsd ?? 0) > 1 ? ` of $${tip.priceUsd} or more` : ''}`;
  }
  $('support-list').innerHTML = [...support, ...things.slice(-8).reverse()].map(row).join('');
  const first = safeUrl(listings[0]?.url ?? null);
  $('shop-link').hidden = !first;
  if (first) ($('shop-link') as HTMLAnchorElement).href = new URL(first).origin;
  await loadFollowLinks();
  if (activeTab === 'studio') refreshStudio();
}
const listingFor = (artifactId: number) => listings.find((l) => l.artifactId === artifactId || l.artifactIds?.includes(artifactId));
const buyLink = (id: number) => {
  const l = listingFor(id);
  return l
    ? ` <a class="buy" href="${esc(safeUrl(l.url)!)}" target="_blank" rel="noopener" data-click="buy:${l.id}">Buy it for ${esc(priceText(l))}</a>`
    : '';
};

async function loadStudio() {
  let works: WorkSummary[];
  try {
    works = await (await fetch('/api/artifacts')).json();
  } catch {
    return;
  }
  const slots: Array<string | null> = [null, null, null];
  for (const w of works)
    if (w.kind === 'art' && w.exhibitSlot !== null && w.exhibitSlot < slots.length) slots[w.exhibitSlot] = `/api/artifacts/${w.id}/art.svg`;
  world?.setExhibits(slots);
  const featured = highlighted === null ? undefined : works.find((w) => w.id === highlighted);
  const rest = featured ? works.filter((w) => w !== featured) : works;
  if (featured?.kind === 'writing' && !openWriting.has(featured.id)) void openText(featured.id).then(() => refreshStudio()); // shared writing opens straight away
  const name = esc(agent?.identity.name || 'it');
  $('studio').innerHTML = works.length
    ? (featured ? plate(featured) : '') +
      (featured && rest.length ? `<p class="rest-head">Everything else <span class="being-name">${name}</span> has made</p>` : '') +
      `<div class="works">${rest
        .map((w) =>
          w.kind === 'art'
            ? `<figure data-id="${w.id}" data-title="${esc(w.title)}" title="${esc(w.statement)}"><img loading="lazy" alt="${esc(w.title)}" src="/api/artifacts/${w.id}/art.svg" /><figcaption>${esc(w.title)}<div class="status">${workStatus(w)}</div>${buyLink(w.id)}${SHARE_BUTTON}</figcaption></figure>`
            : `<div class="code-work ev" data-id="${w.id}" data-kind="${w.kind}" data-title="${esc(w.title)}"><b>${esc(w.title)}</b> <span class="status">${w.kind === 'writing' ? esc((w.source ?? 'writing').replace('_', ' ')) + ', ' : ''}${workStatus(w)}</span>${buyLink(w.id)}${SHARE_BUTTON}<br>${esc(w.statement)}${w.kind === 'music' ? '<br><button class="play">Play</button>' : w.kind === 'writing' ? (openWriting.has(w.id) ? `<blockquote>${esc(openWriting.get(w.id)!)}</blockquote>` : '<br><button class="read">Read</button>') : ''}</div>`,
        )
        .join('')}</div>`
    : '<p class="ev">It has not made anything yet. Its drawings, writing and music appear here as soon as it makes them.</p>';
}

const WORK_WORDS: Record<string, string> = {
  poem: 'A poem',
  story: 'A story',
  letter: 'A letter',
  essay: 'An essay',
  lyrics: 'Lyrics',
  journal_zine: 'A zine',
};
/** "A poem", "A drawing", "Music": what a work is, to start a sentence. */
const workWord = (w: WorkSummary) =>
  w.kind === 'art' ? 'A drawing' : w.kind === 'music' ? 'Music' : w.kind === 'code' ? 'Code' : (WORK_WORDS[w.source ?? ''] ?? 'Writing');

/** A shared work, shown whole at the top of the Studio for whoever followed its link. */
function plate(w: WorkSummary): string {
  const name = esc(agent?.identity.name || 'it');
  const body =
    w.kind === 'music'
      ? '<button class="play">Play</button>'
      : w.kind === 'writing'
        ? openWriting.has(w.id)
          ? `<blockquote>${esc(openWriting.get(w.id)!)}</blockquote>`
          : '<button class="read">Read</button>'
        : '';
  return (
    `<article class="plate" data-id="${w.id}" data-kind="${w.kind}" data-title="${esc(w.title)}">` +
    (w.kind === 'art' ? `<img alt="${esc(w.title)}" src="/api/artifacts/${w.id}/art.svg" />` : '') +
    `<h2>${esc(w.title)}</h2><p class="by">${workWord(w)} by <span class="being-name">${name}</span>, ${workStatus(w)}.</p>` +
    (w.statement ? `<p class="statement">${esc(w.statement)}</p>` : '') +
    body +
    `<p class="plate-actions">${buyLink(w.id)}${SHARE_BUTTON}</p></article>`
  );
}

/** This browser has signed in to the keeper's desk: its visits and clicks aren't counted. */
const KEEPER_DEVICE = (() => {
  try {
    return localStorage.getItem('keeper') === '1';
  } catch {
    return false;
  }
})();

// Arrived by a tagged link (?via=bluesky, hn, launch… see shared/via.ts): count it once, then tidy the address
// so a reload or a copied link doesn't count again. Counted here, not on the server, so link-preview bots don't count.
{
  const params = new URLSearchParams(location.search);
  const via = params.get('via');
  if (via) {
    if (isViaSource(via)) report(`via:${via}`);
    params.delete('via');
    const rest = params.toString();
    history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
}

/** Arrived through a work's share page (/work/<id>): that work is shown whole at the top of the Studio. */
const sharedMatch = location.pathname.match(/^\/work\/(\d{1,6})$/);
const sharedWork: number | null = sharedMatch ? Number(sharedMatch[1]) : null;
/** The work shown whole, kept across studio refreshes. */
const highlighted: number | null = sharedWork;
const SHARE_BUTTON = ' <button class="share" title="Share a link to this work">share</button>';
/** Where a work stands, in plain words. */
function workStatus(w: WorkSummary): string {
  const s = listingFor(w.id)
    ? 'for sale'
    : ((
        { draft: 'not shared yet', proposed: 'waiting to be released', released: 'released', rejected: 'kept private' } as Record<
          string,
          string
        >
      )[w.status] ?? w.status);
  return esc(s) + (w.exhibitSlot !== null ? ', on the gallery wall' : '');
}

/** Count a click on the server (per day, never who). Never blocks the click. */
function report(key: string) {
  if (KEEPER_DEVICE) return;
  try {
    navigator.sendBeacon?.(`/api/click?k=${encodeURIComponent(key)}`);
  } catch {
    /* counting is best-effort */
  }
}
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>('[data-click]');
  if (a?.dataset.click) report(a.dataset.click);
});

/** Writing the visitor has opened stays open when the studio list refreshes. */
const openWriting = new Map<number, string>();

$('studio').addEventListener('click', async (ev) => {
  const btn = (ev.target as HTMLElement).closest('button');
  const card = btn?.closest<HTMLElement>('[data-id]');
  if (!btn || !card) return;
  const id = card.dataset.id;
  if (btn.classList.contains('share')) return void shareWork(Number(id), card.dataset.title ?? '');
  if (btn.classList.contains('play') || btn.classList.contains('read')) report(`work_open:${id}`);
  if (btn.classList.contains('play')) {
    await enableAudio();
    syncSoundButton();
    playScore(await (await fetch(`/api/artifacts/${id}/score`)).json());
  } else if (btn.classList.contains('read')) {
    const text = await openText(Number(id));
    const box = document.createElement('blockquote');
    box.textContent = text;
    btn.replaceWith(box);
  }
});

/** Fetch a piece of writing and keep it open across studio refreshes. */
async function openText(id: number): Promise<string> {
  const w = await (await fetch(`/api/artifacts/${id}/text`)).json();
  openWriting.set(id, w.text ?? '');
  return w.text ?? '';
}

async function shareWork(id: number, title: string) {
  const url = `${location.origin}/work/${id}?via=share`;
  try {
    if (navigator.share) return await navigator.share({ title, url });
    await navigator.clipboard.writeText(url);
    toast('Link copied. Anyone who opens it sees this work.');
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') toast(url); // no clipboard: show the link to copy by hand
  }
}

async function loadAbilities() {
  try {
    const [{ charter }, list] = await Promise.all([(await fetch('/api/charter')).json(), (await fetch('/api/abilities')).json()]);
    const rows = (
      list as Array<{ name: string; kind: string; description: string; why: string; status: string; note: string; uses: number }>
    )
      .map(
        (a) =>
          `<div class="ability ev"><b>${esc(a.name)}</b> <span class="status">${esc(a.kind)}, ${esc(a.status)}${a.kind === 'ritual' ? `, used ${a.uses} time${a.uses === 1 ? '' : 's'}` : ''}</span><br>${esc(a.description)}<br><em>Why: ${esc(a.why)}</em>${a.note ? `<br>Keeper: ${esc(a.note)}` : ''}</div>`,
      )
      .join('');
    $('abilities').innerHTML =
      `<p class="hint">Abilities it chose for itself. Rituals combine things it can already do; requests ask for something new to be built.</p>${rows || '<p class="ev">It has not asked for anything yet.</p>'}<details><summary>Its charter</summary><pre class="charter">${esc(charter)}</pre></details>`;
  } catch {
    /* server restarting */
  }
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

let studioTimer: ReturnType<typeof setTimeout> | undefined;
function refreshStudio() {
  clearTimeout(studioTimer);
  studioTimer = setTimeout(loadStudio, 400);
}

async function loadBeliefs() {
  const { beliefs } = await (await fetch('/api/mind')).json();
  $('beliefs').innerHTML = beliefs.length
    ? `<ul>${beliefs.map((b: string) => `<li>${esc(b)}</li>`).join('')}</ul>`
    : '<p class="ev">It has not reflected yet. Beliefs appear once it has looked back on a few days.</p>';
}

let activeTab = 'feed';
document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    activeTab = b.dataset.tab!;
    document
      .querySelectorAll('#tabs button')
      .forEach((x) => (x.classList.toggle('active', x === b), x.setAttribute('aria-selected', String(x === b))));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === activeTab));
    if (activeTab === 'journal') void loadJournal();
    if (activeTab === 'beliefs') void loadBeliefs();
    if (activeTab === 'studio') {
      void loadStudio();
      report('studio_open');
    }
    if (activeTab === 'abilities') void loadAbilities();
    if (activeTab === 'posts') void loadFollowLinks();
  }),
);

/** Open the panel at the Studio, with room to see the works on a phone. Goes through the tab, so it counts as a Studio open. */
function openStudio() {
  setPanelOpen(true);
  setSheetTall(true);
  document.querySelector<HTMLButtonElement>('#tabs button[data-tab="studio"]')?.click();
}

// A work's share page opens the Studio, where that work is waiting.
if (sharedWork !== null) openStudio();

function toast(text: string) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}

// ---------- network ----------
let ws: WebSocket | null = null;
const send = (m: ClientMessage) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
const snapshotLocations = new Map<string, WorldSnapshot['locations'][number]>();

function storedName(): string {
  try {
    return localStorage.getItem('visitorName') ?? '';
  } catch {
    return '';
  }
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${KEEPER_DEVICE ? '?keeper=1' : ''}`);
  ws.onopen = () => {
    $('reconnect').hidden = true;
    const n = storedName();
    if (n) send({ type: 'hello', visitorName: n });
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data) as ServerMessage;
    if (m.type === 'snapshot') onSnapshot(m.snapshot);
    else if (m.type === 'agent') {
      agent = m.agent;
      dayPhase = m.dayPhase;
      ensureCreature(agent);
      renderAgent(agent);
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
      for (const o of ($('offer-where') as HTMLSelectElement).options)
        o.textContent = snapshotLocations.get(o.value)?.name ?? o.textContent;
    } else if (m.type === 'event') {
      if (m.event.id === -1) toast(m.event.text);
      else addEvent(m.event);
    }
  };
  ws.onclose = () => {
    // Only say so if it was working before; the first load has its own "Waking the island…".
    if (world) $('reconnect').hidden = false;
    setTimeout(connect, 2000);
  };
}

function onSnapshot(s: WorldSnapshot) {
  $('loading').classList.add('done');
  setTimeout(() => ($('loading').hidden = true), 700);
  if (!world) {
    world = buildWorld(s.locations, renderer, quality);
    world.setSize(innerWidth, innerHeight);
    for (const l of s.locations) snapshotLocations.set(l.id, l);
    const where = $('offer-where') as HTMLSelectElement;
    where.innerHTML = s.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    // Arrive from above the island, then glide down to it.
    camera.position.set(45, 70, 75);
    controls.target.set(0, 0, 0);
    setTimeout(() => nav.findBeing(near(1.15)), 400);
  }
  minimap.setLocations(s.locations);
  world.syncLocations(s.locations);
  world.setItems(s.items);
  world.setDecor(s.structures, s.plants);
  world.setPlaceNames(s.locations);
  for (const l of s.locations) snapshotLocations.set(l.id, l);
  agent = s.agent;
  dayPhase = s.dayPhase;
  shownPos.set(...s.agent.position);
  ensureCreature(agent);
  renderAgent(agent);
  feed.innerHTML = '';
  live = false;
  s.recentEvents.forEach(addEvent);
  live = true;
  void loadStudio();
  feed.scrollTop = feed.scrollHeight;
}

$('chat').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('chat-text') as HTMLInputElement;
  const text = input.value.trim();
  if (!text) return;
  send({ type: 'chat', text });
  input.value = '';
  if (agent?.mode === 'awake')
    toast(`${agent.identity.name || 'It'} heard you. It may answer when it next thinks, usually within a minute.`);
  else if (agent)
    toast(
      `${agent.identity.name || 'It'} is ${agent.mode === 'sleeping' ? 'asleep' : agent.mode}; your words will be waiting when it wakes.`,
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
renderer.domElement.addEventListener('dblclick', () => nav.findBeing(near()));
const raycaster = new THREE.Raycaster();
let downAt: [number, number] | null = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || !creature || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  raycaster.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
  if (raycaster.intersectObject(creature.group, true).length) nav.findBeing(near(0.75));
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
  // The visible part of the world is the screen minus the side panel (or the bottom panel on phones).
  const panelOpen = !document.body.classList.contains('panel-closed');
  const panel = $('panel').getBoundingClientRect();
  const right = innerWidth > 720 && panelOpen ? panel.left - 16 : innerWidth - 16;
  const bottom = innerWidth <= 720 && panelOpen ? panel.top - 16 : innerHeight - 16;
  let px = ((projected.x + 1) / 2) * innerWidth;
  let py = ((1 - projected.y) / 2) * innerHeight;
  if (!behind && px > 16 && px < right && py > 16 && py < bottom) return void (offscreen.hidden = true);
  const cx = right / 2;
  const cy = bottom / 2;
  if (behind) {
    px = 2 * cx - px;
    py = 2 * cy - py;
  }
  const angle = Math.atan2(py - cy, px - cx);
  const k = Math.min((right / 2 - 70) / Math.abs(Math.cos(angle) || 1e-6), (bottom / 2 - 24) / Math.abs(Math.sin(angle) || 1e-6));
  offscreen.style.left = `${cx + Math.cos(angle) * k}px`;
  offscreen.style.top = `${cy + Math.sin(angle) * k}px`;
  offscreen.innerHTML = `<span class="arrow" style="transform: rotate(${angle}rad)">➜</span> ${esc(agent.identity.name || 'it')}`;
  offscreen.hidden = false;
}
let mapClock = 0;

connect();
void loadWallet();
void loadListings();
setInterval(loadWallet, 15_000);
setInterval(loadListings, 5 * 60_000);

// ---------- frame loop ----------
// The panel takes the island's day or night, checked about once a second from the sky.
let shownTheme: IslandTheme | null = null;
let themeClock = -1;
function syncTheme(night: number | null) {
  const next = islandTheme(night, shownTheme, matchMedia('(prefers-color-scheme: dark)').matches);
  if (next !== shownTheme) document.documentElement.dataset.island = shownTheme = next;
}
syncTheme(null);

const timer = new THREE.Timer();
const target = new THREE.Vector3();
renderer.setAnimationLoop((ts) => {
  timer.update(ts);
  const dt = Math.min(timer.getDelta(), 0.1);
  const t = timer.getElapsed();
  if (world && agent && creature) {
    target.set(...agent.position);
    shownPos.lerp(target, 1 - Math.exp(-dt * 6));
    let dh = agent.heading - shownHeading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    shownHeading += dh * (1 - Math.exp(-dt * 5));
    const asleep = agent.mode !== 'awake';
    const groundY = Math.max(world.heightAt(shownPos.x, shownPos.z), -0.2);
    creature.group.position.set(
      shownPos.x,
      groundY + creature.rideHeight * (asleep && agent.identity.form.locomotion !== 'fly' ? 0.6 : asleep ? 0.25 : 1),
      shownPos.z,
    );
    creature.group.rotation.y = shownHeading;
    creature.update(asleep ? t * 0.3 : t, !!agent.travel, asleep);
    creature.setNight(world.night());
    world.update(Number.isFinite(pinnedPhase) ? pinnedPhase : dayPhase, t);
    if (t - themeClock > 1) {
      themeClock = t;
      syncTheme(world.night());
    }
    marker.visible = agent.mode !== 'unborn';
    marker.position.set(shownPos.x, groundY + 0.06, shownPos.z);
    creatureShadow.mesh.visible = agent.mode !== 'unborn';
    creatureShadow.place(shownPos.x, shownPos.z, groundAt, creature.group.position.y, world.night());
    wisp.visible = !nav.following && nav.walkedRecently();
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
      const f = controls.target.clone().sub(camera.position);
      minimap.setViewDirection(-Math.PI / 2 - Math.atan2(f.z, f.x));
      minimap.draw(t);
    }
  }
  nav.update(dt, world ? (x, z) => world!.heightAt(x, z) : undefined);
  controls.update();
  if (world) world.render(camera);
  else renderer.render(new THREE.Scene(), camera);
  if (world) labels.render(world.scene, camera);
});
