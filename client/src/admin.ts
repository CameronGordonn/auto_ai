// The keeper's desk: review the being's release proposals and record income.
interface Proposal {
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
}

const KIND_LABEL: Record<Proposal['kind'], string> = { work: 'work', bundle: 'collection', membership: 'membership (monthly)', tip_jar: 'tip jar' };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

let token = '';
try {
  token = sessionStorage.getItem('adminToken') ?? '';
} catch {
  /* storage blocked */
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data as T;
}

async function preview(p: Proposal): Promise<string> {
  if (p.kind === 'membership' || p.kind === 'tip_jar') {
    return `<pre>${p.kind === 'membership' ? 'Monthly gift' : 'One-off gift'}\n$${p.priceUsd.toFixed(2)}${p.kind === 'membership' ? ' / month' : ' minimum'}\n\nNo files. Supporters get nothing\nbut thanks; the gateway adds\na "not an investment" note.</pre>`;
  }
  if (p.kind === 'bundle') {
    const thumbs = await Promise.all(
      p.artifactIds.map(async (id) => {
        const t = await fetch(`/api/artifacts/${id}/text`);
        if (t.ok) return `<div class="meta" style="width:76px;height:76px;overflow:hidden;font-size:9px;border:1px solid var(--line);border-radius:6px;padding:3px">✎ ${esc((await t.json()).title)}</div>`;
        return `<img src="/api/artifacts/${id}/art.svg" alt="" style="width:76px;height:76px" />`;
      }),
    );
    return `<div style="display:flex;flex-wrap:wrap;gap:4px;align-content:flex-start">${thumbs.join('')}</div>`;
  }
  return workPreview(p.artifactId);
}

async function workPreview(artifactId: number): Promise<string> {
  // Art previews the image; code shows the files; writing shows the text; music summarizes the score.
  const p = { artifactId };
  const files = await fetch(`/api/artifacts/${p.artifactId}/files`);
  if (files.ok) {
    const list: Array<{ path: string; content: string }> = await files.json();
    return `<pre>${list.map((f) => `── ${esc(f.path)}\n${esc(f.content.slice(0, 2000))}`).join('\n\n')}</pre>`;
  }
  const text = await fetch(`/api/artifacts/${p.artifactId}/text`);
  if (text.ok) {
    const w: { form: string; text: string } = await text.json();
    return `<pre>${esc(w.form)}\n\n${esc(w.text.slice(0, 4000))}</pre>`;
  }
  const score = await fetch(`/api/artifacts/${p.artifactId}/score`);
  if (score.ok) {
    const sc: { instrument: string; tempo: number; notes: unknown[] } = await score.json();
    return `<pre>music · ${esc(sc.instrument)} · ${sc.tempo} bpm · ${sc.notes.length} notes</pre>`;
  }
  return `<img src="/api/artifacts/${p.artifactId}/art.svg" alt="" />`;
}

interface Ability {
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
}

function abilityCard(a: Ability): string {
  const buttons =
    a.status === 'pending'
      ? `<button class="go" data-ability="approve">${a.kind === 'ritual' ? 'Approve' : 'Accept (will build)'}</button><button data-ability="decline">Decline</button>`
      : a.status === 'accepted'
        ? `<button class="go" data-ability="built">Mark built</button><button data-ability="decline">Decline</button>`
        : a.status === 'active'
          ? `<button data-ability="retire">Retire</button>`
          : '';
  const steps = a.kind === 'ritual' ? `<pre>${a.steps.map((s, i) => `${i + 1}. ${esc(s.tool)} ${esc(JSON.stringify(s.input))}`).join('\n')}</pre>` : '';
  return `<div class="card" style="grid-template-columns:1fr" data-ability-id="${a.id}">
    <div>
      <h3>${esc(a.name)}</h3>
      <div class="meta">${a.kind} · <b>${esc(a.status)}</b>${a.kind === 'ritual' ? ` · used ${a.uses}×` : ''} · ${new Date(a.at).toLocaleString()}</div>
      <div class="desc">${esc(a.description)}\n<i>Why: ${esc(a.why)}</i>${a.note ? `\nYour note: ${esc(a.note)}` : ''}</div>
      ${steps}
      ${buttons ? `<div class="row"><input class="note" placeholder="Note to the being (optional)" />${buttons}</div>` : ''}
    </div>
  </div>`;
}

async function card(p: Proposal, actions: string): Promise<string> {
  return `<div class="card" data-id="${p.id}">
    ${await preview(p)}
    <div>
      <h3>${esc(p.title)}</h3>
      <div class="meta">#${p.id} · ${KIND_LABEL[p.kind] ?? p.kind}${p.kind === 'work' ? ` #${p.artifactId}` : p.kind === 'bundle' ? ` of ${p.artifactIds.length} works` : ''} · ${p.channel}${p.channel === 'shop' ? ` · $${p.priceUsd.toFixed(2)}${p.payWhatYouWant ? ' or more' : ''}${p.kind === 'membership' ? '/month' : ''}` : ''} · ${new Date(p.at).toLocaleString()}</div>
      <div class="desc">${esc(p.description)}</div>
      ${actions}
    </div>
  </div>`;
}

async function render() {
  const all = await api<Proposal[]>('/api/admin/proposals');
  $('login').hidden = true;
  $('desk').hidden = false;
  const pending = all.filter((p) => p.status === 'pending');
  const listing = all.filter((p) => p.status === 'awaiting_listing');
  $('pending').innerHTML = pending.length
    ? (await Promise.all(pending.map((p) => card(p, `<div class="row"><input class="note" placeholder="Note to the being (optional)" /><button class="go" data-act="approve">Approve</button><button data-act="reject">Decline</button></div>`)))).join('')
    : '<p class="meta">Nothing waiting.</p>';
  $('listing').innerHTML = listing.length
    ? (
        await Promise.all(
          listing.map((p) =>
            card(
              p,
              `<div class="meta">${esc(p.note)}</div><div class="row">${(p.kind === 'work' ? [p.artifactId] : p.kind === 'bundle' ? p.artifactIds : []).map((id) => `<a href="/api/artifacts/${id}/art.png" download="work-${id}.png">PNG #${id}</a><a href="/api/artifacts/${id}/text" target="_blank" rel="noopener">text #${id}</a>`).join('')}<input class="url" placeholder="https://… listing URL" /><input class="product" placeholder="Gumroad product id (to match sales)" /><button class="go" data-act="listed">Mark listed</button></div>`,
            ),
          ),
        )
      ).join('')
    : '<p class="meta">Nothing to list.</p>';
  const abilities = await api<Ability[]>('/api/admin/abilities');
  const open = abilities.filter((a) => ['pending', 'accepted'].includes(a.status));
  const rest = abilities.filter((a) => !['pending', 'accepted'].includes(a.status));
  $('abilities').innerHTML = (open.length ? open.map(abilityCard).join('') : '<p class="meta">Nothing waiting.</p>') + (rest.length ? `<details><summary class="meta">${rest.length} decided</summary>${rest.map(abilityCard).join('')}</details>` : '');
  $('history').innerHTML = all
    .filter((p) => !['pending', 'awaiting_listing'].includes(p.status))
    .map((p) => `<div>#${p.id} ${esc(p.title)}: <b>${esc(p.status)}</b>${p.url ? ` · <a href="${esc(p.url)}" rel="noopener" target="_blank">link</a>` : ''}${p.note ? ` · ${esc(p.note)}` : ''}</div>`)
    .join('');
}

document.addEventListener('click', async (e) => {
  const abilityBtn = (e.target as HTMLElement).closest('button[data-ability]') as HTMLButtonElement | null;
  if (abilityBtn) {
    const el = abilityBtn.closest('[data-ability-id]') as HTMLElement;
    abilityBtn.disabled = true;
    try {
      await api(`/api/admin/abilities/${el.dataset.abilityId}/${abilityBtn.dataset.ability}`, { note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '' });
      await render();
    } catch (err) {
      alert((err as Error).message);
      abilityBtn.disabled = false;
    }
    return;
  }
  const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
  if (!btn) return;
  const cardEl = btn.closest('.card') as HTMLElement;
  const id = cardEl.dataset.id;
  const act = btn.dataset.act!;
  btn.disabled = true;
  try {
    if (act === 'listed')
      await api(`/api/admin/proposals/${id}/listed`, { url: (cardEl.querySelector('.url') as HTMLInputElement).value, product_id: (cardEl.querySelector('.product') as HTMLInputElement).value });
    else await api(`/api/admin/proposals/${id}/${act}`, { note: (cardEl.querySelector('.note') as HTMLInputElement)?.value ?? '' });
    await render();
  } catch (err) {
    alert((err as Error).message);
    btn.disabled = false;
  }
});

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  token = ($('token') as HTMLInputElement).value;
  try {
    sessionStorage.setItem('adminToken', token);
  } catch {
    /* storage blocked */
  }
  try {
    await render();
  } catch (err) {
    alert((err as Error).message);
  }
});

$('credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api<{ balance: number }>('/api/admin/credit', { amount: Number(($('amount') as HTMLInputElement).value), note: ($('note') as HTMLInputElement).value });
    alert(`Wallet balance is now $${r.balance.toFixed(2)}`);
    ($('amount') as HTMLInputElement).value = '';
    ($('note') as HTMLInputElement).value = '';
  } catch (err) {
    alert((err as Error).message);
  }
});

$('poll-sales').addEventListener('click', async () => {
  try {
    const r = await api<{ handled: number; configured: boolean }>('/api/admin/sales/poll', {});
    $('poll-result').textContent = r.configured ? `${r.handled} new sale or refund event(s) recorded.` : 'Gumroad is not configured (set GUMROAD_TOKEN).';
  } catch (err) {
    $('poll-result').textContent = (err as Error).message;
  }
});

if (token) render().catch(() => ($('login').hidden = false));
