// Addresses as DTEK spells them, and finding one from what a Subscriber types (docs/adr/0003).

export const DEFAULT_CITY = 'м. Дніпро';

/** The house number DTEK uses for a street (or settlement) without house numbers. */
export const WHOLE_STREET = '-';

/** Settlement → its streets; a settlement without streets has [""]. */
export type Streets = Record<string, string[]>;

export type Address = { city: string; street: string; house: string };

/** An outage at one address that DTEK reports outside the Schedule. */
export type AddressOutage = {
  kind: 'planned' | 'emergency';
  /** DTEK's own wording, e.g. "Аварійні ремонтні роботи". */
  reason: string;
  start: number | null;
  /** Estimated restoration. */
  end: number | null;
  /** DTEK says the Schedule does not apply to this address while the outage lasts. */
  scheduleSuspended: boolean;
};

export type House = {
  /** The house's Groups; several when the house is fed by several Lines. */
  groups: string[];
  outage: AddressOutage | null;
  /** Served by ЦЕК, another grid operator: DTEK has no Schedule for it. */
  cek: boolean;
  /** Switched by its housing association, not by the Schedule. */
  osbb: boolean;
};

/** Is this outage still going on (by its estimated end)? */
export function outageActive(outage: AddressOutage | null, now: number): outage is AddressOutage {
  return !!outage && (outage.end === null || now < outage.end);
}

export function sameOutage(a: AddressOutage | null, b: AddressOutage | null) {
  if (!a || !b) return a === b;
  return a.reason === b.reason && a.start === b.start && a.end === b.end;
}

export function formatAddress({ city, street, house }: Address) {
  const place = [street, house === WHOLE_STREET ? '' : house].filter(Boolean).join(', ');
  return city === DEFAULT_CITY ? place || city : [city, place].filter(Boolean).join(', ');
}

// Street and settlement kinds; ignored when matching, so "Науки" finds "просп. Науки".
const KINDS = new Set([
  'вул', 'вулиця', 'просп', 'проспект', 'пр', 'пров', 'провулок', 'пл', 'площа', 'бульв', 'бул', 'б-р',
  'туп', 'тупик', 'узвіз', 'шосе', 'наб', 'набережна', 'проїзд', 'ж/м', 'жм', 'мкр', 'кв-л', 'квартал', 'ріг',
  'м', 'с', 'смт', 'сел', 'с-ще', 'селище',
]);

// Latin look-alikes and Russian letters people type instead of Ukrainian ones.
const LETTERS: Record<string, string> = {
  a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', i: 'і', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у',
  ы: 'и', э: 'е', ъ: '', ё: 'е', є: 'е', ї: 'і', ґ: 'г', 'ʼ': '', '’': '', "'": '', '`': '',
};

function normalize(text: string) {
  return text.toLowerCase().replace(/./g, (c) => LETTERS[c] ?? c).replace(/и/g, 'і');
}

function words(text: string) {
  return normalize(text).split(/[^\p{L}\p{N}/-]+/u).map((w) => w.replace(/^[-/]+|[-/]+$/g, '')).filter((w) => w && !KINDS.has(w));
}

/**
 * Names (streets or settlements) that match a query: every word of the query starts a word
 * of the name, in any order. Closer matches first.
 */
export function searchNames(names: string[], query: string, limit = 8): string[] {
  const q = words(query);
  if (!q.length) return [];
  const scored: { name: string; score: number }[] = [];
  for (const name of names) {
    if (!name) continue;
    const w = words(name);
    if (!q.every((part) => w.some((word) => word.startsWith(part)))) continue;
    // Prefer names where the query covers whole words, then fewer extra words, then corners ("ріг ...") last.
    const exact = q.filter((part) => w.includes(part)).length;
    const score = exact * 10 - (w.length - q.length) * 2 - (/^ріг\b/i.test(name) ? 50 : 0);
    scored.push({ name, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name, 'uk'))
    .slice(0, limit)
    .map((s) => s.name);
}

function houseKey(text: string) {
  return normalize(text).replace(/[\s\-–"«»]/g, '').replace(/корп(ус)?\.?/g, 'к');
}

/** Finds a house among DTEK's numbers: an exact match, or numbers that start the same way. */
export function matchHouse(numbers: string[], query: string): { exact?: string; candidates: string[] } {
  const key = houseKey(query);
  if (!key) return { candidates: [] };
  const exact = numbers.find((n) => houseKey(n) === key);
  if (exact) return { exact, candidates: [] };
  // "12" → 12А, 12/1, 12к2 …, but not 120.
  const digits = /^\d+/.exec(key)?.[0];
  const candidates = numbers.filter((n) => {
    const k = houseKey(n);
    if (digits) return k.startsWith(digits) && !/\d/.test(k[digits.length] ?? '');
    return k.startsWith(key);
  });
  return { candidates: candidates.sort((a, b) => a.localeCompare(b, 'uk', { numeric: true })) };
}
