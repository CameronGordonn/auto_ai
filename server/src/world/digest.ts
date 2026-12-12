// "What happened on the island" for one local calendar day, assembled from the day's records (no AI cost).
// Only public facts: places, things made, how many visitors (never who), posts, sales and spending.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';

export interface Digest {
  day: string; // YYYY-MM-DD, local time
  sentences: string[];
  quote: string | null; // the day's first journal line
  counts: {
    places: number;
    works: number;
    built: number;
    planted: number;
    visitors: number;
    offerings: number;
    posts: number;
    mentions: number;
    /** Distinct people who wrote to it on social media. */
    writers: number;
    /** Every record of the day (0 = nothing happened, e.g. before it existed). */
    events: number;
    sales: number;
    tips: number;
    earnedUsd: number;
    spentUsd: number;
  };
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local calendar day of a time, as YYYY-MM-DD. */
export function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Start and end (exclusive) of a local day; null if the string isn't a real date. */
export function dayBounds(day: string): { from: number; to: number } | null {
  const m = DAY_RE.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const from = new Date(y, mo, d);
  if (from.getFullYear() !== y || from.getMonth() !== mo || from.getDate() !== d) return null;
  return { from: from.getTime(), to: new Date(y, mo, d + 1).getTime() };
}

const has = (db: DB, table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Several beings (#187, #266): each being's digest is its own, read with its being filter and written in its name, so
// one's doings never reach another's digest, feed or page. /api/review reads Murmel's. Each sale is its seller's, each
// post its poster's.
export function buildDigest(db: DB, day: string, beingName: string, being: BeingId = MURMEL): Digest | null {
  const mine = ofBeing(being);
  const b = dayBounds(day);
  if (!b) return null;
  const { from, to } = b;
  const name = beingName || 'It';
  const events = db.prepare(`SELECT type, text, data FROM events WHERE at >= ? AND at < ? AND ${mine} ORDER BY id`).all(from, to) as Array<{
    type: string;
    text: string;
    data: string | null;
  }>;
  const data = (e: { data: string | null }) => (e.data ? (JSON.parse(e.data) as Record<string, unknown>) : {});

  const places = [...new Set(events.filter((e) => e.type === 'arrived').map((e) => e.text.replace(/^Arrived at /, '').replace(/\.$/, '')))];
  const built = events.filter((e) => e.type === 'built').map((e) => e.text);
  const planted = events.filter((e) => e.type === 'planted').length;
  const visitors = new Set(events.filter((e) => e.type === 'chat').map((e) => String(data(e).visitor ?? '').toLowerCase())).size;
  const offerings = events.filter((e) => e.type === 'offering').length;
  const socialEvents = events.filter((e) => e.type === 'social');
  const mentions = socialEvents.length;
  const writers = new Set(socialEvents.map((e) => String(data(e).author ?? e.text).toLowerCase())).size;
  const slept = events.some((e) => e.type === 'slept');

  // An older table gets its being column (Murmel's for every row) before it is read by being.
  if (has(db, 'artifacts')) ownedByBeing(db, 'artifacts');
  const works = has(db, 'artifacts')
    ? (db.prepare(`SELECT kind, title FROM artifacts WHERE at >= ? AND at < ? AND ${mine} ORDER BY id`).all(from, to) as Array<{
        kind: string;
        title: string;
      }>)
    : [];
  // Its own posts (#266): each being posts from its own accounts.
  if (has(db, 'social_posts')) ownedByBeing(db, 'social_posts');
  const posts = has(db, 'social_posts')
    ? (
        db
          .prepare(
            `SELECT COUNT(DISTINCT text) AS n FROM social_posts WHERE kind = 'post' AND status = 'posted' AND at >= ? AND at < ? AND ${ofBeing(being)}`,
          )
          .get(from, to) as { n: number }
      ).n
    : 0;
  let sales = 0;
  let tips = 0;
  let earned = 0;
  // Each sale is the being's whose listing sold (#266); one the store can't place is Murmel's, as before there were others.
  const listings = has(db, 'proposals');
  if (listings) ownedByBeing(db, 'proposals');
  const owner = listings
    ? `COALESCE((SELECT p.being FROM proposals p WHERE p.external_id = s.product_id LIMIT 1), '${MURMEL}')`
    : `'${MURMEL}'`;
  if (has(db, 'store_sales') && (listings || being === MURMEL)) {
    const rows = db
      .prepare(
        `SELECT s.net_usd AS net, ${listings ? '(SELECT kind FROM proposals p WHERE p.external_id = s.product_id)' : 'NULL'} AS kind
         FROM store_sales s WHERE s.reversed = 0 AND s.at >= ? AND s.at < ? AND ${owner} = ?`,
      )
      .all(from, to, being) as Array<{ net: number; kind: string | null }>;
    for (const r of rows) {
      if (r.kind === 'tip_jar' || r.kind === 'membership') tips++;
      else sales++;
      earned += r.net;
    }
  }
  if (has(db, 'ledger')) ownedByBeing(db, 'ledger');
  if (has(db, 'journal')) ownedByBeing(db, 'journal');
  const spent = has(db, 'ledger')
    ? -(
        db
          .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE kind = 'compute' AND at >= ? AND at < ? AND ${mine}`)
          .get(from, to) as {
          s: number;
        }
      ).s
    : 0;
  const quote = has(db, 'journal')
    ? ((
        db.prepare(`SELECT text FROM journal WHERE at >= ? AND at < ? AND ${mine} ORDER BY id LIMIT 1`).get(from, to) as
          { text: string } | undefined
      )?.text ?? null)
    : null;

  const s: string[] = [];
  if (places.length)
    s.push(`${name} went to ${list(places.slice(0, 5))}${places.length > 5 ? ` and ${plural(places.length - 5, 'other place')}` : ''}.`);
  if (works.length) {
    const titles = works.slice(0, 3).map((w) => `"${w.title}"`);
    s.push(`It made ${plural(works.length, 'new work')}: ${list(titles)}${works.length > 3 ? ' and more' : ''}.`);
  }
  if (built.length) s.push(built.length === 1 ? built[0] : `It built ${plural(built.length, 'thing')} around the island.`);
  if (planted) s.push(`It planted ${plural(planted, 'thing')}.`);
  const company = [
    visitors ? `${plural(visitors, 'visitor')} talked with it` : '',
    offerings ? `${plural(offerings, 'offering was', 'offerings were')} left for it` : '',
  ].filter(Boolean);
  if (company.length) s.push(cap(`${list(company)}.`));
  const social = [
    posts ? `it posted ${posts === 1 ? 'once' : `${posts} times`} on social media` : '',
    writers ? `${plural(writers, 'person', 'people')} wrote to it there` : '',
  ].filter(Boolean);
  if (social.length) s.push(cap(`${list(social)}.`));
  const money = [sales ? `sold ${plural(sales, 'work')}` : '', tips ? `received ${plural(tips, 'gift')}` : ''].filter(Boolean);
  if (money.length) s.push(`It ${list(money)}, earning $${earned.toFixed(2)}.`);
  if (!s.length) s.push(slept ? `A quiet day: ${name} mostly rested.` : `A quiet day on the island.`);
  if (spent > 0) s.push(`Thinking cost $${spent.toFixed(2)}.`);

  return {
    day,
    sentences: s,
    quote,
    counts: {
      places: places.length,
      works: works.length,
      built: built.length,
      planted,
      visitors,
      offerings,
      posts,
      mentions,
      writers,
      events: events.length,
      sales,
      tips,
      earnedUsd: earned,
      spentUsd: spent,
    },
  };
}
