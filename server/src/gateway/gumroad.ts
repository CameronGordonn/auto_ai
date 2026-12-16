// Gumroad: the store. Gumroad is the merchant of record (it collects and remits sales tax/VAT
// worldwide), so you are not running a checkout yourself. The token lives only here.
//
// Listing: approved shop proposals are uploaded and created as products through the API.
// Income: instead of exposing a public webhook (Gumroad's "ping" is not signed), the server polls
// the sales API with the same token. Only sales of products this gateway created are credited.
import type { DB } from '../db.js';
import { thankYouCardPng, thankYouNote } from '../studio/thankyou.js';
import type { Artifact } from '../studio/artifacts.js';
import { coverPng } from '../studio/cover.js';
import { exportFiles, slug, svgToPng } from '../studio/export.js';
import { collectionPdf } from '../studio/pdf.js';
import type { Publisher, PublishInput } from './github.js';
import { disclosureOf } from './policy.js';
import { ensureStoreSales } from './queue.js';

const API = 'https://api.gumroad.com/v2';

/** Stores an image somewhere public and returns its URL. */
export type PreviewHost = (name: string, png: Buffer) => Promise<string>;

type Json = Record<string, unknown>;

export class GumroadClient {
  constructor(
    private token: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async call(method: 'GET' | 'POST' | 'PUT', path: string, params: Array<[string, string]> = []): Promise<Json> {
    const body = new URLSearchParams([['access_token', this.token], ...params]);
    const url = method === 'GET' ? `${API}${path}?${body}` : `${API}${path}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: method === 'GET' ? {} : { 'content-type': 'application/x-www-form-urlencoded' },
        ...(method === 'GET' ? {} : { body: body.toString() }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      // Network errors can echo the request URL, which carries the token on GETs, so the original error is
      // deliberately not attached as `cause`: only the redacted message leaves here.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(this.redact(`gumroad ${method} ${path} failed: ${String((e as Error)?.message ?? e)}`));
    }
    const json = (await res.json().catch(() => ({}))) as Json;
    if (!json || typeof json !== 'object') throw new Error(`gumroad ${res.status} ${path}: unreadable response`);
    if (!res.ok || json.success === false)
      throw new Error(this.redact(`gumroad ${res.status} ${path}: ${String(json.message ?? '').slice(0, 300)}`));
    return json;
  }

  /** Remove the token from any text that might be logged or shown. */
  redact(text: string): string {
    if (!this.token) return text;
    return text.split(this.token).join('[token]').split(encodeURIComponent(this.token)).join('[token]');
  }

  /** Presign → PUT the bytes → complete. Our files are far below the 100 MB part size, so one part. */
  async uploadFile(name: string, data: Buffer): Promise<string> {
    const pre = await this.call('POST', '/files/presign', [
      ['filename', name],
      ['file_size', String(data.length)],
    ]);
    const parts = pre.parts as Array<{ part_number: number; presigned_url: string }>;
    if (!parts?.length || parts.length !== 1) throw new Error('unexpected multipart upload plan');
    const put = await this.fetchImpl(parts[0].presigned_url, { method: 'PUT', body: new Uint8Array(data) });
    const etag = put.headers.get('etag');
    if (!put.ok || !etag) throw new Error(`file upload failed (${put.status})`);
    const done = await this.call('POST', '/files/complete', [
      ['upload_id', String(pre.upload_id)],
      ['key', String(pre.key)],
      ['parts[][part_number]', '1'],
      ['parts[][etag]', etag],
    ]);
    return String(done.file_url);
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

export class GumroadPublisher implements Publisher {
  constructor(
    private client: GumroadClient,
    private opts: { coverBaseUrl?: string; previewHost?: PreviewHost } = {},
  ) {}

  static fromEnv(env = process.env, previewHost?: PreviewHost): GumroadPublisher | null {
    if (!env.GUMROAD_TOKEN) return null;
    return new GumroadPublisher(new GumroadClient(env.GUMROAD_TOKEN), { coverBaseUrl: env.PUBLIC_BASE_URL, previewHost });
  }

  /**
   * Show the art on the product page: a cover per artwork (up to 3) and a square thumbnail. Gumroad only
   * fetches images from a public URL, so the preview comes from the world's public address if it has one,
   * otherwise from the preview host (the public GitHub repo). Failures are logged, never fatal.
   */
  async setImages(productId: string, works: Artifact[], beingName = 'the being'): Promise<number> {
    // Artworks are their own covers; writing and music get a generated one. Art first, up to 3.
    const shown = [...works.filter((w) => w.kind === 'art'), ...works.filter((w) => w.kind === 'writing' || w.kind === 'music')].slice(
      0,
      3,
    );
    let added = 0;
    for (const [i, w] of shown.entries()) {
      try {
        const art = w.kind === 'art';
        let url: string | null = null;
        let thumb: string | null = null;
        const base = this.opts.coverBaseUrl?.replace(/\/+$/, '');
        if (base) {
          url = `${base}/api/artifacts/${w.id}/${art ? 'art' : 'cover'}.png`;
          thumb = art ? url : `${base}/api/artifacts/${w.id}/cover-square.png`; // thumbnails must be square
        } else if (this.opts.previewHost) {
          const name = `${String(w.id).padStart(4, '0')}-${slug(w.title)}`;
          url = await this.opts.previewHost(`${name}.png`, art ? svgToPng(w.content, 1200) : coverPng(w, beingName));
          thumb = art ? url : await this.opts.previewHost(`${name}-square.png`, coverPng(w, beingName, true));
        }
        if (!url || !thumb) return added;
        const pid = encodeURIComponent(productId);
        await this.client.call('POST', `/products/${pid}/covers`, [['url', url]]);
        if (i === 0) await this.client.call('POST', `/products/${pid}/thumbnail`, [['url', thumb]]);
        added++;
      } catch (e) {
        console.warn('[gumroad] product image failed', String(e).slice(0, 300));
      }
    }
    return added;
  }

  /** The thank-you card as the tip jar's cover, from the world's public address (Gumroad fetches by URL). */
  private async setCardImage(productId: string): Promise<void> {
    if (!this.opts.coverBaseUrl || !/^https:\/\//.test(this.opts.coverBaseUrl)) return;
    const base = this.opts.coverBaseUrl.replace(/\/+$/, '');
    try {
      const pid = encodeURIComponent(productId);
      await this.client.call('POST', `/products/${pid}/covers`, [['url', `${base}/api/thank-you-card.png`]]);
      await this.client.call('POST', `/products/${pid}/thumbnail`, [['url', `${base}/api/thank-you-card-square.png`]]); // must be square
    } catch (e) {
      console.warn('[gumroad] tip jar image failed', String(e).slice(0, 300));
    }
  }

  async publish({
    kind = 'work',
    artifact,
    artifacts = [],
    title,
    description,
    priceUsd,
    payWhatYouWant,
    beingName = 'the being',
  }: PublishInput) {
    const cents = Math.round((priceUsd ?? 0) * 100);
    if (!(cents >= 100)) throw new Error('shop price must be at least $1');
    const works = kind === 'work' ? (artifact ? [artifact] : []) : kind === 'bundle' ? artifacts : [];
    if ((kind === 'work' || kind === 'bundle') && !works.length) throw new Error('nothing to sell');
    for (const w of works) {
      const sellable = w.kind === 'art' || w.kind === 'writing' || (w.kind === 'music' && kind === 'work');
      if (!sellable) throw new Error(`${w.kind} is not sold in the shop${w.kind === 'music' ? ' as part of a collection' : ''}`);
    }

    const fileUrls: string[] = [];
    // Every file a buyer downloads carries the AI-made disclosure; bundle files are prefixed by work id so names never clash.
    for (const w of works) {
      for (const f of await exportFiles(w, kind === 'bundle' ? disclosureOf(description) : description, beingName)) {
        fileUrls.push(await this.client.uploadFile(kind === 'bundle' ? `${String(w.id).padStart(4, '0')}-${f.name}` : f.name, f.data));
      }
    }
    // A collection also comes as one zine to read straight through.
    if (kind === 'bundle')
      fileUrls.unshift(
        await this.client.uploadFile(`${slug(title)}.pdf`, await collectionPdf(title, works, beingName, disclosureOf(description))),
      );

    const base: Array<[string, string]> = [
      ['name', title],
      ['description', toHtml(description)],
      ['price', String(cents)],
      ['price_currency_type', 'usd'],
      ['tags[]', 'ai-made'],
    ];
    let params: Array<[string, string]>;
    if (kind === 'membership') {
      params = [
        ['native_type', 'membership'],
        ['subscription_duration', 'monthly'],
        ...base,
        ['custom_summary', 'A monthly gift that pays for an AI being’s thinking. Cancel any time.'],
      ];
    } else if (kind === 'tip_jar') {
      // A pay-what-you-want download rather than Gumroad's "coffee" type, which new accounts can't create for 30 days.
      const world =
        this.opts.coverBaseUrl && /^https:\/\//.test(this.opts.coverBaseUrl) ? this.opts.coverBaseUrl.replace(/\/+$/, '') : undefined;
      const card = await this.client.uploadFile('thank-you-card.png', thankYouCardPng());
      const note = await this.client.uploadFile('thank-you-note.txt', Buffer.from(thankYouNote(beingName, world)));
      params = [
        ['native_type', 'digital'],
        ...base,
        ['customizable_price', 'true'],
        ['suggested_price_cents', String(Math.max(cents, 300))],
        ['custom_summary', 'A one-off gift that pays for an AI being’s thinking. A thank-you card from its island comes with it.'],
        ['files[][url]', card],
        ['files[][url]', note],
      ];
    } else {
      const summary =
        kind === 'bundle'
          ? `A collection of ${works.length} works as one PDF zine, plus each piece on its own (images as PNG + SVG, writing as PDF and text). Made by an AI being, not a person.`
          : works[0].kind === 'art'
            ? 'A 3000×3000 PNG and the original SVG. Made by an AI being, not a person.'
            : works[0].kind === 'music'
              ? 'A WAV recording, the score it plays from, and its cover. Made by an AI being, not a person.'
              : 'A typeset PDF, the plain text, and its cover. Made by an AI being, not a person.';
      params = [
        ['native_type', 'digital'],
        ...base,
        ['custom_summary', summary],
        ['tags[]', works.some((w) => w.kind === 'art') ? 'generative-art' : works[0].kind === 'music' ? 'music' : 'writing'],
        ...(payWhatYouWant
          ? ([
              ['customizable_price', 'true'],
              ['suggested_price_cents', String(cents * 2)],
            ] as Array<[string, string]>)
          : []),
        ...fileUrls.map((u): [string, string] => ['files[][url]', u]),
      ];
    }
    const created = await this.client.call('POST', '/products', params);
    const product = created.product as Json;
    const id = String(product.id);
    await this.setImages(id, works, beingName);
    if (kind === 'tip_jar') await this.setCardImage(id);
    const live = product.published === true;
    return {
      url: live ? String(product.short_url) : null,
      externalId: id,
      note: live ? 'listed on Gumroad' : `created on Gumroad as a draft: ${String(created.warning ?? 'publish it from your dashboard')}`,
    };
  }

  async reprice(externalId: string, priceUsd: number, payWhatYouWant: boolean): Promise<void> {
    const cents = Math.round(priceUsd * 100);
    await this.client.call('PUT', `/products/${encodeURIComponent(externalId)}`, [
      ['price', String(cents)],
      ['customizable_price', payWhatYouWant ? 'true' : 'false'],
      ...(payWhatYouWant ? ([['suggested_price_cents', String(cents * 2)]] as Array<[string, string]>) : []),
    ]);
  }

  async redescribe(externalId: string, description: string): Promise<void> {
    await this.client.call('PUT', `/products/${encodeURIComponent(externalId)}`, [['description', toHtml(description)]]);
  }
}

export interface Sale {
  id: string;
  product_id: string;
  product_name: string;
  price: number; // cents
  gumroad_fee: number; // cents
  refunded?: boolean;
  chargedback?: boolean;
  created_at: string;
}

export interface SaleSink {
  /** product id → our proposal (only our own listings count). */
  productTitle(productId: string): string | null;
  income(amountUsd: number, detail: string, now: number, productId?: string): void;
  reversal(amountUsd: number, detail: string, now: number, productId?: string): void;
}

/** The largest single sale we will believe; anything above it is held for the keeper. */
export const MAX_SALE_USD = 500;

/** Validate one sale object from the API; malformed entries are skipped, not trusted. */
export function asSale(raw: unknown): Sale | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const price = Number(s.price);
  const fee = Number(s.gumroad_fee ?? 0);
  if (typeof s.id !== 'string' || !s.id || s.id.length > 100) return null;
  if (typeof s.product_id !== 'string' || !s.product_id) return null;
  if (!Number.isFinite(price) || price < 0 || !Number.isFinite(fee) || fee < 0) return null;
  return {
    id: s.id,
    product_id: s.product_id,
    product_name: String(s.product_name ?? '').slice(0, 200),
    price,
    gumroad_fee: fee,
    refunded: s.refunded === true,
    chargedback: s.chargedback === true,
    created_at: String(s.created_at ?? ''),
  };
}

/** Polls Gumroad's sales API and turns new sales (and later refunds) into ledger entries exactly once. */
export class GumroadSales {
  constructor(
    private db: DB,
    private client: GumroadClient,
    private sink: SaleSink,
    /** A sale of a product that isn't a being's (the waitlist, #286): handled here instead, never as income. */
    private other?: (s: Sale, now: number) => boolean,
  ) {
    ensureStoreSales(db);
  }

  async poll(now = Date.now()): Promise<number> {
    const after = new Date(now - 30 * 86400_000).toISOString().slice(0, 10); // 30 days back catches late refunds
    let pageKey: string | null = null;
    let handled = 0;
    for (let page = 0; page < 10; page++) {
      const params: Array<[string, string]> = [['after', after]];
      if (pageKey) params.push(['page_key', pageKey]);
      const r = await this.client.call('GET', '/sales', params);
      const list = Array.isArray(r.sales) ? (r.sales as unknown[]) : [];
      for (const s of list) {
        const sale = asSale(s);
        if (sale && this.handle(sale, now)) handled++;
      }
      pageKey = typeof r.next_page_key === 'string' && r.next_page_key ? r.next_page_key : null;
      if (!pageKey) break;
    }
    return handled;
  }

  /** Returns true if the sale changed the ledger. */
  handle(s: Sale, now: number): boolean {
    const title = this.sink.productTitle(s.product_id);
    if (!title) return this.other?.(s, now) ?? false; // not one of the being's products
    const reversed = s.refunded === true || s.chargedback === true;
    const known = this.db.prepare('SELECT net_usd, reversed FROM store_sales WHERE id = ?').get(s.id) as
      { net_usd: number; reversed: number } | undefined;
    if (!known) {
      // Record when the sale happened (not when we noticed it), so "last sold" stays true after downtime or a backfill.
      const soldAt = Date.parse(s.created_at);
      const at = Number.isFinite(soldAt) && soldAt <= now ? soldAt : now;
      const net = Math.max(0, (Number(s.price) - Number(s.gumroad_fee || 0)) / 100);
      if (!Number.isFinite(net) || net > MAX_SALE_USD) {
        console.warn(`[gumroad] sale ${s.id} looks wrong ($${net}); not credited, check it by hand`);
        this.db
          .prepare('INSERT INTO store_sales (id, at, product_id, net_usd, reversed) VALUES (?, ?, ?, 0, 1)')
          .run(s.id, at, s.product_id);
        return false;
      }
      this.db
        .prepare('INSERT INTO store_sales (id, at, product_id, net_usd, reversed) VALUES (?, ?, ?, ?, ?)')
        .run(s.id, at, s.product_id, net, reversed ? 1 : 0);
      if (reversed || net <= 0) return false; // refunded before we ever saw it: nothing to credit
      this.sink.income(net, `sale: "${title}"`, now, s.product_id);
      return true;
    }
    if (reversed && !known.reversed) {
      this.db.prepare('UPDATE store_sales SET reversed = 1 WHERE id = ?').run(s.id);
      if (known.net_usd > 0) this.sink.reversal(known.net_usd, `refund: "${title}"`, now, s.product_id);
      return true;
    }
    return false;
  }
}
