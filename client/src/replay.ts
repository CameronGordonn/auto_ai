// "While you were away": a fast replay of the being's last 24 hours, then back to the live island (#189).
// The timeline comes from /api/replay, which holds only public facts: places, works, things built, sleep. No speech.
// main.ts gives it the live being and the clock each frame while it plays, and takes back the ones to show.
// It is the day of the being whose page is open (#266): Murmel's, or another's from /api/replay?being=<id>.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { MURMEL, type BeingId } from '../../shared/beings';
import type { AgentState, Weather } from '../../shared/types';
import type { Replay, ReplayEvent } from '../../shared/replay';
import { planReplay, replayStateAt, replayWeather, type Cue, type ReplayPlan } from './replay-plan';
import type { WorldView } from './scene';
import { esc, toast } from './ui/dom';

export interface ReplayHost {
  world(): WorldView | null;
  /** Follow the being with the camera, close for the replay or at the usual distance after it. */
  follow(replaying: boolean): void;
  /** Show this weather, or the live weather again for null. */
  weather(w: Weather | null, fast: boolean): void;
}

const SEEN_KEY = 'replaySeen';
const POP_SECONDS = 5;
const WORK_WORD: Record<string, string> = {
  art: 'an artwork',
  writing: 'a piece of writing',
  music: 'a piece of music',
  code: 'a code project',
};
/** Dev builds only: ?replayAt=0.4 holds the replay at that share of the way through, for screenshots. */
const HOLD_AT = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('replayAt') ?? NaN) : NaN;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const today = () => new Date().toDateString();
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage blocked */
    }
  },
};
/** The island's time of day as a clock: 0.5 → 12:00. */
export const clockOf = (phase: number) => {
  const m = Math.floor((((phase % 1) + 1) % 1) * 1440);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export class ReplayPlayer {
  playing = false;
  /** Whose day it is: the being whose page was open when it loaded. */
  being: BeingId = MURMEL;
  private data: Replay | null = null;
  private plan: ReplayPlan | null = null;
  private t = 0;
  private skipping = false;
  private last = 0;
  private next = 0;
  private pops: Array<{ obj: CSS2DObject; until: number }> = [];
  private readonly offer = document.createElement('div');
  private readonly bar = document.createElement('div');

  constructor(private host: ReplayHost) {
    this.offer.id = 'replay-offer';
    this.offer.hidden = true;
    this.offer.innerHTML = '<button type="button" class="go"></button><button type="button" class="close" aria-label="Not now">×</button>';
    this.offer.querySelector('.go')!.addEventListener('click', () => this.start());
    this.offer.querySelector('.close')!.addEventListener('click', () => this.dismiss());
    this.bar.id = 'replay';
    this.bar.hidden = true;
    this.bar.innerHTML =
      '<div class="replay-top"><b>While you were away</b><span class="clock"></span><button type="button" class="skip">Skip</button></div>' +
      '<div class="replay-track"><span></span></div><p class="caption" aria-live="polite"></p>';
    this.bar.querySelector('.skip')!.addEventListener('click', () => this.skip());
    addEventListener('keydown', (e) => e.key === 'Escape' && this.skip());
    document.body.append(this.offer, this.bar);
  }

  /** Seen today, for each being's day on its own: Murmel's under the old key. */
  private get seenKey() {
    return this.being === MURMEL ? SEEN_KEY : `${SEEN_KEY}:${this.being}`;
  }

  /**
   * Fetch a being's last day, then offer it (or play it at once with ?replay=1). Call once the island is built, and
   * again when the page switches to another being (#266): a replay already playing ends, and its offer goes.
   */
  async load(being: BeingId = MURMEL): Promise<void> {
    if (this.playing) this.finish(false);
    this.being = being;
    this.data = null;
    this.offer.hidden = true;
    let data: Replay;
    try {
      const res = await fetch(being === MURMEL ? '/api/replay?hours=24' : `/api/replay?hours=24&being=${encodeURIComponent(being)}`);
      if (!res.ok) return;
      data = (await res.json()) as Replay;
    } catch {
      return;
    }
    // The page moved on to another being while this one's day was on its way.
    if (this.being !== being) return;
    this.data = data;
    if (!this.data.events.length) return;
    const name = this.data.name || 'it';
    this.offer.querySelector('.go')!.textContent = `▶ See what ${name} did today`;
    if (new URLSearchParams(location.search).get('replay') === '1') this.start();
    else this.offer.hidden = store.get(this.seenKey) === today();
  }

  private dismiss() {
    this.offer.hidden = true;
    store.set(this.seenKey, today());
  }

  start() {
    const r = this.data;
    if (!r || this.playing) return;
    this.dismiss();
    if (reducedMotion()) return this.still(r);
    this.plan = planReplay(r);
    this.t = 0;
    this.last = performance.now();
    this.next = 0;
    this.skipping = false;
    this.playing = true;
    this.bar.hidden = false;
    document.body.classList.add('replaying');
    this.host.follow(true);
  }

  /** Called each frame while playing: takes the live being and clock, returns the ones to show this frame. The live
   * ones are left as they are, so the rest of the page (the chat, for one) still knows how it really is. */
  frame(agent: AgentState, phase: number): [AgentState, number] {
    const r = this.data!;
    const plan = this.plan!;
    // By the wall clock, so it lasts as long on a slow machine as on a fast one.
    const now = performance.now();
    this.t = Number.isFinite(HOLD_AT) ? HOLD_AT * plan.duration : this.t + Math.min(1, (now - this.last) / 1000);
    this.last = now;
    if (this.skipping || this.t >= plan.duration) {
      this.finish();
      return [agent, phase];
    }
    while (this.next < plan.cues.length && plan.cues[this.next].start <= this.t) this.cue(plan.cues[this.next++]);
    for (const p of this.pops) p.obj.element.classList.toggle('gone', this.t > p.until);
    const s = replayStateAt(r, plan, this.t);
    this.host.weather(replayWeather(r, s.at), true);
    this.bar.querySelector('.clock')!.textContent = clockOf(s.phase);
    (this.bar.querySelector('.replay-track span') as HTMLElement).style.width = `${(this.t / plan.duration) * 100}%`;
    const shown: AgentState = {
      ...agent,
      mode: s.asleep ? 'sleeping' : 'awake',
      locationId: s.place,
      position: [s.x, 0, s.z],
      heading: s.heading,
      travel: s.moving ? { path: [s.place], leg: 0, legProgress: 0 } : null,
      lastSaid: null,
    };
    return [shown, s.phase];
  }

  /** Skip to the end: the next frame goes back to the live island. */
  skip() {
    if (this.playing) this.skipping = true;
  }

  /** The end: straight back to the live island (with a word, unless the page left this being's day). */
  private finish(say = true) {
    if (!this.playing) return;
    this.playing = false;
    this.bar.hidden = true;
    document.body.classList.remove('replaying');
    for (const p of this.pops) p.obj.removeFromParent();
    this.pops = [];
    this.host.weather(null, false);
    if (!say) return;
    this.host.follow(false);
    toast(`That was ${this.data?.name || 'its'} day. This is the island now.`);
  }

  private placeName(id: string) {
    return this.data?.places.find((p) => p.id === id)?.name ?? 'somewhere';
  }

  /** A moment as words, built here from the timeline's facts: what it did, without saying who. */
  doing(e: ReplayEvent): string {
    const at = (id: string) => this.placeName(id);
    switch (e.type) {
      case 'travel':
        return `sets off for ${at(e.path.at(-1)!)}.`;
      case 'arrived':
        return `arrives at ${at(e.place)}.`;
      case 'work':
        return `made ${WORK_WORD[e.kind] ?? 'something'}: “${e.title}”.`;
      case 'built':
        return `built ${e.what === 'custom' ? 'something of its own design' : `a ${e.what.replaceAll('_', ' ')}`} at ${at(e.place)}.`;
      case 'founded':
        return `founded a new place: ${at(e.place)}.`;
      case 'centerpiece':
        return `rebuilt the centerpiece of ${at(e.place)}.`;
      case 'path':
        return `laid a path from ${at(e.place)} to ${at(e.to)}.`;
      case 'planted':
        return `planted a ${e.plant.replaceAll('_', ' ')} at ${at(e.place)}.`;
      case 'named':
        return `named a place ${at(e.place)}.`;
      case 'slept':
        return 'goes to sleep.';
      case 'woke':
        return 'wakes up.';
    }
  }

  private describe(e: ReplayEvent): string {
    return `${this.data?.name || 'It'} ${this.doing(e)}`;
  }

  private cue({ event: e, start }: Cue) {
    this.bar.querySelector('.caption')!.textContent = this.describe(e);
    if (e.type === 'arrived' || e.type === 'travel' || e.type === 'slept' || e.type === 'woke') return;
    // Something made or changed: a card where it happened, for a few seconds.
    const world = this.host.world();
    const anchor = world?.locationAnchors.get(e.place);
    if (!world || !anchor) return;
    const el = document.createElement('div');
    el.className = 'replay-pop';
    el.innerHTML =
      e.type === 'work'
        ? `<span>${esc(WORK_WORD[e.kind] ?? 'a work')}</span><a href="/work/${Number(e.id)}">${esc(e.title)}</a>`
        : `<span>${esc(this.doing(e).replace(/\.$/, ''))}</span>`;
    const obj = new CSS2DObject(el);
    obj.center.set(0.5, 1);
    obj.position.copy(anchor).add(new THREE.Vector3(0, 3.4 + (this.pops.length % 2) * 1.4, 0));
    world.scene.add(obj);
    this.pops.push({ obj, until: start + POP_SECONDS });
  }

  /** For reduced motion: the day as a still list, with links to its works. */
  private still(r: Replay) {
    const card = document.createElement('div');
    card.id = 'replay-still';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'While you were away');
    const at = (ms: number) => clockOf(r.phase + (ms - r.from) / 86_400_000);
    const lines = r.events
      .filter((e) => e.type !== 'arrived')
      .slice(-40)
      .map(
        (e) =>
          `<li><time>${at(e.at)}</time> ${
            e.type === 'work'
              ? `${esc(this.data?.name || 'It')} made ${esc(WORK_WORD[e.kind] ?? 'something')}: <a href="/work/${Number(e.id)}">${esc(e.title)}</a>.`
              : esc(this.describe(e))
          }</li>`,
      )
      .join('');
    card.innerHTML = `<h2>While you were away</h2><ul>${lines}</ul><button type="button">Back to the island</button>`;
    card.querySelector('button')!.addEventListener('click', () => card.remove());
    card.addEventListener('keydown', (e) => e.key === 'Escape' && card.remove());
    document.body.append(card);
    card.querySelector('button')!.focus();
  }
}
