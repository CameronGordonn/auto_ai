// The two page pieces that replace the browser's pop-ups: the message bar and the inline "are you sure?".
// Everything they say or ask comes from the pure modules (bar.ts, confirm.ts, desk-words.ts).
import { failureLine } from '../desk-words';
import { barClass, barHtml, type BarKind } from './bar';
import { sureHtml, sureStep, type SureState } from './confirm';

/** Say something in the message bar, replacing what it said. Empty text clears it. */
export function say(text: string, kind: BarKind = 'ok') {
  const el = document.getElementById('bar') as HTMLElement;
  el.className = barClass(kind);
  // Empty it first so a repeated message is announced again.
  el.innerHTML = '';
  el.innerHTML = barHtml(text);
}

/** Say that something went wrong. */
export const sayError = (err: unknown) => say(failureLine(err), 'error');

/** Open the "Setting up" box and bring it into view. */
export function openSetup() {
  const d = document.getElementById('setup') as HTMLDetailsElement | null;
  if (!d) return;
  d.open = true;
  d.scrollIntoView({ block: 'start' });
}

/** Swap `trigger` for the panel until the keeper answers. Yes runs `onYes` with the panel; Cancel puts the trigger back. */
function ask(trigger: HTMLElement, panelHtml: string, onYes: (panel: HTMLElement) => unknown, prefill = '') {
  if (trigger.hidden) return; // a question is already open here
  let state: SureState = sureStep('idle', 'ask').state;
  const holder = document.createElement('div');
  holder.innerHTML = panelHtml;
  const panel = holder.firstElementChild as HTMLElement;
  // Words typed before a failed try come back, so they need not be written again.
  const reason = panel.querySelector<HTMLInputElement>('.reason');
  if (reason) reason.value = prefill;
  trigger.hidden = true;
  trigger.after(panel);
  panel.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button[data-sure]') as HTMLElement | null;
    if (!b) return;
    const step = sureStep(state, b.dataset.sure as 'yes' | 'cancel');
    state = step.state;
    const reason = (panel.querySelector('.reason') as HTMLInputElement | null)?.value ?? '';
    panel.remove();
    trigger.hidden = false;
    trigger.focus();
    if (step.run) {
      panel.dataset.reason = reason;
      void onYes(panel);
    }
  });
  (panel.querySelector('input, button') as HTMLElement | null)?.focus();
}

/** "Are you sure? Yes / Cancel" in the place of `trigger`. */
export const askInPlace = (trigger: HTMLElement, question: string, onYes: () => unknown) => ask(trigger, sureHtml(question), () => onYes());

/** The same, with a form (given as markup) in place of the question; `onYes` gets what was typed in its `.reason` field. */
export const askWithForm = (trigger: HTMLElement, formHtml: string, onYes: (reason: string) => unknown, prefill = '') =>
  ask(trigger, formHtml, (panel) => onYes(panel.dataset.reason ?? ''), prefill);
