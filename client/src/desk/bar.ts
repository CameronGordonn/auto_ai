// The message bar: one place on the desk where results and errors are said, in place of browser pop-ups.
// The element is a polite live region (see admin.html), so a screen reader announces each message; an error is
// styled differently and starts with "That didn't work", so it is clear without colour. Pure: data in, HTML out.
import { esc } from './format';

export type BarKind = 'ok' | 'error';

/** The bar's content for one message, with a way to dismiss it. An empty bar has no content at all. */
export const barHtml = (text: string) =>
  text
    ? `<span class="bar-text">${esc(text)}</span> <button type="button" data-bar-close aria-label="Dismiss this message">Dismiss</button>`
    : '';

/** The bar's class: styled for an error, plain for good news. */
export const barClass = (kind: BarKind) => `bar${kind === 'error' ? ' bar-error' : ''}`;
