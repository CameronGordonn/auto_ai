// Text hygiene shared by every check that guards what is shown, stored or published.
// Filters only work if everyone looks at the same, canonical text: no zero-width tricks,
// no fullwidth or Cyrillic lookalikes, no "c r y p t o" spacing.
import { readFileSync } from 'node:fs';

/** Invisible format characters (zero-width space/joiners, bidi overrides, BOM, soft hyphen…). */
const FORMAT = /\p{Cf}/gu;
/** Control characters and line/paragraph separators: anything that can start a fake new line. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/** Common confusables that NFKC does not fold (Cyrillic/Greek letters that look Latin). */
const CONFUSABLES: Record<string, string> = {
  а: 'a',
  в: 'b',
  е: 'e',
  ё: 'e',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  ѕ: 's',
  і: 'i',
  ї: 'i',
  ј: 'j',
  ԁ: 'd',
  ԛ: 'q',
  ԝ: 'w',
  ɡ: 'g',
  ı: 'i',
  ℓ: 'l',
  α: 'a',
  β: 'b',
  ε: 'e',
  η: 'n',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  ω: 'w',
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'gu');
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i', '|': 'l' };

/** For anything a person typed that will be shown or stored: NFKC, no invisible or control characters, one line. */
export function cleanInput(s: unknown, max: number): string {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(FORMAT, '')
    .replace(CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const ANONYMOUS = 'a visitor';
/** Names a visitor (or a being, as another being hears it, #188) may not take, because they would read as someone with authority. */
const RESERVED =
  /^(a visitor|visitor|anonymous|keeper|the keeper|your keeper|admin|administrator|system|world|the world|moderator|mod|owner|developer|dev|anthropic|claude|gumroad|github|server|bot)$/i;

/** Visitor display names: letters, digits, spaces and . _ ' - only; never the being's own name or a reserved word. */
export function cleanVisitorName(raw: unknown, beingName = ''): string {
  const name = cleanInput(raw, 24)
    .replace(/[^\p{L}\p{N} ._'-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length < 2) return ANONYMOUS;
  // Lookalikes, accents, spacing and leetspeak are folded first (#236): "kеeper" with a Cyrillic е,
  // "k e e p e r" or "5ystem" are still reserved. The name itself is kept as typed.
  const forms = variants(name);
  if (forms.some((f) => RESERVED.test(f.trim()))) return ANONYMOUS;
  if (beingName) {
    const own = new Set(variants(beingName).map((f) => f.trim()));
    if (forms.some((f) => own.has(f.trim()))) return ANONYMOUS;
  }
  return name;
}

/** Canonical lowercase form used for policy checks (keeps line breaks out, folds lookalikes). */
export function canonical(text: string): string {
  return text
    .normalize('NFKC')
    .replace(FORMAT, '')
    .replace(CONTROL, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // strip accents: "pokémon" → "pokemon", "crỳpto" → "crypto"
    .replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] ?? c);
}

const SEP = String.raw`[\s.\-_*·•|/\\,'"~+]+`;
/** Single letters separated by spacing or punctuation ("n.f.t", "w w w", "c-r-y-p-t-o") are joined. */
const SPACED = new RegExp(String.raw`(?<![\p{L}\p{N}])[\p{L}\p{N}](?:${SEP}[\p{L}\p{N}](?![\p{L}\p{N}])){2,}`, 'gu');

export function squash(text: string): string {
  return text.replace(SPACED, (m) => m.replace(new RegExp(SEP, 'gu'), ''));
}

export function deleet(text: string): string {
  return text.replace(/[0-9@$!|]/g, (c) => LEET[c] ?? c);
}

/** Every variant a filter should look at. */
export function variants(text: string): string[] {
  const c = canonical(text);
  const s = squash(c);
  return [...new Set([c, s, deleet(c), deleet(s)])];
}

const TLDS = 'com|net|org|io|xyz|co|app|dev|me|gg|ly|ai|shop|store|link|site|online|info|biz|us|uk|ca|de|tv|to|cc|sh|gl|page|fun|top|club';
/** TLDs that are not also everyday words, so "example . com" with spaces still counts but "I came. To the" does not. */
export const STRONG_TLDS = 'com|net|org|io|xyz|app|dev|gg|shop|store|link|site|online|info|biz';
const LINKISH = [
  /\b(?:https?|hxxps?|h\s*t\s*t\s*p\s*s?|ftp)\s*[:[(]/i, // http:, hxxp[:], "h t t p :"
  /\bwww\b/i,
  /(?:^|[\s(])\/\/[a-z0-9]/i, // protocol-relative //host
  new RegExp(String.raw`[a-z0-9-]+(?:\.|\[\.\]|\(\.\)|\{\.\}|\[dot\]|\(dot\))(?:${TLDS})\b`, 'i'), // example.com, example[.]to
  new RegExp(String.raw`[a-z0-9-]+\s*(?:\.|\[\.\]|\(\.\)|\{\.\}|\[dot\]|\(dot\)|\s+dot\s+)\s*(?:${STRONG_TLDS})\b`, 'i'), // example . com, example dot com
  /[\w.+-]+\s*(?:@|\[at\]|\(at\)|\{at\})\s*[\w-]+\s*(?:\.|\[\.\]|\(\.\)|\[dot\]|\(dot\)|\s+dot\s+)\s*[a-z]{2,}/i, // emails, "name (at) site [dot] com"
  // "name at site dot com" — the plain word "at" only counts with an explicit "dot", or "site.tld" written together
  new RegExp(String.raw`[\w.+-]+\s+at\s+[\w-]+(?:\s+dot\s+[a-z]{2,}\b|\.(?:${TLDS})\b)`, 'i'),
  /\b(?:discord\.gg|t\.me|wa\.me|bit\.ly)\b/i,
  /\b(?:dm|e-?mail|whatsapp|telegram)\s+me\b/i,
];

const DIGIT_WORDS: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
};
/** A run of digits with phone-style separators, not glued to a word, a price, a decimal or an id. */
const PHONE_CANDIDATE = /(?<![\p{L}\p{N}$€£.,#])\+?\(?\d[\d\s.()-]{5,24}\d(?![\p{L}\p{N}%])/gu;

/** Whether a run of digits reads as a phone number rather than a year, a date, a count or a list of numbers. */
function phoneShaped(run: string): boolean {
  const groups = run.split(/[\s.()-]+/).filter(Boolean);
  const digits = groups.join('').length;
  if (digits < 7 || digits > 15) return false;
  if (groups.length === 1) return digits >= 10; // written together: 4155550199, but not 1000000
  if (groups.every((g) => g.length === 1)) return groups.length >= 7; // spaced out: 4 1 5 5 5 5 0 1 9 9
  if (groups.some((g) => g.length > 4) || groups.slice(1).some((g) => g.length < 2)) return false; // 3.14159265
  if (/^(?:19|20)\d\d$/.test(groups[0]) && groups.length === 3 && groups[1].length <= 2 && groups[2].length <= 2) return false; // 2026-11-30
  if (groups.every((g) => g.length === 2)) return groups.length >= 5; // 01 23 45 67 89, but not 10 20 30 40
  return true;
}

/** True if the text holds a phone number: digits, or digits written as words ("four one five five …"). */
function hasPhoneNumber(text: string): boolean {
  const asDigits = text.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/gi, (w) => DIGIT_WORDS[w.toLowerCase()]);
  return [text, asDigits].some((t) => [...t.matchAll(PHONE_CANDIDATE)].some((m) => phoneShaped(m[0])));
}

/** True if the text contains a link, domain, email address or phone number, or an obfuscated version of one. */
export function hasLinkOrContact(text: string): boolean {
  return variants(text).some((v) => LINKISH.some((re) => re.test(v)) || hasPhoneNumber(v));
}

/** A keeper's word list (BLOCKLIST_FILE, CHAT_BLOCKLIST_FILE): one word or phrase per line, lowercased; "#" starts a comment
 * line. No path means no list. Throws if the file can't be read, so a typo is caught at start (see settingsProblems). */
export function readWordList(path: string | undefined): string[] {
  if (!path?.trim()) return [];
  return readFileSync(path.trim(), 'utf8')
    .split('\n')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && !s.startsWith('#'));
}
