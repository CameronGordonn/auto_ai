// The keeper's desk: login, fetching and wiring events. The HTML itself is built by the pure modules in desk/.
import { count, doneLine, momentsLine } from './desk-words';
import { esc, status } from './desk/format';
import { $, api, hasToken, markKeeperDevice, setToken } from './desk/api';
import { abilitiesList, descriptionsList, historyList, listingList, reviewList, shopList } from './desk/cards';
import { loadTab, partErrorHtml, TAB_ROUTES, type Result } from './desk/load';
import { loadNeedsCount, needsFromAnswers } from './desk/count';
import { focusAfter, focusLost } from './desk/focus';
import { REDUCED_MOTION, scrollBehavior } from './desk/motion';
import { hashFor, jumpPlan, nextTab, tabFromHash, tabLabel, TABS, type TabId } from './desk/tabs';
import { momentsList } from './desk/moments';
import {
  changedKeys,
  needsHeadline,
  needsHtml,
  needsTitle,
  pauseReason,
  REFRESH_MS,
  staleOnReturn,
  totalNeeds,
  updatedText,
} from './desk/needs';
import { neighbourJournal, neighbourLine } from './desk/neighbour';
import { preview } from './desk/previews';
import { accountsLine, chatsList, mentionsList, mutedLine, pauseButton, postsList } from './desk/social';
import type { Ability, Chat, DescriptionChange, MentionRow, Moment, NeighbourInfo, Proposal, SocialInfo, WalletInfo } from './desk/types';
import { NEED_AMOUNT, validAmount } from './desk/amount';
import { deletePostHtml, questions } from './desk/confirm';
import { askInPlace, askWithForm, openSetup, say, sayError } from './desk/ui';
import { alertsLine, openTipJar, tipJarLine, walletLine } from './desk/wallet';

/** The lists whose cards the keeper acts on, and the cards in them. Focus is kept in these across a redraw. */
const LISTS = '#pending, #listing, #descriptions, #abilities, #social-posts, #social-mentions, #chats';
const ITEMS = '[data-id], [data-ability-id], [data-description-id], [data-post], .post';
const itemsOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(ITEMS)];
const keysOf = (items: HTMLElement[]) =>
  items.map((el, i) => el.dataset.id ?? el.dataset.abilityId ?? el.dataset.descriptionId ?? el.dataset.post ?? `n${i}`);

/** Where `trigger` sits: its list, the cards in it and which one it belongs to. Null for a button outside such a list. */
function whereIs(trigger: HTMLElement) {
  const list = trigger.closest<HTMLElement>(LISTS);
  const item = trigger.closest<HTMLElement>(ITEMS);
  if (!list || !item) return null;
  const items = itemsOf(list);
  const before = keysOf(items);
  return { listId: list.id, before, acted: before[items.indexOf(item)] };
}

/** After a redraw: if the keyboard focus fell to the page, put it on the next card, or the section heading if the list is empty. */
function restoreFocus(spot: NonNullable<ReturnType<typeof whereIs>>) {
  if (!focusLost(document.activeElement)) return;
  const list = $(spot.listId);
  const items = itemsOf(list);
  const keys = keysOf(items);
  const target = focusAfter(spot.before, keys, spot.acted);
  if (target.kind === 'card') {
    const card = items[keys.indexOf(target.key)];
    const inner = card.querySelector<HTMLElement>('button:not(:disabled), a[href], input, summary');
    if (inner) inner.focus();
    else {
      card.tabIndex = -1;
      card.focus();
    }
    return;
  }
  const section = list.closest<HTMLElement>('section');
  const heading = (section && !section.hidden ? section.querySelector<HTMLElement>('h2') : null) ?? $('waiting');
  heading.tabIndex = -1;
  heading.focus();
}

/**
 * Run an action; say what it did (or what went wrong). A button that started it is free again, and has the focus
 * back, if it failed; if it worked, the focus goes to the next card instead of the page. True when it worked.
 */
async function attempt(run: () => Promise<string | void>, btn?: HTMLElement): Promise<boolean> {
  const spot = btn ? whereIs(btn) : null;
  const section = btn?.closest<HTMLElement>('section') ?? null;
  try {
    const done = await run();
    if (done) say(done);
    if (spot) restoreFocus(spot);
    else if (section && focusLost(document.activeElement)) {
      // A button outside the card lists (Unmute, say) went with the redraw: land on its section's heading.
      const heading = section.querySelector<HTMLElement>('h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
    return true;
  } catch (err) {
    sayError(err);
    if (btn) {
      if (btn instanceof HTMLButtonElement) btn.disabled = false;
      if (btn.isConnected && !btn.hidden) btn.focus();
    }
    return false;
  }
}

/** What each list on the page shows right now, by its element id. A list is redrawn only when its HTML changed. */
const drawn: Record<string, string> = {};

const CARDS = '[data-id], [data-ability-id], [data-description-id]';
const cardKey = (c: HTMLElement) => c.dataset.id ?? c.dataset.abilityId ?? c.dataset.descriptionId;

/** Words typed into the cards' boxes, by card and box, so a redraw can give them back to the cards that stay. */
function typedIn(el: HTMLElement): Map<string, string> {
  const typed = new Map<string, string>();
  el.querySelectorAll<HTMLElement>(CARDS).forEach((card) =>
    card.querySelectorAll('input').forEach((input) => {
      if (input.value) typed.set(`${cardKey(card)}|${input.className}`, input.value);
    }),
  );
  return typed;
}

/** Redraw the lists whose HTML changed; notes typed in cards that are still there are put back. */
function paintAll(next: Record<string, string>) {
  for (const id of changedKeys(drawn, next)) {
    const el = $(id);
    const typed = typedIn(el);
    el.innerHTML = next[id];
    el.querySelectorAll<HTMLElement>(CARDS).forEach((card) =>
      card.querySelectorAll('input').forEach((input) => {
        const value = typed.get(`${cardKey(card)}|${input.className}`);
        if (value) input.value = value;
      }),
    );
    drawn[id] = next[id];
  }
}
const paint = (id: string, html: string) => paintAll({ [id]: html });

/** The tab that is open, when each tab was last loaded, and which are loading right now. */
let current: TabId = tabFromHash(location.hash);
const updatedAt: Partial<Record<TabId, number>> = {};
const loading = new Set<TabId>();
let needsCount = 0;
/** True once a first load has worked: before that, the desk is still locked and the hash changes nothing. */
let unlocked = false;

type MomentsSummary = Parameters<typeof momentsLine>[0];
type Answers = Record<string, Result<unknown>>;
const answer = <T>(a: Answers, name: string) => a[name] as Result<T>;
const panel = (tab: TabId) => $(`tab-${tab}`);

/** Draw one answer into its place, or say in that place why it could not be drawn, with a Retry button. */
function show<T>(r: Result<T>, id: string, what: string, build: (v: T) => string) {
  paint(id, r.ok ? build(r.value) : partErrorHtml(what, r.error));
}

async function paintNeeds(a: Answers) {
  const proposals = answer<Proposal[]>(a, 'proposals');
  const descriptions = answer<DescriptionChange[]>(a, 'descriptions');
  const abilities = answer<Ability[]>(a, 'abilities');
  const all = proposals.ok ? proposals.value : [];
  const pending = all.filter((p) => p.status === 'pending');
  const listing = all.filter((p) => p.status === 'awaiting_listing');
  const now = Date.now();
  $('descriptions-section').hidden = descriptions.ok && !descriptions.value.length;
  show(descriptions, 'descriptions', 'the new descriptions', descriptionsList);
  if (proposals.ok) {
    try {
      const [p, l] = await Promise.all([Promise.all(pending.map(preview)), Promise.all(listing.map(preview))]);
      paintAll({ pending: reviewList(pending, p), listing: listingList(listing, l) });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      paintAll({ pending: partErrorHtml('the releases', why), listing: partErrorHtml('the listings', why) });
    }
  } else paintAll({ pending: partErrorHtml('the releases', proposals.error), listing: partErrorHtml('the listings', proposals.error) });
  show(abilities, 'abilities', 'the requests', abilitiesList);
  const { needs, errors } = needsFromAnswers(a, now);
  $('waiting').textContent = errors.length && !needs.length ? "Couldn't check everything" : needsHeadline(needs);
  paint(
    'desk-needs',
    (needs.length || !errors.length ? needsHtml(needs, now) : '') +
      (errors.length ? partErrorHtml('everything that needs you', errors[0]) : ''),
  );
  setCount(needs);
}

/** Show how many things need the keeper: in the tab bar and in the page title. */
function setCount(needs: Parameters<typeof totalNeeds>[0]) {
  needsCount = totalNeeds(needs);
  document.title = needsTitle(needs);
  paintBar();
}

/** On any other tab: fetch just what the count needs, so the badge and title are right whichever tab is open. */
async function refreshCount() {
  const { needs, errors } = await loadNeedsCount(api, Date.now());
  // Every route failing says nothing about the count: keep the last one and offer a Retry.
  if (errors.length < Object.keys(TAB_ROUTES.needs).length) setCount(needs);
  $('count-error').hidden = !errors.length;
  paint('count-error', errors.length ? partErrorHtml('how many things need you', errors[0]) : '');
}

function paintIsland(a: Answers) {
  const n = answer<NeighbourInfo>(a, 'neighbour');
  $('neighbour-section').hidden = n.ok && !n.value.enabled && !n.value.born;
  show(n, 'neighbour-line', 'the neighbour', neighbourLine);
  paint('neighbour-journal', n.ok ? neighbourJournal(n.value) : '');
  $('neighbour-credit').hidden = !n.ok || !n.value.enabled;
  show(answer<{ summary: MomentsSummary }>(a, 'moments'), 'island-line', 'how it has been', (r) => esc(momentsLine(r.summary)));
}

function paintMoney(a: Answers) {
  const wallet = answer<WalletInfo>(a, 'wallet');
  const alerts = answer<{ enabled: boolean }>(a, 'alerts');
  const proposals = answer<Proposal[]>(a, 'proposals');
  show(wallet, 'wallet-line', 'the wallet', (w) => walletLine(w, Date.now()));
  show(alerts, 'alerts-state', 'the alert setting', (r) => alertsLine(r.enabled));
  $('alerts-test').hidden = !alerts.ok || !alerts.value.enabled;
  show(proposals, 'tipjar-state', 'the tip jar', (all) => tipJarLine(openTipJar(all)));
  $('tipjar').hidden = !proposals.ok || !!openTipJar(proposals.value);
}

let socialPaused = false;
function paintShop(a: Answers) {
  const social = answer<SocialInfo>(a, 'social');
  const mentions = answer<{ muted: string[]; mentions: MentionRow[] }>(a, 'mentions');
  show(answer<Proposal[]>(a, 'proposals'), 'in-the-shop', 'what is in the shop', shopList);
  if (social.ok) socialPaused = social.value.paused;
  show(social, 'social-accounts', 'the accounts', accountsLine);
  const pause = $<HTMLButtonElement>('social-pause');
  const b = social.ok ? pauseButton(social.value) : { text: '', className: '', hidden: true };
  pause.textContent = b.text;
  pause.className = b.className;
  pause.hidden = b.hidden;
  show(social, 'social-posts', 'the posts', (s) => postsList(s.posts));
  paint('social-muted', mentions.ok ? mutedLine(mentions.value.muted) : '');
  show(mentions, 'social-mentions', 'the mentions', (r) => mentionsList(r.mentions, r.muted));
}

function paintCloser(a: Answers) {
  const moments = answer<{ summary: MomentsSummary; moments: Moment[] }>(a, 'moments');
  const failedOnly = $<HTMLInputElement>('moments-failed').checked;
  show(answer<{ chats: Chat[] }>(a, 'chats'), 'chats', 'the chat', (r) => chatsList(r.chats));
  $('moments-summary').textContent = moments.ok ? momentsLine(moments.value.summary) : '';
  show(moments, 'moments', 'what it has been doing', (r) => momentsList(r.moments, failedOnly));
  show(answer<Proposal[]>(a, 'proposals'), 'history', 'the history', historyList);
}

const PAINT: Record<TabId, (a: Answers) => void | Promise<void>> = {
  needs: paintNeeds,
  island: paintIsland,
  money: paintMoney,
  shop: paintShop,
  closer: paintCloser,
};

/** Mark the open tab in the bar, with the count where there is one. */
function paintBar() {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-tab-link]')) {
    const tab = link.dataset.tabLink as TabId;
    const n = tab === 'needs' ? needsCount : 0;
    if (tab === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    (link.querySelector('.tab-count') as HTMLElement).textContent = n > 0 ? String(n) : '';
    link.setAttribute('aria-label', tabLabel(tab, n));
  }
  for (const t of TABS) panel(t.id).hidden = t.id !== current;
  if (current === 'needs') $('count-error').hidden = true;
}

function paintStatus(tab: TabId, text: string) {
  panel(tab)
    .querySelectorAll('.updated')
    .forEach((el) => (el.textContent = text));
  panel(tab)
    .querySelectorAll<HTMLButtonElement>('[data-refresh]')
    .forEach((b) => (b.disabled = loading.has(tab)));
}

/** Fetch one tab's own routes and draw them. Says how many of those routes failed, and how many there were. */
async function load(tab: TabId): Promise<{ failed: number; total: number; firstError: string }> {
  loading.add(tab);
  panel(tab).setAttribute('aria-busy', 'true');
  paintStatus(tab, updatedAt[tab] ? updatedText(updatedAt[tab]!) : 'Loading…');
  try {
    // Every other tab also asks for the count, so the badge and the title are right whichever tab opens first.
    const counting = tab === 'needs' ? Promise.resolve() : refreshCount();
    const answers = await loadTab(tab, api, { failedOnly: tab === 'closer' && $<HTMLInputElement>('moments-failed').checked });
    await PAINT[tab](answers);
    await counting;
    const bad = Object.values(answers).filter((r): r is { ok: false; error: string } => !r.ok);
    const total = Object.keys(answers).length;
    if (bad.length < total) updatedAt[tab] = Date.now();
    return { failed: bad.length, total, firstError: bad[0]?.error ?? '' };
  } finally {
    loading.delete(tab);
    panel(tab).removeAttribute('aria-busy');
    const at = updatedAt[tab];
    paintStatus(tab, at ? updatedText(at) : 'Not loaded');
    paintBar();
  }
}

/** Draw the open tab again, as after an action on it. A failure shows in its own place, so nothing more is said here. */
const render = () => load(current);

/** Open a tab: show it now, then fetch what it needs. `how` is 'open' for a new page (starts at the top) or 'jump' to a card. */
async function showTab(tab: TabId, how: 'open' | 'jump' = 'open') {
  current = tab;
  paintBar();
  if (how === 'open') window.scrollTo(0, 0);
  await load(tab);
}

/** Go to a tab as if the keeper had pressed its button: the address changes too, so back and forward work. */
async function goTab(tab: TabId) {
  const shown = showTab(tab, 'jump');
  if (location.hash !== hashFor(tab)) location.hash = hashFor(tab);
  await shown;
}

window.addEventListener('hashchange', () => {
  const tab = nextTab(location.hash, current);
  if (unlocked && tab) showTab(tab).catch(sayError);
});

/** Look at the desk now: is a box in use, is a question open? Then a refresh by itself would get in the way. */
function deskState() {
  const active = document.activeElement as HTMLElement | null;
  const typing = active !== null && !!active.closest('#desk') && active.matches('input:not([type=checkbox]), textarea, select');
  const unsent = [...document.querySelectorAll<HTMLInputElement>('#desk input:not([type=checkbox]), #desk textarea')].some(
    (i) => i.value !== i.defaultValue,
  );
  return { hidden: document.hidden, typing, unsent, busy: loading.has(current) || document.querySelector('#desk .sure') !== null };
}

/** The keeper's own Refresh and the timer's are the same load; the timer's waits its turn. */
async function refresh(by: 'keeper' | 'timer') {
  if (!unlocked || loading.has(current) || (by === 'timer' && pauseReason(deskState()))) return;
  try {
    await load(current);
  } catch (err) {
    sayError(err);
  }
}

setInterval(() => void refresh('timer'), REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  const at = updatedAt[current];
  if (!document.hidden && at && staleOnReturn(Date.now(), at)) void refresh('timer');
});

/** Bring a card (or, failing that, its list) into view and light it up for a moment. */
function showCard(selector: string, fallbackId: string) {
  const el = (selector ? document.querySelector<HTMLElement>(selector) : null) ?? $(fallbackId);
  el.scrollIntoView({ block: 'start', behavior: scrollBehavior(window.matchMedia(REDUCED_MOTION).matches) });
  // The keyboard goes with the keeper to the card, so the next Tab is the card's own button.
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 2000);
}

document.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-refresh]')) void refresh('keeper');
  if (t.closest('[data-retry]'))
    void refresh('keeper').then(() => {
      // The Retry button is redrawn with its section; keep the keyboard where it was, or on the tab's heading.
      if (!focusLost(document.activeElement)) return;
      const next = document.querySelector<HTMLElement>('#count-error:not([hidden]) [data-retry], .tab-panel:not([hidden]) [data-retry]');
      const heading = panel(current).querySelector<HTMLElement>('h2');
      const to = next ?? heading;
      if (to) {
        if (!next) to.tabIndex = -1;
        to.focus();
      }
    });
  if (t.closest('a[data-skip]')) {
    // Not a plain #link: that would change the address and with it the tab.
    e.preventDefault();
    const content = panel(current);
    content.tabIndex = -1;
    content.focus();
  }
  const go = t.closest('a[data-needs-go]') as HTMLAnchorElement | null;
  if (go) {
    e.preventDefault();
    const target = go.getAttribute('href')!.slice(1);
    const plan = jumpPlan(target, current);
    if (plan.switchTab) await goTab(plan.tab);
    showCard(go.dataset.needsGo ?? '', target);
  }
  if (t.closest('button[data-needs-topup]')) {
    const plan = jumpPlan('credit', current);
    if (plan.switchTab) await goTab(plan.tab);
    const amount = $<HTMLInputElement>('amount');
    showCard('', 'credit');
    // With an amount typed this opens the same "Are you sure?" the form's own button opens; without one it asks for it.
    if (amount.value) $<HTMLFormElement>('credit').requestSubmit();
    else {
      amount.focus({ preventScroll: true });
      say('Type how much to add, then press Add to wallet.');
    }
  }
});

document.addEventListener('click', async (e) => {
  const describeBtn = (e.target as HTMLElement).closest('button[data-describe]') as HTMLButtonElement | null;
  if (describeBtn) {
    const el = describeBtn.closest('[data-description-id]') as HTMLElement;
    describeBtn.disabled = true;
    await attempt(async () => {
      await api(`/api/admin/descriptions/${el.dataset.descriptionId}/${describeBtn.dataset.describe}`, {
        note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '',
      });
      say(doneLine('description', describeBtn.dataset.describe!));
      await render();
    }, describeBtn);
    return;
  }
  const abilityBtn = (e.target as HTMLElement).closest('button[data-ability]') as HTMLButtonElement | null;
  if (abilityBtn) {
    const el = abilityBtn.closest('[data-ability-id]') as HTMLElement;
    abilityBtn.disabled = true;
    await attempt(async () => {
      await api(`/api/admin/abilities/${el.dataset.abilityId}/${abilityBtn.dataset.ability}`, {
        note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '',
      });
      say(doneLine('ability', abilityBtn.dataset.ability!));
      await render();
    }, abilityBtn);
    return;
  }
  const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
  if (!btn) return;
  const cardEl = btn.closest('.card') as HTMLElement;
  const id = cardEl.dataset.id;
  const act = btn.dataset.act!;
  btn.disabled = true;
  await attempt(async () => {
    if (act === 'listed')
      await api(`/api/admin/proposals/${id}/listed`, {
        url: (cardEl.querySelector('.url') as HTMLInputElement).value,
        product_id: (cardEl.querySelector('.product') as HTMLInputElement).value,
      });
    else await api(`/api/admin/proposals/${id}/${act}`, { note: (cardEl.querySelector('.note') as HTMLInputElement)?.value ?? '' });
    say(doneLine('release', act));
    await render();
  }, btn);
});

/** The first load: open the tab the address names. If nothing at all came back (a wrong token, say), the desk stays locked. */
async function unlock() {
  current = tabFromHash(location.hash);
  const r = await load(current);
  if (r.failed === r.total) throw new Error(r.firstError);
  unlocked = true;
  $('login').hidden = true;
  $('locked').hidden = true;
  $('desk').hidden = false;
}

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  setToken(($('token') as HTMLInputElement).value);
  try {
    await unlock();
    markKeeperDevice();
  } catch (err) {
    sayError(err);
  }
});

/** Ask for an amount before any "Are you sure?" about money: say so in the bar and put the cursor in the box. */
function needAmount(id: string) {
  say(NEED_AMOUNT, 'error');
  $<HTMLInputElement>(id).focus({ preventScroll: true });
}

$('credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = validAmount(($('amount') as HTMLInputElement).value);
  if (amount === null) return needAmount('amount');
  const kind = ($('credit-kind') as HTMLSelectElement).value;
  const submit = (e.target as HTMLFormElement).querySelector('button.go') as HTMLButtonElement;
  askInPlace(submit, questions.topUp(amount, kind), () =>
    attempt(async () => {
      const r = await api<{ balance: number }>('/api/admin/credit', { amount, kind, note: ($('note') as HTMLInputElement).value });
      say(`Wallet balance is now $${r.balance.toFixed(2)}.`);
      ($('amount') as HTMLInputElement).value = '';
      ($('note') as HTMLInputElement).value = '';
      await render();
    }),
  );
});

$('tell').addEventListener('submit', async (e) => {
  e.preventDefault();
  await attempt(async () => {
    const r = await api<{ woke: boolean }>('/api/admin/tell', {
      text: ($('tell-text') as HTMLInputElement).value,
      wake: ($('tell-wake') as HTMLInputElement).checked,
    });
    ($('tell-text') as HTMLInputElement).value = '';
    return r.woke ? 'Sent. It is waking up to hear it.' : 'Sent.';
  });
});

$('neighbour-credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = validAmount(($('neighbour-amount') as HTMLInputElement).value);
  if (amount === null) return needAmount('neighbour-amount');
  await attempt(async () => {
    await api('/api/admin/credit?being=neighbour', { amount });
    ($('neighbour-amount') as HTMLInputElement).value = '';
    await render();
    return `Added $${amount.toFixed(2)} to its wallet.`;
  });
});

$('alerts-test').addEventListener('click', async () => {
  await attempt(async () => {
    const r = await api<{ sent: boolean }>('/api/admin/alerts/test', {});
    if (!r.sent) throw new Error("the alert service didn't accept it. The server's log will say why");
    return 'Sent. Check your phone.';
  });
});

$('tipjar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const submit = (e.target as HTMLFormElement).querySelector('button.go') as HTMLButtonElement;
  askInPlace(submit, questions.tipJar(), () =>
    attempt(async () => {
      const p = await api<Proposal>('/api/admin/support', {
        kind: 'tip_jar',
        title: ($('tj-title') as HTMLInputElement).value,
        description: ($('tj-desc') as HTMLInputElement).value,
        price_usd: Number(($('tj-min') as HTMLInputElement).value),
      });
      await render();
      if (p.status === 'failed') throw new Error(`the store refused it: ${p.note}`);
      return `Tip jar is ${status(p.status)}${p.url ? `: ${p.url}` : ''}`;
    }),
  );
});

document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button[data-chat]') as HTMLButtonElement | null;
  if (!b) return;
  const hidden = b.dataset.hidden === '1';
  await attempt(async () => {
    await api('/api/admin/chats/hide', { id: Number(b.dataset.chat), hidden });
    await render();
    return hidden ? 'Hidden for every visitor.' : 'Showing again.';
  }, b);
});

document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button[data-mute], button[data-unmute]') as HTMLButtonElement | null;
  if (!b) return;
  const muting = b.dataset.mute !== undefined;
  const handle = (muting ? b.dataset.mute : b.dataset.unmute)!;
  const run = () =>
    attempt(async () => {
      await api('/api/admin/social/mute', { handle, muted: muting });
      await render();
      return muting ? `Muted @${handle}.` : `Unmuted @${handle}.`;
    }, b);
  if (muting) askInPlace(b, questions.mute(handle), run);
  else await run();
});

$('social-pause').addEventListener('click', async () => {
  await attempt(async () => {
    await api('/api/admin/social/pause', { paused: !socialPaused });
    await render();
    return socialPaused ? 'Posting is paused.' : 'Posting is on again.';
  });
});

document.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-delete-post]') as HTMLButtonElement | null;
  if (!btn) return;
  const id = (btn.closest('[data-post]') as HTMLElement).dataset.post;
  // If the delete fails, the form opens again with the reason still in it.
  const ask = (prefill: string): void =>
    askWithForm(
      btn,
      deletePostHtml(),
      async (note) => {
        const ok = await attempt(async () => {
          await api(`/api/admin/social/posts/${id}/delete`, { note });
          await render();
          return 'Post deleted.';
        }, btn);
        if (!ok) ask(note);
      },
      prefill,
    );
  ask('');
});

$('moments-failed').addEventListener('change', () => {
  render().catch(sayError);
});

$('poll-sales').addEventListener('click', async () => {
  await attempt(async () => {
    const r = await api<{ handled: number; configured: boolean }>('/api/admin/sales/poll', {});
    if (!r.configured) throw new Error('Gumroad is not connected yet. See "Setting up" under Look closer');
    return r.handled ? `${count(r.handled, 'new sale or refund', 'new sales or refunds')} recorded.` : 'No new sales or refunds.';
  });
});

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-bar-close]')) say('');
  if (t.closest('[data-open-setup]')) {
    e.preventDefault();
    openSetup();
  }
});

if (hasToken())
  unlock().then(markKeeperDevice, (err: unknown) => {
    $('login').hidden = false;
    sayError(err);
  });
