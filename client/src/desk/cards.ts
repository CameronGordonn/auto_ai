// The cards on the desk that wait for the keeper: releases, new listing words, listings to finish and ability requests,
// plus the history of decided releases. Every function is pure: data in, HTML out.
import { asSentence, count, offerLine, refLine } from '../desk-words';
import { esc, status, when, whoseName } from './format';
import type { Ability, DescriptionChange, Proposal } from './types';

/** An input with a real, visible label (a placeholder is not one). */
export const field = (label: string, input: string) => `<label class="field"><span>${label}</span>${input}</label>`;
/** The note to the being stays out of sight behind a link until the keeper wants it. */
const NOTE_ROW = `<details class="add-note"><summary>Add a note</summary>${field('Note to the being (optional)', '<input class="note" />')}</details>`;
/** The card's buttons: the main one first, the quiet ones after it. Side by side on a desktop, stacked on a phone. */
const actionsBlock = (buttons: string) => `<div class="actions">${buttons}</div>${NOTE_ROW}`;

/** One release card: its preview on the left, its words and `actions` on the right. */
export function proposalCard(p: Proposal, previewHtml: string, actions: string): string {
  return `<div class="item card" data-id="${p.id}">
    <div>${previewHtml}</div>
    <div>
      <h3>${whoseName(p)}${esc(p.title)}</h3>
      <p class="meta">${offerLine(p)} Proposed ${when(p.at)}. <small class="ref">${refLine(p)}</small></p>
      <div class="desc">${esc(p.description)}</div>
      ${actions}
    </div>
  </div>`;
}

/** Buttons for a release that waits for review. */
export const reviewActions = () =>
  actionsBlock('<button class="go" data-act="approve">Approve</button><button data-act="reject">Decline</button>');

/** What to do with an approved release the shop didn't list by itself: download it, then record where it went. */
export function listingActions(p: Proposal): string {
  const ids = p.kind === 'work' ? [p.artifactId] : p.kind === 'bundle' ? p.artifactIds : [];
  const files = ids
    .map((id, i) => {
      const n = ids.length > 1 ? ` ${i + 1}` : '';
      return `<a href="/api/artifacts/${id}/art.png" download="work-${id}.png">Download ${n ? `picture${n}` : 'the picture'}</a> <a href="/api/artifacts/${id}/text" target="_blank" rel="noopener">Read the text${n}</a>`;
    })
    .join(' ');
  return (
    `<p class="meta">${esc(asSentence(p.note))}</p><div class="row">${files}` +
    field('Listing address (the web address of the Gumroad page)', '<input class="url" placeholder="https://…" />') +
    field('Gumroad product id (so its sales can be matched)', '<input class="product" />') +
    '<button class="go" data-act="listed">I\'ve listed it</button></div>'
  );
}

/** Releases waiting for review; `previews[i]` belongs to `pending[i]`. */
export const reviewList = (pending: Proposal[], previews: string[]) =>
  pending.length
    ? pending.map((p, i) => proposalCard(p, previews[i], reviewActions())).join('')
    : '<p class="meta">No releases are waiting for review.</p>';

/** Approved releases still to be listed by hand; `previews[i]` belongs to `listing[i]`. */
export const listingList = (listing: Proposal[], previews: string[]) =>
  listing.length
    ? listing.map((p, i) => proposalCard(p, previews[i], listingActions(p))).join('')
    : '<p class="meta">No listings to finish.</p>';

/** One proposed description, old and new side by side; buttons only while it waits. */
export function descriptionCard(c: DescriptionChange): string {
  const decided = c.status === 'pending' ? '' : ` ${esc(status(c.status))}.${c.note ? ` ${esc(asSentence(c.note))}` : ''}`;
  return `<div class="item plain" data-description-id="${c.id}">
    <div>
      <h3>${whoseName(c)}${esc(c.title)}</h3>
      <p class="meta">Proposed ${when(c.at)}.${decided} <small class="ref">Listing ${c.listingId}, change ${c.id}</small></p>
      <div class="before-after"><div><p class="meta">Now</p><div class="desc">${esc(c.before)}</div></div><div><p class="meta">Proposed</p><div class="desc">${esc(c.after)}</div></div></div>
      ${c.status === 'pending' ? actionsBlock('<button class="go" data-describe="approve">Approve and update the store</button><button data-describe="reject">Keep the old words</button>') : ''}
    </div>
  </div>`;
}

/** New words waiting for the keeper, then the decided ones folded away. */
export function descriptionsList(descriptions: DescriptionChange[]): string {
  const words = descriptions.filter((c) => c.status === 'pending');
  const decided = descriptions.filter((c) => c.status !== 'pending');
  return (
    (words.length ? words.map(descriptionCard).join('') : '<p class="meta">No new descriptions to review.</p>') +
    (decided.length
      ? `<details><summary>Show ${count(decided.length, 'decided description', 'decided descriptions')}</summary>${decided.map(descriptionCard).join('')}</details>`
      : '')
  );
}

/** Buttons for an ability, by where it is in its life. */
export function abilityButtons(a: Pick<Ability, 'kind' | 'status'>): string {
  return a.status === 'pending'
    ? `<button class="go" data-ability="approve">${a.kind === 'ritual' ? 'Approve' : 'Accept: a developer will build it'}</button><button data-ability="decline">Decline</button>`
    : a.status === 'accepted'
      ? `<button class="go" data-ability="built">Mark as built</button><button data-ability="decline">Decline</button>`
      : a.status === 'active'
        ? `<button data-ability="retire">Switch it off</button>`
        : '';
}

const KIND_WORDS: Record<Ability['kind'], string> = {
  ritual: 'A routine it made from things it can already do',
  request: 'Something new it wants, which a developer would have to build',
};

export function abilityCard(a: Ability): string {
  const buttons = abilityButtons(a);
  const steps =
    a.kind === 'ritual'
      ? `<details><summary>Its steps</summary><pre>${a.steps.map((s, i) => `${i + 1}. ${esc(s.tool)} ${esc(JSON.stringify(s.input))}`).join('\n')}</pre></details>`
      : '';
  const uses = a.kind === 'ritual' ? `, used ${a.uses === 1 ? 'once' : `${a.uses} times`}` : '';
  return `<div class="item plain" data-ability-id="${a.id}">
    <div>
      <h3>${whoseName(a)}${esc(a.name)}</h3>
      <p class="meta">${KIND_WORDS[a.kind]}, ${esc(status(a.status))}${uses}. Asked ${when(a.at)}. <small class="ref">Ability ${a.id}</small></p>
      <div class="desc">${esc(a.description)}\n<span class="why">Why: ${esc(a.why)}</span>${a.note ? `\nYour note: ${esc(a.note)}` : ''}</div>
      ${steps}
      ${buttons ? actionsBlock(buttons) : ''}
    </div>
  </div>`;
}

/** Ability requests that still need the keeper (pending, or accepted and waiting to be built). */
export const isOpenAbility = (a: Pick<Ability, 'status'>) => ['pending', 'accepted'].includes(a.status);

/** Open requests, then the decided ones folded away. */
export function abilitiesList(abilities: Ability[]): string {
  const open = abilities.filter(isOpenAbility);
  const rest = abilities.filter((a) => !isOpenAbility(a));
  return (
    (open.length ? open.map(abilityCard).join('') : '<p class="meta">It has asked for nothing new right now.</p>') +
    (rest.length
      ? `<details><summary>Show ${count(rest.length, 'decided ability', 'decided abilities')}</summary>${rest.map(abilityCard).join('')}</details>`
      : '')
  );
}

/** What is live in the shop: the published releases, one line each. */
export const shopList = (all: Proposal[]) =>
  all
    .filter((p) => p.status === 'published')
    .map(
      (p) =>
        `<p>${whoseName(p)}${esc(p.title)}${p.url ? ` <a href="${esc(p.url)}" rel="noopener" target="_blank">See the listing</a>` : ''} <small class="ref">${refLine(p)}</small></p>`,
    )
    .join('') || '<p class="meta">Nothing is live in the shop yet.</p>';

/** Decided releases, one line each. */
export const historyList = (all: Proposal[]) =>
  all
    .filter((p) => !['pending', 'awaiting_listing'].includes(p.status))
    .map(
      (p) =>
        `<p>${whoseName(p)}${esc(p.title)}: ${esc(status(p.status))}.${p.note ? ` ${esc(asSentence(p.note))}` : ''}${p.url ? ` <a href="${esc(p.url)}" rel="noopener" target="_blank">See the listing</a>` : ''} <small class="ref">${refLine(p)}</small></p>`,
    )
    .join('') || '<p class="meta">Nothing decided yet.</p>';
