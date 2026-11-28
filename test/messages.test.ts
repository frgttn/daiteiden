import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { AddressOutage } from '../src/address.ts';
import {
  renderAddressEvent, renderEvent, renderLineReminder, renderReminder, renderSchedule, renderSource, renderStatus,
} from '../src/messages.ts';
import type { GroupDays, Line, PowerState, Snapshot, SourceName } from '../src/schedule.ts';

const day = (drawing: string): PowerState[] =>
  drawing.padEnd(48, '.').split('').map((c) => ({ '.': 'on', X: 'off', '?': 'possible' })[c] as PowerState);
const k = (date: string, time: string) => Date.parse(`${date}T${time}:00+03:00`);
// Winter: Kyiv is UTC+2.
const w = (date: string, time: string) => Date.parse(`${date}T${time}:00+02:00`);
const only = (group: string, days: GroupDays): Line[] => [{ group, days }];

test('schedule for today and tomorrow, tomorrow not published yet', () => {
  const days = { '2026-10-17': day('.'.repeat(34) + 'X'.repeat(7) + '..??') };
  assert.equal(renderSchedule(only('3.2', days), k('2026-10-17', '12:00')), [
    '<b>Черга 3.2</b>',
    '',
    '<b>Сьогодні, 17 жовтня</b>',
    '🔴 17:00–20:30 відключення',
    '🟡 21:30–22:30 можливе відключення',
    '',
    '<b>Завтра, 18 жовтня</b>',
    'Графік ще не опубліковано.',
  ].join('\n'));
});

test('schedule days without outages and in Emergency Mode', () => {
  const days = { '2026-10-17': day(''), '2026-10-18': 'emergency' as const };
  assert.equal(renderSchedule(only('1.1', days), k('2026-10-17', '12:00')), [
    '<b>Черга 1.1</b>',
    '',
    '<b>Сьогодні, 17 жовтня</b>',
    'Відключень не заплановано.',
    '',
    '<b>Завтра, 18 жовтня</b>',
    '🚨 Аварійні відключення, графік не діє.',
  ].join('\n'));
});

test('a Schedule Change shows before and after, and warns about an Outage within 30 minutes', () => {
  const before = day('');
  const after = day('.'.repeat(28) + 'XXXX');
  const now = k('2026-10-17', '13:50');
  assert.equal(renderEvent({ kind: 'changed', date: '2026-10-17', changes: [{ group: '3.2', before, after }] }, only('3.2', { '2026-10-17': after }), now), [
    '<b>Зміна графіка на сьогодні</b>',
    '⚠️ Відключення о 14:00, через 10 хв.',
    '',
    'Було: відключень немає',
    'Стало: 14:00–16:00',
    '',
    '<b>Черга 3.2</b>',
    '',
    '<b>Сьогодні, 17 жовтня</b>',
    '🔴 14:00–16:00 відключення',
    '',
    '<b>Завтра, 18 жовтня</b>',
    'Графік ще не опубліковано.',
  ].join('\n'));
});

test('Reminder texts', () => {
  assert.equal(
    renderReminder({ kind: 'outage-starts', at: 0, start: k('2026-10-17', '17:00'), end: k('2026-10-17', '20:30') }),
    '🔴 О 17:00 відключення, до 20:30.',
  );
  assert.equal(
    renderReminder({ kind: 'outage-starts', at: 0, start: k('2026-10-17', '22:00'), end: null }),
    '🔴 О 22:00 відключення. Коли повернеться світло, ще невідомо.',
  );
  assert.equal(renderReminder({ kind: 'outage-ends', at: 0, end: k('2026-10-17', '20:30') }), '🟢 О 20:30 має повернутися світло.');
  assert.equal(
    renderReminder({ kind: 'outage-ends-into-possible', at: 0, end: k('2026-10-17', '18:00'), possibleUntil: k('2026-10-17', '19:00') }),
    '🟡 О 18:00 відключення закінчується, далі можливе відключення до 19:00.',
  );
  assert.equal(
    renderReminder({ kind: 'possible-starts', at: 0, start: k('2026-10-17', '10:00'), end: k('2026-10-17', '11:00') }),
    '🟡 О 10:00 можливе відключення, до 11:00.',
  );
});

test('status now: during an Outage and with power', () => {
  const days = { '2026-10-17': day('.'.repeat(34) + 'X'.repeat(7)) };
  const lines = only('3.2', days);
  assert.equal(renderStatus(lines, k('2026-10-17', '18:15')), '🔴 Зараз відключення. Світло має повернутися о 20:30, через 2 год 15 хв.');
  assert.equal(renderStatus(lines, k('2026-10-17', '12:00')), '🟢 Зараз світло має бути. Наступне відключення о 17:00, через 5 год.');
  assert.equal(renderStatus(lines, k('2026-10-17', '21:00')), '🟢 Зараз світло має бути. Відключень далі в графіку немає.');
  assert.equal(renderStatus(only('3.2', {}), k('2026-10-17', '21:00')), 'Графіка на сьогодні немає.');
});

const snap = (source: SourceName): Snapshot => ({ source, updatedAt: 0, days: {} });

test('source line: the preferred Source, the other one as a fallback, and a Stale Schedule', () => {
  assert.equal(renderSource({ snapshot: snap('dtek'), stale: false }, 'dtek'), '<i>Джерело: DTEK</i>');
  assert.equal(renderSource({ snapshot: snap('yasno'), stale: false }, 'yasno'), '<i>Джерело: Yasno</i>');
  assert.equal(renderSource({ snapshot: snap('yasno'), stale: false }, 'dtek'), '<i>Джерело: Yasno, бо DTEK не відповідає</i>');
  assert.equal(
    renderSource({ snapshot: snap('dtek'), stale: true }, 'dtek'),
    '<i>Джерело: DTEK</i>\n⚠️ Дані можуть бути застарілими: джерела графіків зараз не відповідають.',
  );
});

const two: Line[] = [
  { group: '17.1', days: { '2026-11-28': day('.'.repeat(14) + 'XXXXXXX') } },
  { group: '18.1', days: { '2026-11-28': day('XX') } },
];

test('two Lines: the schedule explains why and shows both, headed by the Address', () => {
  assert.equal(renderSchedule(two, w('2026-11-28', '06:00'), { address: { city: 'м. Дніпро', street: 'просп. Науки', house: '8' } }), [
    '📍 просп. Науки, 8',
    '',
    'Ваш будинок живлять 2 лінії, тому квартири можуть відключатися за різними графіками. DTEK не знає, яка лінія у вашій квартирі, тому показую всі.',
    '',
    '<b>Лінія 1 · черга 17.1</b>',
    '',
    '<b>Сьогодні, 28 листопада</b>',
    '🔴 07:00–10:30 відключення',
    '',
    '<b>Завтра, 29 листопада</b>',
    'Графік ще не опубліковано.',
    '',
    '<b>Лінія 2 · черга 18.1</b>',
    '',
    '<b>Сьогодні, 28 листопада</b>',
    '🔴 00:00–01:00 відключення',
    '',
    '<b>Завтра, 29 листопада</b>',
    'Графік ще не опубліковано.',
  ].join('\n'));
});

test('two Lines: a Reminder for one Line names it, a Reminder for both does not', () => {
  const reminder = { kind: 'outage-starts', at: 0, start: w('2026-11-28', '07:00'), end: w('2026-11-28', '10:30') } as const;
  assert.equal(renderLineReminder({ reminder, groups: ['17.1'] }, two), '<b>Лінія 1 · черга 17.1</b>\n🔴 О 07:00 відключення, до 10:30.');
  assert.equal(renderLineReminder({ reminder, groups: ['17.1', '18.1'] }, two), '🔴 О 07:00 відключення, до 10:30.');
});

test('two Lines: status for each', () => {
  assert.equal(renderStatus(two, w('2026-11-28', '08:00')), [
    '<b>Лінія 1 · черга 17.1</b>',
    '🔴 Зараз відключення. Світло має повернутися о 10:30, через 2 год 30 хв.',
    '',
    '<b>Лінія 2 · черга 18.1</b>',
    '🟢 Зараз світло має бути. Відключень далі в графіку немає.',
  ].join('\n'));
});

const emergency: AddressOutage = {
  kind: 'emergency',
  reason: 'Екстренні відключення (Аварійне без застосування графіку погодинних відключень)',
  start: w('2026-11-27', '09:30'),
  end: w('2026-11-29', '01:29'),
  scheduleSuspended: true,
};

test('an emergency outage at the Address hides the Schedule, like DTEK does', () => {
  const text = [
    '🚨 <b>За вашою адресою екстрене відключення</b>',
    'Почалося: 09:30, 27 листопада',
    'Орієнтовно повернуть: до 01:29, 29 листопада',
    'Графік для вашого будинку зараз не діє, тому нагадувань за графіком не буде.',
  ].join('\n');
  const now = w('2026-11-28', '23:00');
  assert.equal(renderSchedule(two, now, { address: { city: 'м. Дніпро', street: 'просп. Науки', house: '5' }, outage: emergency }), `📍 просп. Науки, 5\n\n${text}`);
  assert.equal(renderStatus(two, now, emergency), text);
  // Past its estimated end it is no longer shown as going on.
  assert.match(renderStatus(two, w('2026-11-29', '02:00'), emergency), /^<b>Лінія 1/);
});

test('Address Outage events: other reasons, moved restoration, end', () => {
  const repairs: AddressOutage = { ...emergency, reason: 'Аварійні ремонтні роботи', scheduleSuspended: false, end: null };
  assert.equal(renderAddressEvent({ kind: 'outage-started', outage: repairs }, two, w('2026-11-28', '12:00')), [
    '⚡ <b>За вашою адресою відключення</b>',
    'Причина: Аварійні ремонтні роботи',
    'Почалося: 09:30, 27 листопада',
    'Коли повернуть світло, DTEK не вказує.',
  ].join('\n'));
  const later = { ...emergency, end: w('2026-11-29', '05:00') };
  assert.equal(renderAddressEvent({ kind: 'outage-changed', before: emergency, after: later }, two, w('2026-11-28', '12:00')), [
    '🕒 <b>Змінився час повернення світла за вашою адресою</b>',
    'Було: до 01:29, 29 листопада',
    'Стало: до 05:00, 29 листопада',
  ].join('\n'));
  const ended = renderAddressEvent({ kind: 'outage-ended', before: emergency }, two, w('2026-11-28', '12:00'));
  assert.match(ended, /^✅ <b>DTEK більше не показує відключення за вашою адресою<\/b>\nСвітло має повернутися\. Графік знову діє\.\n\n<b>Лінія 1/);
});
