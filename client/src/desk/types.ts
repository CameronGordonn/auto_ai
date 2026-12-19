// The shapes the keeper's routes (server/src/routes/admin.ts) return, as the desk reads them.

export interface Proposal {
  id: number;
  at: number;
  artifactId: number;
  channel: 'github' | 'shop';
  title: string;
  description: string;
  priceUsd: number;
  status: string;
  note: string;
  url: string | null;
  kind: 'work' | 'bundle' | 'membership' | 'tip_jar';
  artifactIds: number[];
  payWhatYouWant: boolean;
  /** Which being proposed it (#266), and its name. */
  being?: string;
  beingName?: string;
}

/** New words for a live listing (#279), with the words it would replace. */
export interface DescriptionChange {
  id: number;
  at: number;
  listingId: number;
  title: string;
  before: string;
  after: string;
  status: string;
  note: string;
  being?: string;
  beingName?: string;
}

export interface Ability {
  id: number;
  at: number;
  name: string;
  kind: 'ritual' | 'request';
  description: string;
  why: string;
  steps: Array<{ tool: string; input: Record<string, unknown> }>;
  status: string;
  note: string;
  uses: number;
  /** Which being asked (#266), and its name. */
  being?: string;
  beingName?: string;
}

export interface WalletInfo {
  balance: number;
  lastSupport: { at: number; amount: number } | null;
  status: { spentToday: number; dailyCap: number; burnPerDay: number; incomeLast7d: number };
}

export interface NeighbourInfo {
  born: boolean;
  enabled: boolean;
  public?: boolean;
  body?: { identity: { name: string; selfDescription: string }; mode: string; locationId: string };
  wallet?: { balance: number; spentToday: number; dailyCap: number } | null;
  journal?: Array<{ at: number; text: string }>;
  works?: Array<{ id: number; kind: string; title: string }>;
}

export interface SocialPost {
  id: number;
  at: number;
  platform: string;
  kind: 'post' | 'reply';
  text: string;
  status: string;
  url: string | null;
  note: string;
}
export type Account = { platform: string; handle: string; followers: number | null };
export interface SocialInfo {
  paused: boolean;
  accounts: Account[];
  /** Every other being with accounts (#266). */
  others?: Array<{ being: string; name: string; paused: boolean; accounts: Account[] }>;
  /** Every being's posts; another being's carry its id and name. */
  posts: Array<SocialPost & { being?: string; beingName?: string }>;
}

export interface Mention {
  id: number;
  platform: string;
  author: string;
  text: string;
  at: number;
  kind: string;
  replied: boolean;
  url: string | null;
  held: '' | 'muted' | 'blocked';
}
export type MentionRow = Mention & { being?: string; beingName?: string };

export interface Chat {
  id: number;
  at: number;
  visitor: string;
  text: string;
  being?: string;
  hidden: boolean;
}

export interface MomentCall {
  name: string;
  args: string;
  ok: boolean;
  result: string;
}
export interface Moment {
  id: number;
  at: number;
  kind: 'moment' | 'reflection' | 'tidy';
  mode: string;
  model: string;
  costUsd: number;
  thought: string;
  calls: MomentCall[];
}

/** One being's model calls (#396): /api/admin/brains. */
export interface BrainCalls {
  being: string;
  name: string;
  failing: boolean;
  failingSince: number | null;
  /** Why, in plain words, while failing; '' otherwise. */
  why: string;
  lastCallOkAt: number | null;
}
