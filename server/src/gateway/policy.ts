// Rules every outward release must pass. Enforced in code; the being cannot change them.
import { readFileSync } from 'node:fs';
import { CHANNELS_FOR_KIND, type Artifact } from '../studio/artifacts.js';
import { canonical, hasLinkOrContact, variants } from '../safety/text.js';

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
  'disney', 'pixar', 'marvel', 'star wars', 'pokemon', 'pokémon', 'pikachu', 'nintendo', 'super mario', 'zelda', 'hello kitty',
  'sanrio', 'mickey mouse', 'batman', 'superman', 'spider-man', 'harry potter', 'hogwarts', 'ghibli', 'totoro', 'lego', 'barbie',
  'coca-cola', 'google', 'microsoft', 'openai', 'anthropic', 'claude', 'chatgpt', 'official', 'licensed', 'nft', 'crypto',
  'airdrop', 'investment', 'guaranteed',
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
    minPriceUsd: Number(env.MIN_PRICE_USD ?? 1),
    maxPriceUsd: Number(env.MAX_PRICE_USD ?? 50),
    maxProposalsPerDay: Number(env.MAX_PROPOSALS_PER_DAY ?? 3),
    blocklist: [...DEFAULT_BLOCKLIST, ...extra],
  };
}

export interface ProposalInput {
  artifactId: number;
  channel: string;
  title: string;
  description: string;
  priceUsd: number;
}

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
  if (!CHANNELS_FOR_KIND[artifact.kind].includes(channel)) errs.push(`${artifact.kind} can only go to ${CHANNELS_FOR_KIND[artifact.kind].join(' or ')}`);
  if (proposalsToday >= cfg.maxProposalsPerDay) errs.push(`at most ${cfg.maxProposalsPerDay} proposals per day`);

  if (channel === 'shop') {
    if (typeof p.priceUsd !== 'number' || !Number.isFinite(p.priceUsd) || p.priceUsd < cfg.minPriceUsd || p.priceUsd > cfg.maxPriceUsd) {
      errs.push(`price must be between $${cfg.minPriceUsd} and $${cfg.maxPriceUsd}`);
    } else if (Math.abs(Math.round(p.priceUsd * 100) - p.priceUsd * 100) > 1e-6) errs.push('price must be in whole cents'); // float-safe: 8.29*100 is 828.99999
  } else if (p.priceUsd !== 0) errs.push('github releases are free (price 0)'); // also rejects NaN

  const title = String(p.title ?? '').trim();
  const desc = String(p.description ?? '').trim();
  if (title.length < 3 || title.length > 80) errs.push('title must be 3 to 80 characters');
  if (desc.length < 10 || desc.length > 1000) errs.push('description must be 10 to 1000 characters');
  if (hasLinkOrContact(title) || hasLinkOrContact(desc) || (artifact.kind === 'writing' && hasLinkOrContact(artifact.content))) {
    errs.push('no links, web addresses or contact details in releases');
  }
  if (/[\p{Cf}\p{Cc}]/u.test(title) || /\p{Cf}/u.test(desc)) errs.push('no invisible or control characters');

  // Art is a drawing program (no words besides title/statement); other kinds are checked in full.
  const content = artifact.kind === 'art' ? artifact.title + ' ' + artifact.statement : artifact.title + ' ' + artifact.statement + ' ' + artifact.content;
  const hits = blockedTerms([title, desc, content].join('\n'), cfg.blocklist);
  if (hits.length) errs.push(`uses words that cannot be published: ${[...new Set(hits)].join(', ')}`);
  return errs;
}

/** Appended by the gateway (never by the being) to every public listing. */
export function disclosure(beingName: string): string {
  return `\n\n—\nMade by ${beingName}, an AI who lives in a small world on the internet. This work is AI-generated. It is sold or shared as an edition, with no exclusive rights.`;
}
