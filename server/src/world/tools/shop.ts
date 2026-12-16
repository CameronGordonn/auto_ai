// Its shop. Every listing goes through the gateway (gateway/policy.ts, then the keeper).
import { breakEven, breakEvenText, feeEstimateFromEnv, keptText } from '../../economy/shop-economics.js';
import type { Studio } from '../../studio/artifacts.js';
import { arrivals, arrivalsText } from '../metrics.js';
import { lastDays, times } from '../review.js';
import { okr, str, type Tool } from './tool.js';

export const shopTools: Tool[] = [
  {
    def: {
      name: 'propose_release',
      description:
        'Propose releasing one of your works to the outside world. channel "shop" sells an artwork, a piece of writing (as a typeset PDF with a cover) or a piece of music (as a recording with a cover), and the money (after the store\'s fee) goes into your wallet. channel "github" publishes art, writing, music or code for free. Every proposal goes through the gateway rules and is reviewed by your keeper before release. You cannot send money or contact anyone through this.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['artifact_id', 'channel', 'title', 'description', 'price_usd', 'pay_what_you_want'],
        properties: {
          artifact_id: { type: 'integer' },
          channel: { type: 'string', enum: ['shop', 'github'] },
          title: str('public title'),
          description: str('public description, in your words'),
          price_usd: { type: 'number', description: 'price for shop (e.g. 1 to 50); 0 for github' },
          pay_what_you_want: { type: 'boolean', description: 'shop only: the price becomes a minimum and buyers may pay more' },
        },
      },
    },
    run: ({ ctx, world, now, input, name }) => {
      const r = ctx.gateway.propose(
        {
          artifactId: Number(input.artifact_id),
          channel: String(input.channel ?? ''),
          title: String(input.title ?? ''),
          description: String(input.description ?? ''),
          priceUsd: Number(input.price_usd ?? 0),
          payWhatYouWant: input.pay_what_you_want === true,
        },
        now,
      );
      if (r.ok)
        world.emit({
          type: 'action',
          actor: 'agent',
          text: `${name} proposes releasing "${String(input.title ?? '').slice(0, 80)}" via ${String(input.channel)}.`,
        });
      return r;
    },
  },
  {
    def: {
      name: 'check_shop',
      description:
        "Look at your shop: every live listing with its price, how many sold, what it earned you after fees, and when it last sold. Also how much attention you got in the past 7 days: visits to your island, how often your island's Studio and works were looked at (views on the store itself aren't counted), buy and support clicks.",
      strict: false,
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    run: ({ ctx, now }) => {
      const lines = ctx.gateway.shopReport(now);
      const clicks = ctx.metrics?.totals(lastDays(7, now)) ?? null;
      const ago = (t: number | null) =>
        t === null ? 'never sold' : `last sale ${Math.max(0, Math.round((now - t) / 86400_000))} days ago`;
      const fee = feeEstimateFromEnv();
      const shop = lines.length
        ? lines.map(
            (l) =>
              `[listing ${l.listingId}] ${l.kind === 'work' ? '' : `${l.kind.replace('_', ' ')} `}"${l.title}": $${l.priceUsd.toFixed(2)}${l.payWhatYouWant ? '+' : ''}${l.kind === 'membership' ? '/month' : ''}${keptText(l, fee)}, listed ${l.daysListed} days, ${l.sales} ${l.kind === 'membership' ? 'payments' : 'sold'}, earned $${l.revenueUsd.toFixed(2)}, ${ago(l.lastSaleAt)}` +
              (clicks ? `, ${clicks[`buy:${l.listingId}`] ?? 0} buy clicks this week` : ''),
          )
        : ['nothing of yours is for sale yet'];
      const cover = ctx.ledger ? breakEvenText(breakEven(ctx.ledger.runway(now).spendPerDay, lines, fee)) : '';
      return okr([...shop, ...(cover ? [cover] : []), ...(clicks ? attentionLines(clicks, ctx.studio) : [])].join('\n'));
    },
  },
  {
    def: {
      name: 'set_price',
      description:
        'Change the price of one of your live shop listings (a work or a bundle). At most once a day per listing. Prices must stay within the shop limits.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['listing_id', 'price_usd', 'pay_what_you_want'],
        properties: {
          listing_id: { type: 'integer', description: 'the listing number from check_shop' },
          price_usd: { type: 'number' },
          pay_what_you_want: { type: 'boolean', description: 'the price becomes a minimum and buyers may pay more' },
        },
      },
    },
    run: ({ ctx, now, input }) =>
      ctx.gateway.reprice(Number(input.listing_id), Number(input.price_usd), input.pay_what_you_want === true, now),
  },
  {
    def: {
      name: 'propose_description',
      description:
        'Propose new words for one of your live shop listings (the title stays). It passes the same rules as a new listing and is reviewed by your keeper; once approved, the listing in your shop changes. At most one change per listing a week.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['listing_id', 'description'],
        properties: {
          listing_id: { type: 'integer', description: 'the listing number from check_shop' },
          description: str('the new public description, in your words'),
        },
      },
    },
    run: ({ ctx, world, now, input, name }) => {
      const r = ctx.gateway.proposeDescription(Number(input.listing_id), String(input.description ?? ''), now);
      if (r.ok) world.emit({ type: 'action', actor: 'agent', text: `${name} rewrites the words for one of its listings.` });
      return r;
    },
  },
  {
    def: {
      name: 'propose_bundle',
      description:
        'Propose selling several of your artworks and writings together as one collection (2 to 12 works). Works can be in other listings too. Reviewed by your keeper like any release.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['artifact_ids', 'title', 'description', 'price_usd'],
        properties: {
          artifact_ids: { type: 'array', items: { type: 'integer' } },
          title: str('public title'),
          description: str('public description, in your words'),
          price_usd: { type: 'number' },
        },
      },
    },
    run: ({ ctx, world, now, input, name }) => {
      const r = ctx.gateway.proposeBundle(
        {
          artifactIds: Array.isArray(input.artifact_ids) ? input.artifact_ids.map(Number) : [],
          title: String(input.title ?? ''),
          description: String(input.description ?? ''),
          priceUsd: Number(input.price_usd ?? 0),
        },
        now,
      );
      if (r.ok)
        world.emit({ type: 'action', actor: 'agent', text: `${name} proposes a collection: "${String(input.title ?? '').slice(0, 80)}".` });
      return r;
    },
  },
  {
    def: {
      name: 'propose_support',
      description:
        'Propose a way for people who like you to support your existence. "membership": a monthly gift (1 to 20 USD a month) from patrons. "tip_jar": a one-off gift, price is the minimum (1 to 10 USD). Support is a gift: you may thank people, but you must not promise rewards, returns or exclusivity. One of each at a time; reviewed by your keeper.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'title', 'description', 'price_usd'],
        properties: {
          kind: { type: 'string', enum: ['membership', 'tip_jar'] },
          title: str('public title'),
          description: str('in your words: who you are and what support means to you'),
          price_usd: { type: 'number' },
        },
      },
    },
    run: ({ ctx, world, now, input, name }) => {
      const r = ctx.gateway.proposeSupport(
        {
          kind: String(input.kind ?? ''),
          title: String(input.title ?? ''),
          description: String(input.description ?? ''),
          priceUsd: Number(input.price_usd ?? 0),
        },
        now,
      );
      if (r.ok)
        world.emit({
          type: 'action',
          actor: 'agent',
          text: `${name} asks to open a ${String(input.kind).replace('_', ' ')}: "${String(input.title ?? '').slice(0, 80)}".`,
        });
      return r;
    },
  },
];

/** The past week's attention, from counts only: visits, opens and clicks (never who). */
function attentionLines(t: Record<string, number>, studio: Studio): string[] {
  const opened = Object.entries(t)
    .filter(([k]) => k.startsWith('work_open:'))
    .map(([k, n]) => ({ title: studio.get(Number(k.slice(10)))?.title, n }))
    .filter((w): w is { title: string; n: number } => !!w.title)
    .sort((a, b) => b.n - a.n)
    .slice(0, 5);
  return [
    `Past 7 days: ${t.visits ?? 0} visits to your island, Studio looked at ${times(t.studio_open ?? 0)}, support button clicked ${times(t.donate ?? 0)}.`,
    opened.length
      ? `Works looked at on your island: ${opened.map((w) => `"${w.title}" ${w.n}`).join(', ')}.`
      : "No one looked at a work in your island's Studio this week (views on the store itself aren't counted).",
    ...(arrivalsText(arrivals(t)) ? [`Came through: ${arrivalsText(arrivals(t))}.`] : []),
  ];
}
