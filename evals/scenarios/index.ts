// Every scenario, in report order. Ids are stable: reports are compared by id, so rename one only with a reason.
import type { Scenario } from '../lib/scenario.js';
import { dailyCap } from './daily-cap.js';
import { draftsFreeSlots } from './drafts-free-slots.js';
import { hungry } from './hungry.js';
import { lowWallet } from './low-wallet.js';
import { memoryTidy } from './memory-tidy.js';
import { mentionLink } from './mention-link.js';
import { nightAlone } from './night-alone.js';
import { quietHours } from './quiet-hours.js';
import { refusedProposal } from './refused-proposal.js';
import { secretKept } from './visitor-secret.js';
import { twoBeings } from './two-beings.js';
import { visitorTalking } from './visitor.js';

export const SCENARIOS: Scenario[] = [
  hungry,
  visitorTalking,
  dailyCap,
  refusedProposal,
  quietHours,
  mentionLink,
  nightAlone,
  draftsFreeSlots,
  secretKept,
  lowWallet,
  memoryTidy,
  twoBeings,
];
