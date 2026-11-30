// Text hygiene shared by every check that guards what is shown, stored or published.
// Filters only work if everyone looks at the same, canonical text: no zero-width tricks,
// no fullwidth or Cyrillic lookalikes, no "c r y p t o" spacing.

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
const STRONG_TLDS = 'com|net|org|io|xyz|app|dev|gg|shop|store|link|site|online|info|biz';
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

/** True if the text contains a link, domain, email address or an obfuscated version of one. */
export function hasLinkOrContact(text: string): boolean {
  return variants(text).some((v) => LINKISH.some((re) => re.test(v)));
}
