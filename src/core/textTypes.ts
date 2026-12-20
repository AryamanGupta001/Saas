import type { TextType } from './types';

export interface TypedMatch {
  type: TextType;
  value: string;
  /** Character offsets in the searched string. */
  start: number;
  end: number;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+[^\s<>"')\].,;:!?]/gi;
const BARE_DOMAIN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|co|dev|app|edu|gov|ai|me|us|uk|de)(?:\/[^\s<>"')\]]*)?\b/gi;
const CURRENCY_PRE = /(?:[$€£¥₹]|\b(?:USD|EUR|GBP|INR|CAD|AUD)\s?)\s?\d{1,3}(?:[,.\s]\d{3})*(?:[.,]\d{1,2})?|(?:[$€£¥₹])\s?\d+(?:[.,]\d{1,2})?/g;
const CURRENCY_POST = /\b\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?\s?(?:USD|EUR|GBP|INR|CAD|AUD|dollars|euros|pounds)\b/gi;
// Candidate = optional +cc, optional (area), then digit groups joined by space / dot / dash; or a bare
// 10-15 digit run. validPhone() then checks digit count so dates, prices and short numbers are rejected.
const PHONE =
  /(?<![\w@.$€£])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d+(?:[\s.-]\d+){1,6}(?![\w@])|(?<![\w@.$€£])\+?\d{10,15}(?![\w@])/g;

const MONTHS =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_RES: RegExp[] = [
  /\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, // 2026-03-14
  /\b\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})\b/g, // 14/03/2026, 3-14-26
  new RegExp(`\\b${MONTHS}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, 'gi'), // March 14, 2026
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTHS}\\.?(?:,?\\s+\\d{4})?\\b`, 'gi'), // 14 March 2026
];

const digitsOf = (s: string) => s.replace(/\D/g, '');

function validDate(s: string): boolean {
  const nums = s.match(/\d+/g);
  if (!nums) return true; // month-name dates need no further validation here
  const alpha = /[A-Za-z]/.test(s);
  if (alpha) {
    const day = nums.find((n) => n.length <= 2);
    return !day || (+day >= 1 && +day <= 31);
  }
  const [a, b, c] = nums.map(Number);
  if (nums[0].length === 4) return b >= 1 && b <= 12 && c >= 1 && c <= 31;
  // d/m/y or m/d/y: valid if either interpretation works
  return (a >= 1 && a <= 12 && b >= 1 && b <= 31) || (a >= 1 && a <= 31 && b >= 1 && b <= 12);
}

function validPhone(s: string): boolean {
  const d = digitsOf(s);
  if (d.length < 7 || d.length > 15) return false;
  // A bare run of digits needs phone length; shorter bare numbers are identifiers.
  if (/^\+?\d+$/.test(s.trim()) && d.length < 10) return false;
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s.trim())) return false; // ISO date
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s.trim())) return false; // 1,249,500
  if (/^\d+\.\d{1,2}$/.test(s.trim())) return false; // 12.50
  if (new Set(d).size === 1) return false;
  return true;
}

function collect(re: RegExp, type: TextType, text: string, ok: (v: string) => boolean = () => true): TypedMatch[] {
  const out: TypedMatch[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const value = m[0].trim();
    if (value && ok(value)) out.push({ type, value, start: m.index, end: m.index + m[0].length });
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

/** Removes matches that are fully contained in an earlier (or longer) match of a different kind. */
function dropOverlaps(all: TypedMatch[], priority: TextType[]): TypedMatch[] {
  const sorted = [...all].sort((a, b) => priority.indexOf(a.type) - priority.indexOf(b.type) || a.start - b.start);
  const kept: TypedMatch[] = [];
  for (const m of sorted) {
    if (!kept.some((k) => m.start < k.end && m.end > k.start)) kept.push(m);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/**
 * Finds every match of the requested kinds in `text`. Overlaps are resolved by specificity so a
 * date is not also reported as a phone number and the host of an e-mail is not reported as a URL.
 */
export function findTyped(text: string, types: TextType[]): TypedMatch[] {
  const want = new Set(types);
  const all: TypedMatch[] = [];
  // Always compute the "competing" kinds so overlaps are resolved correctly, then filter.
  all.push(...collect(EMAIL, 'email', text));
  all.push(...collect(URL_RE, 'url', text));
  all.push(...collect(BARE_DOMAIN, 'url', text));
  for (const re of DATE_RES) all.push(...collect(re, 'date', text, validDate));
  all.push(...collect(CURRENCY_PRE, 'currency', text));
  all.push(...collect(CURRENCY_POST, 'currency', text));
  all.push(...collect(PHONE, 'phone', text, validPhone));
  all.push(...collect(/\b(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\b/g, 'identifier', text, (v) => isIdentifier(v)));

  const resolved = dropOverlaps(all, ['email', 'url', 'date', 'currency', 'phone', 'identifier']);
  return resolved.filter((m) => want.has(m.type));
}

/**
 * "Numeric identifier": an order/invoice/ticket number such as 88421907, INV-2026-0042 or A12345.
 * At least 4 digits (so ordinary small numbers are excluded) and not a year, price or phone.
 */
function isIdentifier(v: string): boolean {
  const d = digitsOf(v);
  if (d.length < 4) return false;
  if (/^(?:19|20)\d{2}$/.test(v)) return false;
  return true;
}
