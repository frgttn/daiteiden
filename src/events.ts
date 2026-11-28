// What happened since the Subscriber was last told: to the Schedules of their Lines, and at their Address.

import { sameOutage, type AddressOutage } from './address.ts';
import { kyivDate, slotIndex, type Line, type PowerState, type Told } from './schedule.ts';

/** One Group's change of one day. */
export type Change = { group: string; before: PowerState[]; after: PowerState[] };

/** Events of one day; `groups` are the Lines it happened to, in the Subscriber's order. */
export type Event =
  | { kind: 'published'; date: string; groups: string[] }
  | { kind: 'changed'; date: string; changes: Change[] }
  | { kind: 'emergency-started'; date: string; groups: string[] }
  | { kind: 'emergency-ended'; date: string; groups: string[] };

export function detectEvents(told: Told, lines: Line[], now: number): Event[] {
  const today = kyivDate(now);
  const byKey = new Map<string, Event>();
  const add = (kind: Exclude<Event['kind'], 'changed'>, date: string, group: string) => {
    const key = `${date} ${kind}`;
    const event = byKey.get(key) as Extract<Event, { groups: string[] }> | undefined;
    if (event) event.groups.push(group);
    else byKey.set(key, { kind, date, groups: [group] });
  };
  for (const { group, days } of lines) {
    const toldDays = told[group] ?? {};
    for (const date of Object.keys(days)) {
      if (date < today) continue;
      const before = toldDays[date];
      const after = days[date];
      if (before === undefined) {
        add(after === 'emergency' ? 'emergency-started' : 'published', date, group);
      } else if (after === 'emergency') {
        if (before !== 'emergency') add('emergency-started', date, group);
      } else if (before === 'emergency') {
        add('emergency-ended', date, group);
      } else {
        // Slots that are already over do not matter to anyone.
        const from = date === today ? slotIndex(now) : 0;
        if (after.some((state, i) => i >= from && state !== before[i])) {
          const key = `${date} changed`;
          const event = byKey.get(key) as Extract<Event, { kind: 'changed' }> | undefined;
          if (event) event.changes.push({ group, before, after });
          else byKey.set(key, { kind: 'changed', date, changes: [{ group, before, after }] });
        }
      }
    }
  }
  const order: Event['kind'][] = ['emergency-started', 'emergency-ended', 'published', 'changed'];
  return [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date) || order.indexOf(a.kind) - order.indexOf(b.kind));
}

export type AddressEvent =
  | { kind: 'outage-started'; outage: AddressOutage }
  | { kind: 'outage-changed'; before: AddressOutage; after: AddressOutage }
  | { kind: 'outage-ended'; before: AddressOutage };

/** Compares the Address Outage the Subscriber knows about with the one DTEK reports now. */
export function detectAddressEvent(told: AddressOutage | null, current: AddressOutage | null): AddressEvent | null {
  if (sameOutage(told, current)) return null;
  if (!told) return { kind: 'outage-started', outage: current! };
  if (!current) return { kind: 'outage-ended', before: told };
  // A new reason is a new outage; a moved restoration time is the same one.
  if (told.reason !== current.reason) return { kind: 'outage-started', outage: current };
  return { kind: 'outage-changed', before: told, after: current };
}
