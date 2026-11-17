import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { AgentState, ClientMessage, Item, ServerMessage, WorldEvent, WorldSnapshot } from '../../shared/types';
import { audioReady, enableAudio, playScore, type Score } from './music';
import { buildCreature, type Creature } from './creature/builder';
import { buildWorld, type WorldView } from './scene';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- renderer ----------
const stage = $('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
stage.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.domElement.style.position = 'absolute';
labels.domElement.style.top = '0';
labels.domElement.style.pointerEvents = 'none';
stage.appendChild(labels.domElement);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
camera.position.set(30, 28, 40);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 6;
controls.maxDistance = 110;

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h);
  labels.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------- state ----------
let world: WorldView | null = null;
let agent: AgentState | null = null;
let dayPhase = 0.5;
let creature: Creature | null = null;
let creatureFormKey = '';
const shownPos = new THREE.Vector3();
let shownHeading = 0;
let follow = true;
controls.addEventListener('start', () => (follow = false));

const bubbleEl = document.createElement('div');
bubbleEl.className = 'bubble';
const bubble = new CSS2DObject(bubbleEl);

function ensureCreature(a: AgentState) {
  const key = JSON.stringify(a.identity.form);
  if (!world || key === creatureFormKey) return;
  if (creature) {
    creature.group.remove(bubble);
    world.scene.remove(creature.group);
    creature.dispose();
  }
  creature = buildCreature(a.identity.form);
  creature.group.add(bubble);
  bubble.position.set(0, 1.6, 0);
  world.scene.add(creature.group);
  creatureFormKey = key;
  if (shownPos.lengthSq() === 0) shownPos.set(...a.position);
}

// ---------- UI ----------
const fmtTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function renderAgent(a: AgentState) {
  $('unborn').hidden = a.mode !== 'unborn';
  $('name').textContent = a.identity.name || '…';
  $('self').textContent = a.identity.selfDescription;
  $('mode-badge').textContent = a.mode === 'awake' ? `awake · thinking ${a.thinkingMode}` : a.mode;
  const here = snapshotLocations.get(a.locationId);
  $('where').textContent = a.travel ? `traveling to ${snapshotLocations.get(a.travel.path.at(-1)!)?.name}` : here ? `at ${here.name}` : '';
  ($('energy') as HTMLMeterElement).value = a.needs.energy;
  ($('satiety') as HTMLMeterElement).value = a.needs.satiety;
  ($('mood') as HTMLMeterElement).value = a.needs.mood;
  const fresh = a.lastSaid && Date.now() - a.lastSaid.at < 12_000;
  bubbleEl.style.display = fresh ? '' : 'none';
  if (fresh) bubbleEl.textContent = a.lastSaid!.text;
}

const feed = $('feed');
function addEvent(e: WorldEvent) {
  if (e.type === 'action' && !e.text.startsWith('New goal') && !e.text.includes('wants a new ability') && !e.text.includes('leaves a note')) {
    if (e.data?.artifactId) refreshStudio();
    return; // keep the stream about the mind
  }
  const div = document.createElement('div');
  div.className = `ev ${e.type}`;
  const me = storedName().toLowerCase();
  if (me && String(e.data?.visitor ?? '').toLowerCase() === me && e.actor !== 'visitor') div.classList.add('for-me');
  const who = e.type === 'chat' ? `${esc(String(e.data?.visitor ?? 'visitor'))}: ` : e.type === 'said' ? `${esc(agent?.identity.name ?? '')}: ` : '';
  div.innerHTML = `<time>${fmtTime(e.at)}</time>${who}${esc(e.text)}`;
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
  if (activeTab === 'abilities' && (e.type === 'ritual' || e.type === 'system' || e.text.includes('new ability'))) void loadAbilities();
}

/** Only replay music for events that arrive live, not the backlog in a snapshot. */
let live = false;

async function loadWallet() {
  try {
    const { status } = await (await fetch('/api/wallet')).json();
    const runway = status.burnPerDay > 0 ? `${Math.floor(status.balance / status.burnPerDay)} days runway` : 'runway unknown';
    $('wallet').innerHTML = `wallet <b>$${status.balance.toFixed(2)}</b> · today $${status.spentToday.toFixed(3)} / $${status.dailyCap.toFixed(2)} · ${runway} · income 7d $${status.incomeLast7d.toFixed(2)}`;
  } catch {
    /* server restarting */
  }
}

async function loadJournal() {
  const entries: Array<{ at: number; text: string }> = await (await fetch('/api/journal')).json();
  $('journal').innerHTML = entries.length
    ? entries.reverse().map((e) => `<div class="entry"><time>${new Date(e.at).toLocaleString()}</time>${esc(e.text)}</div>`).join('')
    : '<p class="ev">Nothing written yet.</p>';
}

interface WorkSummary {
  id: number;
  kind: 'art' | 'code' | 'writing' | 'music';
  source?: string;
  title: string;
  statement: string;
  status: string;
  exhibitSlot: number | null;
}

async function loadStudio() {
  let works: WorkSummary[];
  try {
    works = await (await fetch('/api/artifacts')).json();
  } catch {
    return;
  }
  const slots: Array<string | null> = [null, null, null];
  for (const w of works) if (w.kind === 'art' && w.exhibitSlot !== null && w.exhibitSlot < slots.length) slots[w.exhibitSlot] = `/api/artifacts/${w.id}/art.svg`;
  world?.setExhibits(slots);
  $('studio').innerHTML = works.length
    ? `<div class="works">${works
        .map((w) =>
          w.kind === 'art'
            ? `<figure title="${esc(w.statement)}"><img loading="lazy" alt="${esc(w.title)}" src="/api/artifacts/${w.id}/art.svg" /><figcaption>${esc(w.title)}<div class="status">#${w.id} · ${esc(w.status)}${w.exhibitSlot !== null ? ' · on the wall' : ''}</div></figcaption></figure>`
            : `<div class="code-work ev" data-id="${w.id}" data-kind="${w.kind}">${WORK_ICON[w.kind]} <b>${esc(w.title)}</b> <span class="status">#${w.id} · ${w.kind === 'writing' ? esc(w.source ?? 'writing') + ' · ' : ''}${esc(w.status)}</span><br>${esc(w.statement)}${w.kind === 'music' ? '<br><button class="play">▶ play</button>' : w.kind === 'writing' ? (openWriting.has(w.id) ? `<blockquote>${esc(openWriting.get(w.id)!)}</blockquote>` : '<br><button class="read">read</button>') : ''}</div>`,
        )
        .join('')}</div>`
    : '<p class="ev">It has not made anything yet.</p>';
}

const WORK_ICON: Record<string, string> = { code: '⌨', writing: '✎', music: '♪', art: '◐' };
/** Writing the visitor has opened stays open when the studio list refreshes. */
const openWriting = new Map<number, string>();

$('studio').addEventListener('click', async (ev) => {
  const btn = (ev.target as HTMLElement).closest('button');
  const card = btn?.closest<HTMLElement>('[data-id]');
  if (!btn || !card) return;
  const id = card.dataset.id;
  if (btn.classList.contains('play')) {
    await enableAudio();
    syncSoundButton();
    playScore(await (await fetch(`/api/artifacts/${id}/score`)).json());
  } else if (btn.classList.contains('read')) {
    const w = await (await fetch(`/api/artifacts/${id}/text`)).json();
    openWriting.set(Number(id), w.text);
    const box = document.createElement('blockquote');
    box.textContent = w.text;
    btn.replaceWith(box);
  }
});

async function loadAbilities() {
  try {
    const [{ charter }, list] = await Promise.all([(await fetch('/api/charter')).json(), (await fetch('/api/abilities')).json()]);
    const rows = (list as Array<{ name: string; kind: string; description: string; why: string; status: string; note: string; uses: number }>)
      .map(
        (a) =>
          `<div class="ability ev"><b>${esc(a.name)}</b> <span class="status">${esc(a.kind)} · ${esc(a.status)}${a.kind === 'ritual' ? ` · used ${a.uses}×` : ''}</span><br>${esc(a.description)}<br><em>Why: ${esc(a.why)}</em>${a.note ? `<br>Keeper: ${esc(a.note)}` : ''}</div>`,
      )
      .join('');
    $('abilities').innerHTML = `<p class="hint">Abilities it chose for itself. Rituals combine things it can already do; requests ask for something new to be built.</p>${rows || '<p class="ev">It has not asked for anything yet.</p>'}<details><summary>Its charter</summary><pre class="charter">${esc(charter)}</pre></details>`;
  } catch {
    /* server restarting */
  }
}

const soundBtn = $<HTMLButtonElement>('sound');
function syncSoundButton() {
  soundBtn.textContent = audioReady() ? 'Sound: on' : 'Sound: off (click to hear its music)';
}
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
  $('beliefs').innerHTML = beliefs.length ? `<ul>${beliefs.map((b: string) => `<li>${esc(b)}</li>`).join('')}</ul>` : '<p class="ev">It has not reflected yet.</p>';
}

let activeTab = 'feed';
document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    activeTab = b.dataset.tab!;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === activeTab));
    if (activeTab === 'journal') void loadJournal();
    if (activeTab === 'beliefs') void loadBeliefs();
    if (activeTab === 'studio') void loadStudio();
    if (activeTab === 'abilities') void loadAbilities();
  }),
);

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
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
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
      world?.setDecor(m.structures, m.plants);
      world?.setPlaceNames(m.locations);
      for (const l of m.locations) snapshotLocations.set(l.id, l);
      for (const o of ($('offer-where') as HTMLSelectElement).options) o.textContent = snapshotLocations.get(o.value)?.name ?? o.textContent;
    }
    else if (m.type === 'event') {
      if (m.event.id === -1) toast(m.event.text);
      else addEvent(m.event);
    }
  };
  ws.onclose = () => setTimeout(connect, 2000);
}

function onSnapshot(s: WorldSnapshot) {
  if (!world) {
    world = buildWorld(s.locations);
    for (const l of s.locations) snapshotLocations.set(l.id, l);
    const where = $('offer-where') as HTMLSelectElement;
    where.innerHTML = s.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
  }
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

// double-click anywhere to resume following the creature
renderer.domElement.addEventListener('dblclick', () => (follow = true));

connect();
void loadWallet();
setInterval(loadWallet, 15_000);

// ---------- frame loop ----------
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
    creature.group.position.set(shownPos.x, creature.rideHeight * (asleep && agent.identity.form.locomotion !== 'fly' ? 0.6 : asleep ? 0.25 : 1), shownPos.z);
    creature.group.rotation.y = shownHeading;
    creature.update(asleep ? t * 0.3 : t, !!agent.travel);
    world.update(dayPhase, t);
    if (follow) {
      const desired = shownPos.clone().setY(creature.group.position.y);
      const delta = desired.clone().sub(controls.target).multiplyScalar(1 - Math.exp(-dt * 2));
      controls.target.add(delta);
      camera.position.add(delta);
    }
  }
  controls.update();
  renderer.render(world?.scene ?? new THREE.Scene(), camera);
  if (world) labels.render(world.scene, camera);
});
