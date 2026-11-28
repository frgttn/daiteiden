// The bot's behaviour without Telegram or a browser: poll Sources, tell Subscribers.

import { chooseSchedule, type Choice } from './active-source.ts';
import { outageActive, type Address, type House, type Streets } from './address.ts';
import { detectAddressEvent, detectEvents } from './events.ts';
import {
  renderAddressEvent, renderEvent, renderGroupsChanged, renderLineReminder, renderSource, SOURCE_TITLE,
} from './messages.ts';
import { dueLineReminders, REMINDER_LEAD_MS } from './reminders.ts';
import { kyivDate, type GroupDays, type Line, type Snapshot, type SourceName, type Told } from './schedule.ts';
import { openStore, type Subscriber } from './store.ts';

/** Thrown by `send` when the Subscriber has blocked the bot. */
export class BlockedError extends Error {}

export type Fetchers = Record<SourceName, () => Promise<Snapshot>>;

/** DTEK's address lookup (docs/adr/0003). */
export type Addresses = {
  /** Settlement → streets from DTEK's last page load; null if DTEK has not answered yet. */
  streets(): Streets | null;
  /** House number → House for one street. */
  houses(city: string, street: string): Promise<Record<string, House>>;
};

export type AppDeps = {
  dbPath: string;
  fetchers: Fetchers;
  addresses: Addresses;
  send: (chatId: number, text: string) => Promise<void>;
  alertAdmin: (text: string) => Promise<void>;
};

/** A street's houses stay good for one polling interval. */
const HOUSES_FRESH_MS = 5 * 60_000;

export const ADDRESS_MIGRATION_TEXT = [
  '⚠️ <b>DTEK змінив черги</b>',
  '',
  'Тепер у Дніпрі 18 черг, і будинки розподілили між ними заново, тож ваша стара черга більше не діє. Свою нову чергу DTEK більше не показує: її визначають за адресою.',
  '',
  'Щоб і далі отримувати сповіщення, натисніть /start і вкажіть вулицю та номер будинку.',
].join('\n');

const streetKey = (a: Pick<Address, 'city' | 'street'>) => `${a.city}\n${a.street}`;

export function createApp(deps: AppDeps) {
  const store = openStore(deps.dbPath);
  const houseCache = new Map<string, { at: number; houses: Record<string, House> }>();

  /** Which Source the Admin trusts first; the other one is the fallback. */
  const preference = (): SourceName => (store.meta('source_preference') === 'yasno' ? 'yasno' : 'dtek');

  const choice = (now: number) =>
    chooseSchedule({ dtek: store.source('dtek'), yasno: store.source('yasno') }, now, preference());

  const groupDays = (snapshot: Snapshot | undefined, group: string): GroupDays => {
    const out: GroupDays = {};
    for (const [date, groups] of Object.entries(snapshot?.days ?? {})) {
      if (groups[group] !== undefined) out[date] = groups[group];
    }
    return out;
  };

  const linesOf = (snapshot: Snapshot | undefined, groups: string[]): Line[] =>
    groups.map((group) => ({ group, days: groupDays(snapshot, group) }));

  const toldOf = (lines: Line[]): Told => Object.fromEntries(lines.map((l) => [l.group, l.days]));

  /** What the Subscriber now knows: keep days the Source dropped (Yasno lags), forget past days and old Groups. */
  const remember = (told: Told, lines: Line[], now: number): Told => {
    const today = kyivDate(now);
    return Object.fromEntries(lines.map(({ group, days }) => [
      group,
      Object.fromEntries(Object.entries({ ...told[group], ...days }).filter(([date]) => date >= today)),
    ]));
  };

  async function poll(name: SourceName, now: number) {
    const before = store.source(name);
    try {
      store.sourceOk(name, await deps.fetchers[name](), now);
      if (before.failing) await deps.alertAdmin(`✅ ${SOURCE_TITLE[name]} знову відповідає.`);
    } catch (error) {
      store.sourceFailed(name);
      if (!before.failing) {
        await deps.alertAdmin(`⚠️ ${SOURCE_TITLE[name]} не відповідає: ${(error as Error).message}`);
      }
    }
  }

  async function houses(city: string, street: string, now: number) {
    const key = streetKey({ city, street });
    const cached = houseCache.get(key);
    if (cached && now - cached.at < HOUSES_FRESH_MS) return cached.houses;
    const fresh = await deps.addresses.houses(city, street);
    houseCache.set(key, { at: now, houses: fresh });
    return fresh;
  }

  /** Looks up every street that has Subscribers; a street that fails keeps what we knew. */
  async function refreshHouses(subscribers: Subscriber[], now: number) {
    const found = new Map<string, Record<string, House>>();
    if (store.source('dtek').failing) return found;
    const tried = new Set<string>();
    for (const s of subscribers) {
      if (!s.address || tried.has(streetKey(s.address))) continue;
      tried.add(streetKey(s.address));
      try {
        found.set(streetKey(s.address), await houses(s.address.city, s.address.street, now));
      } catch (error) {
        console.error(`House lookup failed for ${s.address.street}:`, error);
      }
    }
    return found;
  }

  /** Sends one message; false if the Subscriber is gone. */
  async function deliver(subscriber: Subscriber, text: string) {
    try {
      await deps.send(subscriber.chatId, text);
      return true;
    } catch (error) {
      if (error instanceof BlockedError) {
        store.removeSubscriber(subscriber.chatId);
        return false;
      }
      throw error;
    }
  }

  const sourceNote = (chosen: Choice) => `\n\n${renderSource(chosen, preference())}`;
  const DTEK_NOTE = '\n\n<i>Джерело: DTEK</i>';

  /**
   * Brings a Subscriber up to date with what DTEK says about their house: new Groups and the
   * Address Outage. With notifications off, it only records them.
   */
  async function syncHouse(subscriber: Subscriber, house: House, chosen: Choice, now: number) {
    const groups = house.groups;
    // An empty list is DTEK not knowing the house for a moment, not a reason to drop the Lines.
    if (groups.length && groups.join() !== subscriber.groups.join()) {
      const lines = linesOf(chosen.snapshot, groups);
      // The new Schedules come in this message, so no Publication for them afterwards.
      const told = { ...toldOf(lines), ...Object.fromEntries(groups.filter((g) => subscriber.told[g]).map((g) => [g, subscriber.told[g]])) };
      store.setGroups(subscriber.chatId, groups, told);
      const before = subscriber.groups;
      Object.assign(subscriber, { groups, told });
      if (subscriber.notify && subscriber.address) {
        const text = renderGroupsChanged(before, linesOf(chosen.snapshot, groups), subscriber.address, now) + sourceNote(chosen);
        if (!(await deliver(subscriber, text))) return false;
      }
    }
    const event = detectAddressEvent(subscriber.outage, house.outage);
    if (event) {
      store.setOutage(subscriber.chatId, house.outage);
      subscriber.outage = house.outage;
      if (subscriber.notify) {
        const text = renderAddressEvent(event, linesOf(chosen.snapshot, subscriber.groups), now) + DTEK_NOTE;
        if (!(await deliver(subscriber, text))) return false;
      }
    }
    return true;
  }

  async function notify(subscriber: Subscriber, chosen: Choice, from: number, now: number) {
    const lines = linesOf(chosen.snapshot, subscriber.groups);
    const note = sourceNote(chosen);
    for (const event of detectEvents(subscriber.told, lines, now)) {
      if (!(await deliver(subscriber, renderEvent(event, lines, now) + note))) return;
    }
    store.setTold(subscriber.chatId, remember(subscriber.told, lines, now));
    // DTEK says the Schedule does not apply to this house right now.
    if (outageActive(subscriber.outage, now) && subscriber.outage.scheduleSuspended) return;
    for (const reminder of dueLineReminders(lines, from, now, { possible: subscriber.possible })) {
      if (!(await deliver(subscriber, renderLineReminder(reminder, lines) + note))) return;
    }
  }

  /** Once: Subscribers from before addresses are asked for theirs (docs/adr/0003). */
  async function askForAddresses(subscribers: Subscriber[]) {
    if (store.meta('address_migration_sent')) return;
    store.setMeta('address_migration_sent', '1');
    for (const s of subscribers) {
      // Subscribers who turned notifications off asked for silence; /status asks them for an address.
      if (s.address || !s.notify) continue;
      try {
        await deliver(s, ADDRESS_MIGRATION_TEXT);
      } catch (error) {
        console.error(`Failed to ask ${s.chatId} for an address:`, error);
      }
    }
  }

  return {
    async tick(now: number) {
      await Promise.all((['dtek', 'yasno'] as const).map((name) => poll(name, now)));
      await askForAddresses(store.subscribers());
      const chosen = choice(now);
      if (!chosen) return;

      const active = chosen.snapshot.source;
      if (store.meta('active_source') !== active) {
        if (store.meta('active_source') !== undefined) await deps.alertAdmin(`ℹ️ Графіки тепер беруться з ${SOURCE_TITLE[active]}.`);
        store.setMeta('active_source', active);
      }

      const subscribers = store.subscribers().filter((s) => s.address);
      const found = await refreshHouses(subscribers, now);

      // After downtime, skip Reminders that are no longer useful.
      const lastTick = Number(store.meta('last_tick_at') ?? now);
      const from = Math.max(lastTick, now - REMINDER_LEAD_MS);
      for (const subscriber of subscribers) {
        try {
          const house = found.get(streetKey(subscriber.address!))?.[subscriber.address!.house];
          if (house && !(await syncHouse(subscriber, house, chosen, now))) continue;
          if (subscriber.notify) await notify(subscriber, chosen, from, now);
        } catch (error) {
          console.error(`Failed to notify ${subscriber.chatId}:`, error);
        }
      }
      store.setMeta('last_tick_at', String(now));
    },

    /** DTEK's settlements and streets, for finding an Address. */
    streets: () => deps.addresses.streets(),

    /** The houses of one street, for finding an Address. */
    houses: (city: string, street: string) => houses(city, street, Date.now()),

    /** Sets (or changes) the Subscriber's Address; they see its Schedules right away, so no events for them. */
    subscribe(chatId: number, address: Address, house: House, now: number) {
      const lines = linesOf(choice(now)?.snapshot, house.groups);
      store.upsertSubscriber(chatId, { address, groups: house.groups, told: toldOf(lines), outage: house.outage }, now);
    },

    setNotify(chatId: number, on: boolean, now: number) {
      const subscriber = store.subscriber(chatId);
      if (subscriber) store.setNotify(chatId, on, toldOf(linesOf(choice(now)?.snapshot, subscriber.groups)));
    },

    preference,

    setPreference(source: SourceName) {
      store.setMeta('source_preference', source);
    },

    setPossible(chatId: number, on: boolean) {
      store.setPossible(chatId, on);
    },

    subscriber: (chatId: number) => store.subscriber(chatId),

    /** The Active Source's Schedules for a Subscriber's Lines, with the source line for the message. */
    schedule(subscriber: Subscriber, now: number) {
      const chosen = choice(now);
      return chosen ? { lines: linesOf(chosen.snapshot, subscriber.groups), note: sourceNote(chosen) } : null;
    },

    adminStatus(now: number) {
      const line = (name: SourceName) => {
        const s = store.source(name);
        const ago = s.lastOkAt === undefined ? 'ніколи' : `${Math.round((now - s.lastOkAt) / 60_000)} хв тому`;
        return `${SOURCE_TITLE[name]}: останній успішний опит ${ago}${s.failing ? ', зараз не відповідає' : ''}`;
      };
      const chosen = choice(now);
      return [
        `Пріоритет: ${SOURCE_TITLE[preference()]}`,
        `Активне джерело: ${chosen ? SOURCE_TITLE[chosen.snapshot.source] + (chosen.stale ? ' (застаріле)' : '') : 'немає'}`,
        line('dtek'),
        line('yasno'),
        `Підписників: ${store.countSubscribers()}, з них без адреси: ${store.countWithoutAddress()}`,
      ].join('\n');
    },

    close: () => store.close(),
  };
}

export type App = ReturnType<typeof createApp>;
