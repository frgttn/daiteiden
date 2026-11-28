import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { AddressOutage, House } from '../src/address.ts';
import { ADDRESS_MIGRATION_TEXT, BlockedError, createApp, type Fetchers } from '../src/app.ts';
import type { PowerState, Snapshot, SourceName } from '../src/schedule.ts';

const day = (drawing: string): PowerState[] =>
  drawing.padEnd(48, '.').split('').map((c) => ({ '.': 'on', X: 'off', '?': 'possible' })[c] as PowerState);
const k = (date: string, time: string) => Date.parse(`${date}T${time}:00+03:00`);
const MIN = 60_000;

const ADDRESS = { city: 'м. Дніпро', street: 'просп. Науки', house: '5' };
const house = (groups: string[], outage: AddressOutage | null = null): House => ({ groups, outage, cek: false, osbb: false });

/** A world where each Source and DTEK's houses return whatever the test last put there, or throw. */
function world(dbPath = ':memory:') {
  const data: Record<SourceName, Snapshot | Error> = { dtek: new Error('not yet'), yasno: new Error('not yet') };
  const sent: { chatId: number; text: string }[] = [];
  const alerts: string[] = [];
  const blocked = new Set<number>();
  const fetchers: Fetchers = {
    dtek: async () => { const d = data.dtek; if (d instanceof Error) throw d; return d; },
    yasno: async () => { const d = data.yasno; if (d instanceof Error) throw d; return d; },
  };
  const houses: { current: Record<string, House> | Error } = { current: { '5': house(['3.2']) } };
  const lookups: string[] = [];
  const app = createApp({
    dbPath,
    fetchers,
    addresses: {
      streets: () => ({ 'м. Дніпро': ['просп. Науки'] }),
      houses: async (_city, street) => {
        lookups.push(street);
        if (houses.current instanceof Error) throw houses.current;
        return houses.current;
      },
    },
    send: async (chatId, text) => {
      if (blocked.has(chatId)) throw new BlockedError();
      sent.push({ chatId, text });
    },
    alertAdmin: async (text) => { alerts.push(text); },
  });
  const set = (source: SourceName, updatedAt: number, days: Snapshot['days'] | Error) => {
    data[source] = days instanceof Error ? days : { source, updatedAt, days };
  };
  /** Subscribes chat 1 at ADDRESS with the house as DTEK reports it right now. */
  const subscribe = (now: number, chatId = 1) => {
    const h = houses.current instanceof Error ? house(['3.2']) : houses.current['5'];
    w.app.subscribe(chatId, ADDRESS, h, now);
  };
  const w = { app, set, sent, alerts, blocked, houses, lookups, subscribe };
  return w;
}

test('a Subscriber gets a Publication once', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('') } });
  await w.app.tick(k('2026-10-17', '10:05'));
  w.subscribe(k('2026-10-17', '10:06'));
  w.set('dtek', k('2026-10-17', '19:00'), { '2026-10-17': { '3.2': day('') }, '2026-10-18': { '3.2': day('XX') } });
  await w.app.tick(k('2026-10-17', '19:05'));
  await w.app.tick(k('2026-10-17', '19:10'));
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].text, /Опубліковано графік на завтра/);
});

test('a Reminder is sent once, on the first tick at or after its time', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('.'.repeat(34) + 'XXXX') } });
  await w.app.tick(k('2026-10-17', '16:20'));
  w.subscribe(k('2026-10-17', '16:21'));
  await w.app.tick(k('2026-10-17', '16:25'));
  assert.equal(w.sent.length, 0);
  await w.app.tick(k('2026-10-17', '16:31'));
  await w.app.tick(k('2026-10-17', '16:36'));
  assert.deepEqual(w.sent.map((m) => m.text), ['🔴 О 17:00 відключення, до 19:00.\n\n<i>Джерело: DTEK</i>']);
});

test('a Subscriber who blocked the bot is removed', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('') } });
  await w.app.tick(k('2026-10-17', '10:05'));
  w.subscribe(k('2026-10-17', '10:06'));
  w.blocked.add(1);
  w.set('dtek', k('2026-10-17', '11:00'), { '2026-10-17': { '3.2': day('.'.repeat(40) + 'XX') } });
  await w.app.tick(k('2026-10-17', '11:05'));
  assert.equal(w.app.subscriber(1), undefined);
});

test('DTEK blocked at night, Yasno still has the old Schedule: no false change, the Admin is alerted once', async () => {
  const w = world();
  const evening = { '2026-10-17': { '3.2': day('') }, '2026-10-18': { '3.2': day('') } };
  const night = { '2026-10-17': { '3.2': day('') }, '2026-10-18': { '3.2': day('.'.repeat(16) + 'XXXX') } };
  w.set('yasno', k('2026-10-17', '20:00'), evening);
  w.set('dtek', k('2026-10-17', '20:00'), evening);
  await w.app.tick(k('2026-10-17', '21:00'));
  w.subscribe(k('2026-10-17', '21:01'));
  w.set('dtek', k('2026-10-18', '02:00'), night);
  await w.app.tick(k('2026-10-18', '02:05'));
  assert.equal(w.sent.length, 1); // the night change itself
  w.set('dtek', 0, new Error('Imperva captcha'));
  for (let t = k('2026-10-18', '02:10'); t <= k('2026-10-18', '03:30'); t += 5 * MIN) await w.app.tick(t);
  assert.equal(w.sent.length, 1);
  assert.equal(w.alerts.filter((a) => a.includes('DTEK')).length, 1);
});

test('Yasno as Active Source without tomorrow does not cause a second Publication later', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '20:00'), { '2026-10-17': { '3.2': day('') }, '2026-10-18': { '3.2': day('XX') } });
  await w.app.tick(k('2026-10-17', '20:05'));
  w.subscribe(k('2026-10-17', '20:06'));
  w.set('dtek', 0, new Error('down'));
  w.set('yasno', k('2026-10-17', '20:30'), { '2026-10-17': { '3.2': day('') } });
  for (let t = k('2026-10-17', '20:10'); t <= k('2026-10-17', '21:00'); t += 5 * MIN) await w.app.tick(t);
  w.set('dtek', k('2026-10-17', '20:00'), { '2026-10-17': { '3.2': day('') }, '2026-10-18': { '3.2': day('XX') } });
  await w.app.tick(k('2026-10-17', '21:05'));
  assert.deepEqual(w.sent, []);
});

test('a Subscriber with notifications off gets nothing', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('') } });
  await w.app.tick(k('2026-10-17', '10:05'));
  w.subscribe(k('2026-10-17', '10:06'));
  w.app.setNotify(1, false, k('2026-10-17', '10:07'));
  w.set('dtek', k('2026-10-17', '11:00'), { '2026-10-17': { '3.2': day('.'.repeat(40) + 'XX') } });
  await w.app.tick(k('2026-10-17', '11:05'));
  assert.deepEqual(w.sent, []);
});

test('the Admin prefers Yasno: its change is sent even though DTEK is fresh, and the switch is alerted', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('') } });
  w.set('yasno', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('') } });
  await w.app.tick(k('2026-10-17', '10:05'));
  w.subscribe(k('2026-10-17', '10:06'));
  w.set('yasno', k('2026-10-17', '10:30'), { '2026-10-17': { '3.2': day('.'.repeat(40) + 'XX') } });
  await w.app.tick(k('2026-10-17', '10:35'));
  assert.equal(w.sent.length, 0);

  w.app.setPreference('yasno');
  await w.app.tick(k('2026-10-17', '10:40'));
  assert.equal(w.app.preference(), 'yasno');
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].text, /^<b>Зміна графіка на сьогодні<\/b>/);
  assert.match(w.sent[0].text, /<i>Джерело: Yasno<\/i>$/);
  assert.ok(w.alerts.includes('ℹ️ Графіки тепер беруться з Yasno.'));
});

// Winter: Kyiv is UTC+2.
const w2 = (date: string, time: string) => Date.parse(`${date}T${time}:00+02:00`);

const suspended: AddressOutage = {
  kind: 'emergency',
  reason: 'Екстренні відключення (Аварійне без застосування графіку погодинних відключень)',
  start: w2('2026-11-27', '09:30'),
  end: w2('2026-11-29', '01:29'),
  scheduleSuspended: true,
};

test('an emergency outage at the Address: told once, no Schedule Reminders during it, told when it is over', async () => {
  const w = world();
  w.houses.current = { '5': house(['17.1']) };
  // An Outage 18:00–19:00 every day.
  const days = { '2026-11-28': { '17.1': day('.'.repeat(36) + 'XX') }, '2026-11-29': { '17.1': day('.'.repeat(36) + 'XX') } };
  w.set('dtek', w2('2026-11-28', '08:00'), days);
  await w.app.tick(w2('2026-11-28', '10:00'));
  w.subscribe(w2('2026-11-28', '10:01'));

  w.houses.current = { '5': house(['17.1'], suspended) };
  for (let t = w2('2026-11-28', '10:05'); t <= w2('2026-11-28', '19:00'); t += 5 * MIN) await w.app.tick(t);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].text, /^🚨 <b>За вашою адресою екстрене відключення<\/b>/);
  assert.match(w.sent[0].text, /<i>Джерело: DTEK<\/i>$/);

  w.houses.current = { '5': house(['17.1']) };
  await w.app.tick(w2('2026-11-29', '10:00'));
  assert.match(w.sent[1].text, /^✅ <b>DTEK більше не показує відключення/);
  for (let t = w2('2026-11-29', '10:05'); t <= w2('2026-11-29', '17:35'); t += 5 * MIN) await w.app.tick(t);
  assert.equal(w.sent.at(-1)!.text, '🔴 О 18:00 відключення, до 19:00.\n\n<i>Джерело: DTEK</i>');
});

test('DTEK moves the house to other Groups: one message with the new Schedules, no Publication after it', async () => {
  const w = world();
  w.houses.current = { '5': house(['17.1']) };
  const days = { '2026-11-28': { '17.1': day(''), '18.1': day('XX') } };
  w.set('dtek', w2('2026-11-28', '08:00'), days);
  await w.app.tick(w2('2026-11-28', '10:00'));
  w.subscribe(w2('2026-11-28', '10:01'));
  w.houses.current = { '5': house(['17.1', '18.1']) };
  await w.app.tick(w2('2026-11-28', '10:05'));
  await w.app.tick(w2('2026-11-28', '10:10'));
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].text, /^🔄 <b>DTEK змінив черги для вашої адреси<\/b>\nБуло: 17\.1\nСтало: 17\.1, 18\.1\n\n📍 просп\. Науки, 5/);
  assert.deepEqual(w.app.subscriber(1)!.groups, ['17.1', '18.1']);
});

test('two Lines: the same Reminder once, a Reminder of one Line names it', async () => {
  const w = world();
  w.houses.current = { '5': house(['17.1', '18.1']) };
  w.set('dtek', w2('2026-11-28', '08:00'), {
    '2026-11-28': { '17.1': day('.'.repeat(20) + 'XX'), '18.1': day('.'.repeat(20) + 'XX..XX') },
  });
  await w.app.tick(w2('2026-11-28', '08:00'));
  w.subscribe(w2('2026-11-28', '08:01'));
  for (let t = w2('2026-11-28', '08:05'); t <= w2('2026-11-28', '12:00'); t += 5 * MIN) await w.app.tick(t);
  assert.deepEqual(w.sent.map((m) => m.text.replace('\n\n<i>Джерело: DTEK</i>', '')), [
    '🔴 О 10:00 відключення, до 11:00.',
    '🟢 О 11:00 має повернутися світло.',
    '<b>Лінія 2 · черга 18.1</b>\n🔴 О 12:00 відключення, до 13:00.',
  ]);
});

test('one house lookup per street per tick, and a failing lookup does not stop Reminders', async () => {
  const w = world();
  w.set('dtek', k('2026-10-17', '10:00'), { '2026-10-17': { '3.2': day('.'.repeat(34) + 'XXXX') } });
  await w.app.tick(k('2026-10-17', '16:00'));
  w.subscribe(k('2026-10-17', '16:01'), 1);
  w.subscribe(k('2026-10-17', '16:01'), 2);
  w.lookups.length = 0;
  await w.app.tick(k('2026-10-17', '16:20'));
  assert.deepEqual(w.lookups, ['просп. Науки']);
  w.houses.current = new Error('Imperva');
  await w.app.tick(k('2026-10-17', '16:31'));
  assert.equal(w.sent.length, 2);
});

test('Subscribers from before addresses are asked for one once (unless notifications are off), and get nothing else', async () => {
  const { mkdtempSync, cpSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { drizzle } = await import('drizzle-orm/node-sqlite');
  const { migrate } = await import('drizzle-orm/node-sqlite/migrator');
  const dir = mkdtempSync(join(tmpdir(), 'daiteiden-'));
  try {
    // A database as the bot left it before addresses: only the first migration, one Subscriber on Group 3.2.
    const init = '20261017094047_init';
    cpSync(new URL(`../drizzle/${init}`, import.meta.url), join(dir, 'drizzle', init), { recursive: true });
    const dbPath = join(dir, 'old.db');
    const old = drizzle(dbPath);
    migrate(old, { migrationsFolder: join(dir, 'drizzle') });
    old.$client.exec(`INSERT INTO subscriber (chat_id, grp, told, created_at) VALUES (7, '3.2', '{"2026-11-28":["on"]}', 1)`);
    // Notifications off: asked for silence, so not even this message.
    old.$client.exec(`INSERT INTO subscriber (chat_id, grp, notify, created_at) VALUES (8, '1.1', 0, 1)`);
    old.$client.close();

    const w = world(dbPath);
    assert.deepEqual(w.app.subscriber(7), { chatId: 7, address: null, groups: [], notify: true, possible: true, told: {}, outage: null });
    w.set('dtek', w2('2026-11-28', '08:00'), { '2026-11-28': { '3.2': day('.'.repeat(20) + 'XX') } });
    for (let t = w2('2026-11-28', '08:00'); t <= w2('2026-11-28', '12:00'); t += 5 * MIN) await w.app.tick(t);
    assert.deepEqual(w.sent, [{ chatId: 7, text: ADDRESS_MIGRATION_TEXT }]);
    w.app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
