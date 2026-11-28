// SQLite persistence: Drizzle over node:sqlite, migrations from ./drizzle applied on open.

import { count, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';

import type { SourceState } from './active-source.ts';
import type { Address, AddressOutage } from './address.ts';
import { meta, source, subscriber } from './db/schema.ts';
import type { Snapshot, SourceName, Told } from './schedule.ts';

const MIGRATIONS = new URL('../drizzle', import.meta.url).pathname;

export type Subscriber = {
  chatId: number;
  /** null for Subscribers from before addresses, who have not given one yet. */
  address: Address | null;
  groups: string[];
  notify: boolean;
  possible: boolean;
  told: Told;
  outage: AddressOutage | null;
};

export function openStore(path: string) {
  const db = drizzle(path);
  db.$client.exec('PRAGMA journal_mode = WAL');
  migrate(db, { migrationsFolder: MIGRATIONS });

  const toSubscriber = (row: typeof subscriber.$inferSelect): Subscriber => ({
    chatId: row.chatId,
    address: row.city === null ? null : { city: row.city, street: row.street ?? '', house: row.house ?? '' },
    groups: row.groups,
    notify: row.notify,
    possible: row.possible,
    told: row.told,
    outage: row.outage ?? null,
  });

  const update = (chatId: number, set: Partial<typeof subscriber.$inferInsert>) =>
    db.update(subscriber).set(set).where(eq(subscriber.chatId, chatId)).run();

  return {
    subscribers(): Subscriber[] {
      return db.select().from(subscriber).all().map(toSubscriber);
    },
    subscriber(chatId: number): Subscriber | undefined {
      const row = db.select().from(subscriber).where(eq(subscriber.chatId, chatId)).get();
      return row && toSubscriber(row);
    },
    upsertSubscriber(chatId: number, s: { address: Address; groups: string[]; told: Told; outage: AddressOutage | null }, now: number) {
      const set = { ...s.address, groups: s.groups, told: s.told, outage: s.outage };
      db.insert(subscriber)
        .values({ chatId, ...set, createdAt: now })
        .onConflictDoUpdate({ target: subscriber.chatId, set })
        .run();
    },
    setNotify(chatId: number, notify: boolean, told: Told) {
      update(chatId, { notify, told });
    },
    setPossible(chatId: number, possible: boolean) {
      update(chatId, { possible });
    },
    setTold(chatId: number, told: Told) {
      update(chatId, { told });
    },
    setGroups(chatId: number, groups: string[], told: Told) {
      update(chatId, { groups, told });
    },
    setOutage(chatId: number, outage: AddressOutage | null) {
      update(chatId, { outage });
    },
    removeSubscriber(chatId: number) {
      db.delete(subscriber).where(eq(subscriber.chatId, chatId)).run();
    },
    countSubscribers(): number {
      return db.select({ n: count() }).from(subscriber).get()!.n;
    },
    countWithoutAddress(): number {
      return db.select({ n: count() }).from(subscriber).where(isNull(subscriber.city)).get()!.n;
    },

    source(name: SourceName): SourceState & { failing: boolean } {
      const row = db.select().from(source).where(eq(source.name, name)).get();
      return { snapshot: row?.snapshot ?? undefined, lastOkAt: row?.lastOkAt ?? undefined, failing: !!row?.failing };
    },
    sourceOk(name: SourceName, snapshot: Snapshot, now: number) {
      const set = { snapshot, lastOkAt: now, failing: false };
      db.insert(source).values({ name, ...set }).onConflictDoUpdate({ target: source.name, set }).run();
    },
    sourceFailed(name: SourceName) {
      db.insert(source).values({ name, failing: true }).onConflictDoUpdate({ target: source.name, set: { failing: true } }).run();
    },

    meta(key: string): string | undefined {
      return db.select().from(meta).where(eq(meta.key, key)).get()?.value;
    },
    setMeta(key: string, value: string) {
      db.insert(meta).values({ key, value }).onConflictDoUpdate({ target: meta.key, set: { value } }).run();
    },

    close() {
      db.$client.close();
    },
  };
}

export type Store = ReturnType<typeof openStore>;
