import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import type { AddressOutage } from '../address.ts';
import type { Snapshot, SourceName, Told } from '../schedule.ts';

export const subscriber = sqliteTable('subscriber', {
  chatId: integer('chat_id').primaryKey(),
  /** The Address, as DTEK spells it; null for Subscribers from before addresses (docs/adr/0003). */
  city: text('city'),
  street: text('street'),
  house: text('house'),
  /** The Address's Groups, one per Line. */
  groups: text('groups', { mode: 'json' }).$type<string[]>().notNull().default([]),
  notify: integer('notify', { mode: 'boolean' }).notNull().default(true),
  possible: integer('possible', { mode: 'boolean' }).notNull().default(true),
  /** The Schedules this Subscriber was last told about, per Group. */
  told: text('told', { mode: 'json' }).$type<Told>().notNull().default({}),
  /** The Address Outage this Subscriber was last told about. */
  outage: text('outage', { mode: 'json' }).$type<AddressOutage>(),
  createdAt: integer('created_at').notNull(),
});

export const source = sqliteTable('source', {
  name: text('name').$type<SourceName>().primaryKey(),
  snapshot: text('snapshot', { mode: 'json' }).$type<Snapshot>(),
  lastOkAt: integer('last_ok_at'),
  failing: integer('failing', { mode: 'boolean' }).notNull().default(false),
});

export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
