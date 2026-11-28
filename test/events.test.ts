import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { AddressOutage } from '../src/address.ts';
import { detectAddressEvent, detectEvents } from '../src/events.ts';
import type { GroupDays, PowerState } from '../src/schedule.ts';

// Build a day from a drawing: "." on, "X" off, "?" possible off; padded with "." to 48 Slots.
const day = (drawing: string): PowerState[] =>
  drawing.padEnd(48, '.').split('').map((c) => ({ '.': 'on', X: 'off', '?': 'possible' })[c] as PowerState);

const at = (iso: string) => Date.parse(iso);
const noon17 = at('2026-10-17T09:00:00Z'); // 12:00 Kyiv, Slot 24

/** One Line, Group 15.1. */
const one = (told: GroupDays, current: GroupDays) => detectEvents({ '15.1': told }, [{ group: '15.1', days: current }], noon17);

test('tomorrow appearing for the first time is a Publication', () => {
  assert.deepEqual(one({ '2026-10-17': day('') }, { '2026-10-17': day(''), '2026-10-18': day('XXXX') }), [
    { kind: 'published', date: '2026-10-18', groups: ['15.1'] },
  ]);
});

test('a later Slot today changing is a Schedule Change with before and after', () => {
  const before = day('');
  const after = day('.'.repeat(34) + 'XXXX');
  assert.deepEqual(one({ '2026-10-17': before }, { '2026-10-17': after }), [
    { kind: 'changed', date: '2026-10-17', changes: [{ group: '15.1', before, after }] },
  ]);
});

test('a change in the current Slot counts', () => {
  assert.equal(one({ '2026-10-17': day('') }, { '2026-10-17': day('.'.repeat(24) + 'X') }).length, 1);
});

test('a change only in Slots that are already over is not a Schedule Change', () => {
  assert.deepEqual(one({ '2026-10-17': day('') }, { '2026-10-17': day('XXXX') }), []);
});

test('the same Schedule again is nothing', () => {
  assert.deepEqual(one({ '2026-10-17': day('XX') }, { '2026-10-17': day('XX') }), []);
});

test('yesterday dropping out of the Source is nothing', () => {
  assert.deepEqual(one({ '2026-10-16': day('XX'), '2026-10-17': day('') }, { '2026-10-17': day('') }), []);
});

test('Emergency Mode starting and ending', () => {
  assert.deepEqual(one({ '2026-10-17': day('') }, { '2026-10-17': 'emergency' }), [
    { kind: 'emergency-started', date: '2026-10-17', groups: ['15.1'] },
  ]);
  assert.deepEqual(one({ '2026-10-17': 'emergency' }, { '2026-10-17': day('') }), [
    { kind: 'emergency-ended', date: '2026-10-17', groups: ['15.1'] },
  ]);
});

test('two Lines: one Publication for both, one Schedule Change listing each Line that changed', () => {
  const told = { '17.1': { '2026-10-17': day('') }, '18.1': { '2026-10-17': day('') } };
  const changed = day('.'.repeat(34) + 'XX');
  const events = detectEvents(told, [
    { group: '17.1', days: { '2026-10-17': changed, '2026-10-18': day('XX') } },
    { group: '18.1', days: { '2026-10-17': day(''), '2026-10-18': day('') } },
  ], noon17);
  assert.deepEqual(events, [
    { kind: 'changed', date: '2026-10-17', changes: [{ group: '17.1', before: day(''), after: changed }] },
    { kind: 'published', date: '2026-10-18', groups: ['17.1', '18.1'] },
  ]);
});

const outage = (over: Partial<AddressOutage> = {}): AddressOutage => ({
  kind: 'emergency', reason: 'Аварійні ремонтні роботи', start: at('2026-11-27T07:30:00Z'), end: at('2026-11-28T23:29:00Z'),
  scheduleSuspended: false, ...over,
});

test('Address Outage: start, moved restoration, a new reason, end, and nothing new', () => {
  assert.deepEqual(detectAddressEvent(null, outage()), { kind: 'outage-started', outage: outage() });
  const later = outage({ end: at('2026-11-29T02:00:00Z') });
  assert.deepEqual(detectAddressEvent(outage(), later), { kind: 'outage-changed', before: outage(), after: later });
  const other = outage({ reason: 'Екстренні відключення', scheduleSuspended: true });
  assert.deepEqual(detectAddressEvent(outage(), other), { kind: 'outage-started', outage: other });
  assert.deepEqual(detectAddressEvent(outage(), null), { kind: 'outage-ended', before: outage() });
  assert.equal(detectAddressEvent(outage(), outage()), null);
  assert.equal(detectAddressEvent(null, null), null);
});
