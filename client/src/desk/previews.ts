// The preview beside a release card: what the keeper is about to approve. The builders are pure (data in, HTML out);
// `preview` fetches what they need.
import { usd } from '../desk-words';
import { esc } from './format';
import type { Proposal } from './types';

/** A membership or tip jar has no files, so its preview is a sentence. */
export const giftPreview = (p: Pick<Proposal, 'kind' | 'priceUsd'>) =>
  `<p class="offer">${p.kind === 'membership' ? `A monthly gift of ${usd(p.priceUsd)}` : `A one-off gift, from ${usd(p.priceUsd)}`}. No files: supporters get only thanks, and the gateway adds a note that it is not an investment.</p>`;

export const textThumb = (title: string) => `<div class="text-thumb">${esc(title)}</div>`;
export const imageThumb = (id: number) => `<img src="/api/artifacts/${id}/art.svg" alt="" />`;
export const thumbsPreview = (thumbs: string[]) => `<div class="thumbs">${thumbs.join('')}</div>`;

export const filesPreview = (list: Array<{ path: string; content: string }>) =>
  `<div class="files">${list.map((f) => `<div class="file">${esc(f.path)}</div><pre>${esc(f.content.slice(0, 2000))}</pre>`).join('')}</div>`;
export const textPreview = (w: { form: string; text: string }) => `<pre>${esc(w.form)}\n\n${esc(w.text.slice(0, 4000))}</pre>`;
export const scorePreview = (sc: { instrument: string; tempo: number; notes: unknown[] }) =>
  `<p class="offer">Music for ${esc(sc.instrument)} at ${sc.tempo} beats a minute, ${sc.notes.length} notes.</p>`;

export async function preview(p: Proposal): Promise<string> {
  if (p.kind === 'membership' || p.kind === 'tip_jar') return giftPreview(p);
  if (p.kind === 'bundle') {
    const thumbs = await Promise.all(
      p.artifactIds.map(async (id) => {
        const t = await fetch(`/api/artifacts/${id}/text`);
        if (t.ok) return textThumb((await t.json()).title);
        return imageThumb(id);
      }),
    );
    return thumbsPreview(thumbs);
  }
  return workPreview(p.artifactId);
}

async function workPreview(artifactId: number): Promise<string> {
  // Art previews the image; code shows the files; writing shows the text; music summarizes the score.
  const files = await fetch(`/api/artifacts/${artifactId}/files`);
  if (files.ok) return filesPreview(await files.json());
  const text = await fetch(`/api/artifacts/${artifactId}/text`);
  if (text.ok) return textPreview(await text.json());
  const score = await fetch(`/api/artifacts/${artifactId}/score`);
  if (score.ok) return scorePreview(await score.json());
  return imageThumb(artifactId);
}
