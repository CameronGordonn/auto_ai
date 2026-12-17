// The page for a browser that can't draw the 3D island (#237). No three.js is loaded here: the visitor gets a short
// note, Murmel's panel (its thoughts as they happen, journal, beliefs, studio, posts), the shop and the chat. The
// live connection opens as on the island, so the visit is counted like any other.
import { retryDelay, waitingNote } from './ui/retry';
import type { AgentState, ClientMessage, ServerMessage, WorldEvent } from '../../shared/types';
import { castOf } from './beings';
import { host } from './panel/host';
import { loadWallet } from './panel/pages';
import { loadListings, loadStudio } from './panel/studio';
import { activeTab, wireTabs } from './panel/tabs';
import { KEEPER_DEVICE, report } from './ui/clicks';
import { $, esc, fmtTime, toast, unhide } from './ui/dom';

let agent: AgentState | null = null;
let ws: WebSocket | null = null;
const send = (m: ClientMessage) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

function setName(a: AgentState) {
  agent = a;
  const name = a.identity.name || 'it';
  document.querySelectorAll('.being-name').forEach((el) => (el.textContent = name));
  $('name').textContent = a.identity.name || '…';
  $('self').textContent = a.identity.selfDescription ?? '';
  ($('chat-text') as HTMLInputElement).placeholder = `Say something to ${name}…`;
}

const BETWEEN_BEINGS = new Set<string>(['heard', 'received']);

function addEvent(e: WorldEvent) {
  // Another being's life is shown on the island only; what one being heard or was handed by another (#188, #235)
  // already shows as the other's own words or action, as in the island's feed.
  if (e.being || BETWEEN_BEINGS.has(e.type)) return;
  const feed = $('feed');
  feed.insertAdjacentHTML(
    'beforeend',
    `<div class="ev ${esc(e.type)}" data-ev="${e.id}"><span class="t">${fmtTime(e.at)}</span> ${esc(e.text)}</div>`,
  );
  while (feed.children.length > 80) feed.firstElementChild?.remove();
  feed.scrollTop = feed.scrollHeight;
}

/** Tries since the island last let this page in (ui/retry.ts). */
let attempts = 0;

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${KEEPER_DEVICE ? '?keeper=1' : ''}`);
  ws.onopen = () => {
    $('reconnect').hidden = true;
    const n = (document.getElementById('visitor-name') as HTMLInputElement | null)?.value.trim();
    if (n) send({ type: 'hello', visitorName: n });
  };
  ws.onmessage = (ev) => {
    let m: ServerMessage;
    try {
      m = JSON.parse(String(ev.data)) as ServerMessage;
    } catch {
      return;
    }
    if (m.type === 'snapshot') {
      attempts = 0;
      setName(castOf(m.snapshot).main);
      $('feed').innerHTML = '';
      m.snapshot.recentEvents.forEach(addEvent);
    } else if (m.type === 'agent') setName(castOf(m).main);
    else if (m.type === 'event') {
      if (m.event.id === -1) toast(m.event.text);
      else addEvent(m.event);
    } else if (m.type === 'hidden') unhide($('feed'), m.id);
  };
  ws.onclose = (e) => {
    // Turned away (the island is full, say): say why, and wait longer each time.
    $('reconnect').textContent = waitingNote(e.code) ?? 'Lost the connection. Reconnecting…';
    $('reconnect').hidden = false;
    setTimeout(connect, retryDelay(attempts++));
  };
}

/** Open the plain page. `why` is counted once a day as `no_3d` (never who), so the weekly review shows how often. */
export function startPlain(why: 'no_webgl' | 'island_failed') {
  document.body.classList.add('plain');
  document.documentElement.classList.remove('no-transition'); // no sky to wait for
  const loading = $('loading');
  loading.innerHTML =
    `<p>Your browser can't show the 3D island${why === 'no_webgl' ? ' (WebGL is off or not supported here)' : ''}.</p>` +
    `<p>You can still follow <span class="being-name">it</span> here: its thoughts, journal and studio, and its shop.</p>`;
  report('no_3d');

  // Nothing here needs the 3D island's controls.
  for (const id of ['nav', 'panel-open', 'panel-close']) $(id).hidden = true;
  document.body.classList.remove('panel-closed');

  Object.assign(host, { beingName: () => agent?.identity.name || 'it', activeTab });
  wireTabs();

  const support = $('support');
  support.addEventListener('click', () => {
    const pop = $('support-pop');
    pop.hidden = !pop.hidden;
    support.setAttribute('aria-expanded', String(!pop.hidden));
  });

  const follow = $('follow');
  follow.addEventListener('click', () => {
    const pop = $('follow-pop');
    pop.hidden = !pop.hidden;
    follow.setAttribute('aria-expanded', String(!pop.hidden));
  });

  $('chat').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chat-text') as HTMLInputElement;
    const text = input.value.trim();
    if (!text) return;
    send({ type: 'chat', text });
    input.value = '';
    toast(`${agent?.identity.name || 'It'} will hear you when it next thinks.`);
  });

  const nameInput = $('visitor-name') as HTMLInputElement;
  try {
    nameInput.value = localStorage.getItem('visitorName') ?? '';
  } catch {
    /* storage blocked */
  }
  nameInput.addEventListener('change', () => {
    try {
      localStorage.setItem('visitorName', nameInput.value.trim());
    } catch {
      /* storage blocked */
    }
    send({ type: 'hello', visitorName: nameInput.value.trim() });
  });

  connect();
  void loadWallet();
  void loadListings();
  void loadStudio();
  setInterval(loadWallet, 15_000);
}
