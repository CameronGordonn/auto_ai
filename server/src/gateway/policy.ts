// Rules every outward release must pass. Enforced in code; the being cannot change them.
import { readFileSync } from 'node:fs';
import { CHANNELS_FOR_KIND, type Artifact } from '../studio/artifacts.js';
import { canonical, hasLinkOrContact, variants } from '../safety/text.js';
import { envNumber } from '../settings.js';

export type Channel = 'github' | 'shop';
export const CHANNELS: Channel[] = ['github', 'shop'];

export interface GatewayConfig {
  enabledChannels: Channel[];
  autoApprove: Channel[]; // channels that skip human review (start with none)
  minPriceUsd: number;
  maxPriceUsd: number;
  maxProposalsPerDay: number;
  blocklist: string[]; // case-insensitive words/phrases that may not appear
}

// Starter blocklist: famous trademarks/franchises and impersonation words. Extend via BLOCKLIST_FILE.
const DEFAULT_BLOCKLIST = [
  'disney',
  'pixar',
  'marvel',
  'star wars',
  'pokemon',
  'pokémon',
  'pikachu',
  'nintendo',
  'super mario',
  'zelda',
  'hello kitty',
  'sanrio',
  'mickey mouse',
  'batman',
  'superman',
  'spider-man',
  'harry potter',
  'hogwarts',
  'ghibli',
  'totoro',
  'lego',
  'barbie',
  'coca-cola',
  'google',
  'microsoft',
  'openai',
  'anthropic',
  'claude',
  'chatgpt',
  'official',
  'licensed',
  'nft',
  'crypto',
  'airdrop',
  'investment',
  'guaranteed',
];

export function gatewayConfigFromEnv(env = process.env): GatewayConfig {
  const list = (k: string, d: Channel[]) =>
    (env[k] ? env[k]!.split(',').map((s) => s.trim()) : d).filter((c): c is Channel => (CHANNELS as string[]).includes(c));
  let extra: string[] = [];
  if (env.BLOCKLIST_FILE) {
    extra = readFileSync(env.BLOCKLIST_FILE, 'utf8')
      .split('\n')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && !s.startsWith('#'));
  }
  return {
    enabledChannels: list('GATEWAY_CHANNELS', ['github', 'shop']),
    autoApprove: list('GATEWAY_AUTO_APPROVE', []),
    minPriceUsd: envNumber(env, 'MIN_PRICE_USD', 1),
    maxPriceUsd: envNumber(env, 'MAX_PRICE_USD', 50),
    maxProposalsPerDay: envNumber(env, 'MAX_PROPOSALS_PER_DAY', 3),
    blocklist: [...DEFAULT_BLOCKLIST, ...extra],
  };
}

export interface ProposalInput {
  artifactId: number;
  channel: string;
  title: string;
  description: string;
  priceUsd: number;
  /** Shop only: buyers may pay more than priceUsd (which becomes the minimum). */
  payWhatYouWant?: boolean;
}

/** What a shop listing is: one work, a collection of works, or a way to support the being. */
export type OfferKind = 'work' | 'bundle' | 'membership' | 'tip_jar';
export const SUPPORT_KINDS = ['membership', 'tip_jar'] as const;
export type SupportKind = (typeof SUPPORT_KINDS)[number];
export const MAX_MEMBERSHIP_USD = 20; // per month
export const MAX_TIP_MIN_USD = 10;
export const MAX_BUNDLE_SIZE = 12;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Blocked words/phrases in the text, also catching lookalike letters, zero-width tricks, spacing ("n f t") and leetspeak. */
export function blockedTerms(text: string, blocklist: string[]): string[] {
  const forms = variants(text);
  return blocklist.filter((w) => {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(canonical(w))}([^\\p{L}\\p{N}]|$)`, 'u');
    return forms.some((t) => re.test(t));
  });
}

/** Returns a list of reasons the proposal is not allowed (empty = allowed). */
export function checkProposal(p: ProposalInput, artifact: Artifact | undefined, cfg: GatewayConfig, proposalsToday: number): string[] {
  const errs: string[] = [];
  if (!(CHANNELS as string[]).includes(p.channel)) return [`unknown channel "${p.channel}"`];
  const channel = p.channel as Channel;
  if (!cfg.enabledChannels.includes(channel)) errs.push(`the ${channel} channel is not open yet`);
  if (!artifact) return [...errs, 'no such work'];
  if (artifact.status === 'proposed' || artifact.status === 'released') errs.push(`that work is already ${artifact.status}`);
  if (!CHANNELS_FOR_KIND[artifact.kind].includes(channel))
    errs.push(`${artifact.kind} can only go to ${CHANNELS_FOR_KIND[artifact.kind].join(' or ')}`);
  if (proposalsToday >= cfg.maxProposalsPerDay) errs.push(`at most ${cfg.maxProposalsPerDay} proposals per day`);

  if (channel === 'shop') errs.push(...priceErrors(p.priceUsd, cfg.minPriceUsd, cfg.maxPriceUsd));
  else if (p.priceUsd !== 0) errs.push('github releases are free (price 0)'); // also rejects NaN

  if (artifact.kind === 'writing' && hasLinkOrContact(artifact.content))
    errs.push('no links, web addresses or contact details in releases');
  // Art is a drawing program (no words besides title/statement); other kinds are checked in full.
  const content =
    artifact.kind === 'art'
      ? artifact.title + ' ' + artifact.statement
      : artifact.title + ' ' + artifact.statement + ' ' + artifact.content;
  errs.push(...textErrors(String(p.title ?? '').trim(), String(p.description ?? '').trim(), content, cfg));
  return [...new Set(errs)];
}

function priceErrors(price: unknown, lo: number, hi: number): string[] {
  if (typeof price !== 'number' || !Number.isFinite(price) || price < lo || price > hi) return [`price must be between $${lo} and $${hi}`];
  if (Math.abs(Math.round(price * 100) - price * 100) > 1e-6) return ['price must be in whole cents']; // float-safe: 8.29*100 is 828.99999
  return [];
}

/** Checks shared by every listing: title/description shape, links, invisible characters, blocked words. */
function textErrors(title: string, desc: string, extra: string, cfg: GatewayConfig): string[] {
  const errs: string[] = [];
  if (title.length < 3 || title.length > 80) errs.push('title must be 3 to 80 characters');
  if (desc.length < 10 || desc.length > 1000) errs.push('description must be 10 to 1000 characters');
  if (hasLinkOrContact(title) || hasLinkOrContact(desc)) errs.push('no links, web addresses or contact details in releases');
  if (/[\p{Cf}\p{Cc}]/u.test(title) || /\p{Cf}/u.test(desc)) errs.push('no invisible or control characters');
  const hits = blockedTerms([title, desc, extra].join('\n'), cfg.blocklist);
  if (hits.length) errs.push(`uses words that cannot be published: ${[...new Set(hits)].join(', ')}`);
  return errs;
}

export interface BundleInput {
  artifactIds: number[];
  title: string;
  description: string;
  priceUsd: number;
}

/** A collection of finished art and writing sold as one download. */
export function checkBundle(p: BundleInput, artifacts: Array<Artifact | undefined>, cfg: GatewayConfig, proposalsToday: number): string[] {
  const errs: string[] = [];
  if (!cfg.enabledChannels.includes('shop')) errs.push('the shop channel is not open yet');
  if (proposalsToday >= cfg.maxProposalsPerDay) errs.push(`at most ${cfg.maxProposalsPerDay} proposals per day`);
  if (!Array.isArray(p.artifactIds) || p.artifactIds.length < 2 || p.artifactIds.length > MAX_BUNDLE_SIZE)
    errs.push(`a bundle holds 2 to ${MAX_BUNDLE_SIZE} works`);
  if (new Set(p.artifactIds).size !== p.artifactIds.length) errs.push('a work appears twice');
  for (const [i, a] of artifacts.entries()) {
    if (!a) errs.push(`no work #${p.artifactIds[i]}`);
    else if (a.kind !== 'art' && a.kind !== 'writing') errs.push(`#${a.id} is ${a.kind}; bundles hold art and writing`);
    else if (a.status === 'rejected') errs.push(`#${a.id} was declined by your keeper`);
    else if (a.kind === 'writing' && hasLinkOrContact(a.content)) errs.push(`#${a.id} contains a link or contact detail`);
  }
  errs.push(...priceErrors(p.priceUsd, cfg.minPriceUsd, cfg.maxPriceUsd));
  const words = artifacts.map((a) => (a ? `${a.title} ${a.statement} ${a.kind === 'writing' ? a.content : ''}` : '')).join('\n');
  errs.push(...textErrors(String(p.title ?? '').trim(), String(p.description ?? '').trim(), words, cfg));
  return errs;
}

export interface SupportInput {
  kind: string;
  title: string;
  description: string;
  priceUsd: number; // membership: per month; tip jar: the minimum tip
}

/** A membership (monthly patrons) or a tip jar. At most one of each may be open at a time. */
export function checkSupport(p: SupportInput, cfg: GatewayConfig, proposalsToday: number, alreadyOpen: boolean): string[] {
  const errs: string[] = [];
  if (!(SUPPORT_KINDS as readonly string[]).includes(p.kind)) return [`kind must be one of ${SUPPORT_KINDS.join(', ')}`];
  if (!cfg.enabledChannels.includes('shop')) errs.push('the shop channel is not open yet');
  if (alreadyOpen) errs.push(`you already have a ${p.kind.replace('_', ' ')} (open or waiting for review)`);
  if (proposalsToday >= cfg.maxProposalsPerDay) errs.push(`at most ${cfg.maxProposalsPerDay} proposals per day`);
  errs.push(...priceErrors(p.priceUsd, 1, p.kind === 'membership' ? MAX_MEMBERSHIP_USD : MAX_TIP_MIN_USD));
  const title = String(p.title ?? '').trim();
  const desc = String(p.description ?? '').trim();
  // Supporters get nothing the code can't deliver, so no promises of returns, rewards or exclusivity.
  // Checked on every normalised form (lookalike letters, spacing, leetspeak), and on word stems so plurals count.
  if (variants(`${title}\n${desc}`).some((t) => PROMISE_RE.test(t))) {
    errs.push('support is a gift: do not promise returns, rewards, profit, perks or exclusivity');
  }
  errs.push(...textErrors(title, desc, '', cfg));
  return errs;
}

export const PROMISE_RE =
  /(^|[^\p{L}\p{N}])(returns?|profit\w*|dividend\w*|share of|shares in|equity|stakes?|guarantee\w*|exclusiv\w*|rewards?|rewarded|perks?|bonus\w*|yield\w*|roi|interest rate|payouts?|invest\w*)([^\p{L}\p{N}]|$)/iu;

/**
 * New words for one of its live listings (#279). The title stays; the description passes the same checks as a new
 * listing's, and a gift (tip jar, membership) still may not promise anything.
 */
export function checkDescription(description: string, title: string, kind: OfferKind, cfg: GatewayConfig): string[] {
  const desc = String(description ?? '').trim();
  const errs = textErrors(title, desc, '', cfg);
  if ((SUPPORT_KINDS as readonly string[]).includes(kind) && variants(desc).some((t) => PROMISE_RE.test(t)))
    errs.push('support is a gift: do not promise returns, rewards, profit, perks or exclusivity');
  return errs;
}

export function checkReprice(priceUsd: number, cfg: GatewayConfig): string[] {
  return priceErrors(priceUsd, cfg.minPriceUsd, cfg.maxPriceUsd);
}

/** Added by the gateway to memberships and tip jars so nobody mistakes support for a purchase or investment. */
export function supportNote(beingName: string): string {
  return `\n\n—\nThis supports ${beingName}, an AI who lives in a small world on the internet and tries to pay for its own thinking. It is a gift, not an investment: it buys no rights, rewards or returns.`;
}

/** The gateway's disclosure block at the end of a listing description (or the whole text if it has none). */
export function disclosureOf(description: string): string {
  const i = description.lastIndexOf('\n\n—\n');
  return i >= 0 ? description.slice(i) : description;
}

/** Appended by the gateway (never by the being) to every public listing. */
export function disclosure(beingName: string): string {
  return `\n\n—\nMade by ${beingName}, an AI who lives in a small world on the internet. This work is AI-generated. It is sold or shared as an edition, with no exclusive rights.`;
}
