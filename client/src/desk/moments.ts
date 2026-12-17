// The keeper's trace of each moment. Pure: data in, HTML out.
import { smallUsd } from '../desk-words';
import { esc, when } from './format';
import type { Moment } from './types';

const MOMENT_LABEL: Record<Moment['kind'], string> = {
  moment: 'It woke and acted',
  reflection: 'A reflection',
  tidy: 'Its nightly tidy of its memory',
};

/** One moment: its thought, a chip per tool call (red when it failed), and what the failures said. */
export function momentCard(m: Moment): string {
  const chips = m.calls
    .map((c) => `<span class="chip${c.ok ? '' : ' fail'}" title="${esc(c.result || (c.ok ? 'ok' : 'failed'))}">${esc(c.name)}</span>`)
    .join(' ');
  const failures = m.calls
    .filter((c) => !c.ok)
    .map((c) => `<p class="fail-line">${esc(c.name)} failed: ${esc(c.result)}</p>`)
    .join('');
  const detail = m.calls.length
    ? `<details><summary>Details</summary><pre>${m.calls.map((c) => `${esc(c.name)} ${esc(c.args)}\n  → ${c.ok ? '' : 'failed: '}${esc(c.result)}`).join('\n')}</pre></details>`
    : '';
  return (
    `<div class="post"><p class="meta">${MOMENT_LABEL[m.kind] ?? MOMENT_LABEL.moment}, ${when(m.at)}, ${smallUsd(m.costUsd)}. <small class="ref">${esc(m.mode)} on ${esc(m.model)}</small></p>` +
    (m.thought ? `<p class="text">${esc(m.thought)}</p>` : '') +
    (chips ? `<div class="row">${chips}</div>` : '<p class="meta">It took no actions.</p>') +
    failures +
    detail +
    '</div>'
  );
}

export const momentsList = (moments: Moment[], failedOnly: boolean) =>
  moments.length
    ? moments.map(momentCard).join('')
    : `<p class="meta">${failedOnly ? 'Nothing it tried failed in the last 14 days.' : 'Nothing recorded yet.'}</p>`;
