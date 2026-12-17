// Social accounts, posts, mentions and visitors' chat. Pure: data in, HTML out.
import { asSentence, listing, platformName } from '../desk-words';
import { esc, status, when, whoseLine } from './format';
import type { Account, Chat, MentionRow, SocialInfo } from './types';

const accountsText = (accounts: Account[]) =>
  listing(
    accounts.map(
      (a) =>
        `@${esc(a.handle || '…')} on ${esc(platformName(a.platform))}${a.followers === null ? '' : `, with ${a.followers} follower${a.followers === 1 ? '' : 's'}`}`,
    ),
  );

export const accountsLine = (s: SocialInfo) =>
  (s.accounts.length
    ? `Posting as ${accountsText(s.accounts)}.`
    : 'No accounts configured. Add BLUESKY_HANDLE + BLUESKY_APP_PASSWORD and/or MASTODON_URL + MASTODON_TOKEN to the server .env, then restart.') +
  (s.others ?? []).map((o) => ` ${esc(o.name)} posts as ${accountsText(o.accounts)}${o.paused ? ' (paused)' : ''}.`).join('');

/** Murmel's switch pauses every being's posting (#266). */
export const pauseButton = (s: SocialInfo) => ({
  text: s.paused ? 'Let them post again' : 'Pause all posting',
  className: s.paused ? 'go' : '',
  hidden: !s.accounts.length && !(s.others ?? []).length,
});

export const postsList = (posts: SocialInfo['posts']) =>
  posts.length
    ? posts
        .map(
          (p) =>
            `<div class="post" data-post="${p.id}"><p class="meta">${whoseLine(p)}A ${p.kind} on ${esc(platformName(p.platform))}, ${esc(status(p.status))}, ${when(p.at)}.</p><p class="text">${esc(p.text)}</p>${p.note ? `<p class="meta">${esc(asSentence(p.note))}</p>` : ''}` +
            `${p.url || p.status === 'posted' ? `<div class="row">${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">View it</a>` : ''}${p.status === 'posted' ? '<button data-delete-post>Delete</button>' : ''}</div>` : ''}</div>`,
        )
        .join('')
    : '<p class="meta">Nothing posted yet.</p>';

export const mutedLine = (muted: string[]) =>
  muted.length ? `Muted: ${muted.map((h) => `@${esc(h)} <button data-unmute="${esc(h)}">Unmute</button>`).join(', ')}` : '';

/** Only an https link is ever offered to the keeper. */
const safe = (u: string | null) => (u && /^https:\/\//.test(u) ? u : null);

export const mentionsList = (mentions: MentionRow[], muted: string[]) =>
  mentions.length
    ? mentions
        .map(
          (m) =>
            `<div class="post"><p class="meta">${whoseLine(m)}@${esc(m.author)} on ${esc(platformName(m.platform))}, a ${esc(m.kind)}, ${when(m.at)}. ${m.held ? `Held: ${esc(m.held)}.` : m.replied ? 'It replied.' : 'It has heard it.'}</p>` +
            `<p class="text">${esc(m.text)}</p><div class="row">` +
            `${safe(m.url) ? `<a href="${esc(safe(m.url)!)}" target="_blank" rel="noopener">View it</a>` : ''}` +
            `${muted.includes(m.author.toLowerCase()) ? '' : `<button data-mute="${esc(m.author)}">Mute</button>`}</div></div>`,
        )
        .join('')
    : '<p class="meta">No mentions yet.</p>';

export const chatsList = (chats: Chat[]) =>
  chats.length
    ? chats
        .map(
          (c) =>
            `<div class="post${c.hidden ? ' held' : ''}"><p class="meta">${esc(c.visitor)}, ${when(c.at)}${c.being ? ` (to ${esc(c.being)})` : ''}${c.hidden ? '. Hidden.' : ''}</p>` +
            `<p class="text">${esc(c.text)}</p><div class="row">` +
            `<button data-chat="${c.id}" data-hidden="${c.hidden ? '0' : '1'}">${c.hidden ? 'Show again' : 'Hide'}</button></div></div>`,
        )
        .join('')
    : '<p class="meta">No visitor has said anything yet.</p>';
