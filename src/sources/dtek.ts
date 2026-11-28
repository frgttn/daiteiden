// DTEK Dnipro outage schedule (the Preferred Source by default, see docs/adr/0001)
// and its address lookup (docs/adr/0003).
//
// The site has no separate JSON API for the table: the schedule is embedded in the
// page HTML as `DisconSchedule.fact = {...}` and drawn by their JS, together with the
// list of settlements and streets. The address lookup is their own AJAX call
// (`POST /ua/ajax`, method=getHomeNum), which only works from inside the page.
// The page sits behind Imperva (Incapsula), so plain fetch/curl gets a stub page —
// we keep one real headless browser page open, with a persistent profile so the
// anti-bot cookies survive restarts. If Imperva ever asks for a human check, the
// fetch times out and the bot falls back to Yasno (docs/adr/0001).

import { chromium, type BrowserContext, type Page } from 'playwright';

import { fromKyiv, kyivDate, type PowerState, type Snapshot } from '../schedule.ts';
import type { AddressOutage, House, Streets } from '../address.ts';

const PAGE_URL = 'https://www.dtek-dnem.com.ua/ua/shutdowns';

// Hour statuses from DisconSchedule.preset.time_type → the two half-hour Slots of that hour.
const HALVES: Record<string, [PowerState, PowerState]> = {
  yes: ['on', 'on'], // Світло є
  no: ['off', 'off'], // Світла немає
  first: ['off', 'on'], // Світла не буде перші 30 хв.
  second: ['on', 'off'], // Світла не буде другі 30 хв
  maybe: ['possible', 'possible'], // Можливо відключення
  mfirst: ['possible', 'on'], // Світла можливо не буде перші 30 хв.
  msecond: ['on', 'possible'], // Світла можливо не буде другі 30 хв
};

export type DtekFact = {
  /** "17.10.2026 10:41", Kyiv time. */
  update: string;
  /** "<unix ts of Kyiv midnight>" → "GPV15.1" → "1".."24" → status. */
  data: Record<string, Record<string, Record<string, string>>>;
};

/** One house in the getHomeNum answer, as DTEK sends it. */
export type DtekHouse = {
  /** Reason of the current outage at this address, "" if none. */
  sub_type: string;
  /** "09:30 27.11.2026", Kyiv time, or "". */
  start_date: string;
  end_date: string;
  /** "1" planned repairs, "2" emergency, "" none. */
  type: string;
  /** The house's Groups, e.g. ["GPV17.1", "GPV18.1"]; empty when DTEK has no Schedule for it. */
  sub_type_reason: string[];
  /** Set when the house is switched by its housing association, not by the Schedule. */
  voluntarily: unknown;
  /** Set when the house is served by ЦЕК, another grid operator. */
  cek: unknown;
};

/**
 * One browser page shared by the poll and the address lookup. Calls run one at a time;
 * any failure closes the browser, and the next call opens it again.
 */
export function createDtekClient({ profileDir, timeout = 45_000 }: { profileDir: string; timeout?: number }) {
  let ctx: BrowserContext | null = null;
  let page: Page | null = null;
  let streets: Streets | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  async function reset() {
    const old = ctx;
    ctx = page = null;
    await old?.close().catch(() => {});
  }

  /** (Re)loads the page; the schedule and streets come fresh with every load. */
  async function load(): Promise<Page> {
    if (!ctx || !page) {
      ctx = await chromium.launchPersistentContext(profileDir, { headless: true, locale: 'uk-UA' });
      page = ctx.pages()[0] ?? (await ctx.newPage());
    }
    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    // DisconSchedule is a top-level `let`, not a window property — reference it bare.
    await page.waitForFunction(
      // @ts-expect-error page global
      () => typeof DisconSchedule !== 'undefined' && DisconSchedule.fact?.data,
      null,
      { timeout },
    );
    return page;
  }

  const guarded = <T>(fn: () => Promise<T>) => serial(async () => {
    try {
      return await fn();
    } catch (error) {
      await reset();
      throw error;
    }
  });

  return {
    /** Reloads the page and returns the raw `DisconSchedule.fact`; also refreshes the street list. */
    fact: () => guarded(async () => {
      const p = await load();
      // @ts-expect-error page global
      const result = await p.evaluate(() => ({ fact: DisconSchedule.fact, streets: DisconSchedule.streets }));
      if (result.streets && Object.keys(result.streets).length) streets = result.streets as Streets;
      return result.fact as DtekFact;
    }),

    /** Settlement → its streets, from the last page load; null until the page loaded once. */
    streets: () => streets,

    /** All houses of a street with their Groups and current outage. */
    houses: (city: string, street: string) => guarded(async () => {
      const p = page ?? (await load());
      const answer = await p.evaluate(async ({ city, street }) => {
        const body = new URLSearchParams({
          method: 'getHomeNum',
          'data[0][name]': 'city', 'data[0][value]': city,
          'data[1][name]': 'street', 'data[1][value]': street,
        });
        const csrf = document.querySelector<HTMLMetaElement>('meta[name=csrf-token]')?.content ?? '';
        const response = await fetch('/ua/ajax', {
          method: 'POST',
          body,
          headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': csrf },
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
      }, { city, street });
      if (!answer?.result) throw new Error(`DTEK: no houses for ${city}, ${street}`);
      return parseHouses(answer.data ?? {});
    }),

    close: () => serial(reset),
  };
}

export type DtekClient = ReturnType<typeof createDtekClient>;

export function parseDtek(fact: DtekFact): Snapshot {
  const days: Snapshot['days'] = {};
  for (const [ts, groups] of Object.entries(fact.data)) {
    const date = kyivDate(Number(ts) * 1000);
    days[date] = {};
    for (const [key, hours] of Object.entries(groups)) {
      days[date][key.replace(/^GPV/, '')] = Array.from({ length: 24 }, (_, i) => {
        const status = hours[String(i + 1)];
        if (!HALVES[status]) throw new Error(`DTEK: unknown status "${status}" for ${key} on ${date}`);
        return HALVES[status];
      }).flat();
    }
  }
  const [day, month, year, hour, minute] = fact.update.split(/[. :]/).map(Number);
  return { source: 'dtek', updatedAt: fromKyiv(year, month, day, hour, minute), days };
}

/** "09:30 27.11.2026" (Kyiv) → ms, or null if empty. */
function parseHouseDate(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2}) (\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text.trim());
  if (!match) return null;
  const [hour, minute, day, month, year] = match.slice(1).map(Number);
  return fromKyiv(year, month, day, hour, minute);
}

// DTEK hides the Schedule table for a house with this reason: the Schedule does not apply there.
const NO_SCHEDULE = /без застосування графік/i;

export function parseHouses(data: Record<string, DtekHouse>): Record<string, House> {
  const houses: Record<string, House> = {};
  // A street without house numbers comes as a single house "-" (see WHOLE_STREET).
  for (const [number, raw] of Object.entries(data)) {
    let outage: AddressOutage | null = null;
    if (raw.sub_type || raw.start_date || raw.end_date) {
      outage = {
        kind: raw.type === '1' ? 'planned' : 'emergency',
        reason: raw.type === '1' && !raw.sub_type ? 'планові ремонтні роботи' : raw.sub_type,
        start: parseHouseDate(raw.start_date),
        end: parseHouseDate(raw.end_date),
        scheduleSuspended: NO_SCHEDULE.test(raw.sub_type),
      };
    }
    houses[number] = {
      groups: (raw.sub_type_reason ?? []).map((key) => key.replace(/^GPV/, '')),
      outage,
      cek: !!raw.cek,
      osbb: !!raw.voluntarily,
    };
  }
  return houses;
}
