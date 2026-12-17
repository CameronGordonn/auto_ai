// Asking "are you sure?" on the desk without a browser pop-up. The question appears where the button was
// ("Are you sure? Yes / Cancel"), and deleting a post asks for its reason in a small form in the same place.
// Pure: the state machine and the HTML. The page wiring is in ui.ts.
import { esc } from './format';

export type SureState = 'idle' | 'asking';
export type SureEvent = 'ask' | 'yes' | 'cancel';

/** One step of the question: `run` is true only when the keeper says Yes to a question that is open. */
export function sureStep(state: SureState, event: SureEvent): { state: SureState; run: boolean } {
  if (event === 'ask') return { state: 'asking', run: false };
  if (state !== 'asking') return { state: 'idle', run: false };
  return { state: 'idle', run: event === 'yes' };
}

/** The question, with its two buttons. Neither is a submit button, so Enter in a form never answers it. */
export const sureHtml = (question: string, yes = 'Yes') =>
  `<span class="sure" role="group" aria-label="Please confirm"><strong class="sure-q">Are you sure?</strong> <span class="sure-q">${esc(question)}</span> <button type="button" class="go" data-sure="yes">${esc(yes)}</button> <button type="button" data-sure="cancel">Cancel</button></span>`;

/** Deleting a post: the reason for the being is asked here, in the place of the old pop-up. */
export const deletePostHtml = () =>
  `<form class="sure sure-form" aria-label="Delete this post"><label class="field"><span>Why it is going (optional, the being will read it)</span><input class="reason" maxlength="500" /></label><button type="button" class="go" data-sure="yes">Yes, delete the post</button><button type="button" data-sure="cancel">Cancel</button></form>`;

/** The questions, in the same words the pop-ups used. */
export const questions = {
  topUp: (amount: number, kind: string) =>
    `Add $${amount.toFixed(2)} to its wallet as ${kind === 'support' ? 'monthly support' : 'income'}?`,
  tipJar: () => 'Create the tip jar on Gumroad now?',
  mute: (handle: string) => `Mute @${handle}? Their mentions won't reach it and it can't reply to them.`,
};
