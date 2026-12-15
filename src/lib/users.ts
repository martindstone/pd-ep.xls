// Matching workbook names to PagerDuty users: a port of tokens / match_user in refresh_users.py.
import type { PDUser } from './rota';

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const UNKNOWN = '?'; // a character lost to bad encoding (U+FFFD) matches any one letter
const QUOTED = /['"‘’“”「」][^'"‘’“”「」]+['"‘’“”「」]/g;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

/** Name words: case-folded, Latin accents dropped, punctuation and Jr/Sr removed. Any script works. */
export function tokens(s: string, keepNickname = true): string[] {
  s = s.replace(/�/g, UNKNOWN);
  if (!keepNickname) s = s.replace(QUOTED, ' ');
  let out = '';
  for (const c of s.normalize('NFC')) {
    const base = [...c.normalize('NFD')];
    out += base[0] < 'ɐ' && base.length > 1 ? base[0] : c; // accented Latin letter -> plain letter
  }
  out = out.toLowerCase();
  let words = '';
  for (const c of out) words += c === UNKNOWN || WORD_CHAR.test(c) ? c : ' ';
  return words.split(/\s+/).filter((t) => t && !SUFFIXES.has(t));
}

function tokEq(a: string, b: string): boolean {
  if (a === b) return true;
  const x = [...a], y = [...b];
  return x.length === y.length && x.every((ch, i) => ch === y[i] || ch === UNKNOWN || y[i] === UNKNOWN);
}

function contains(big: string[], small: string[]): boolean {
  return small.every((s) => big.some((b) => tokEq(s, b)));
}

function same(a: string[], b: string[]): boolean {
  return a.length === b.length && contains(a, b) && contains(b, a);
}

/** The email's name part is the person's name, or a plus-addressed address that ends with it. */
function emailIs(nameToks: string[], email: string): boolean {
  const local = email.split('@')[0];
  if (same(nameToks, tokens(local))) return true;
  if (local.includes('+') && nameToks.length >= 2) {
    const tail = tokens(local.slice(local.indexOf('+') + 1)).slice(-nameToks.length);
    return same(nameToks, tail);
  }
  return false;
}

export type Match = { user: PDUser; how: string } | { user: null; candidates: PDUser[] };

/** A single confident match, else the candidates (empty = no match). Rules in order; the first
 * rule that finds anyone decides and must find exactly one. */
export function matchUser(name: string, users: PDUser[]): Match {
  const full = tokens(name), plain = tokens(name, false);
  if (!full.length) return { user: null, candidates: [] };
  const rules: [string, (u: PDUser) => boolean][] = [
    ['same name', (u) => same(plain, tokens(u.name, false)) || same(full, tokens(u.name))],
    ['email name', (u) => emailIs(plain, u.email)],
    ['name with extra words', (u) => {
      const t = tokens(u.name);
      return Math.min(full.length, t.length) >= 2 && (contains(t, plain) || contains(full, t));
    }],
  ];
  for (const [how, rule] of rules) {
    const hits = users.filter(rule);
    if (hits.length === 1) return { user: hits[0], how };
    if (hits.length) return { user: null, candidates: hits };
  }
  return { user: null, candidates: [] };
}
