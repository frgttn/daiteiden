// Ukrainian message texts (Telegram HTML).

import type { Choice } from './active-source.ts';
import { formatAddress, outageActive, type Address, type AddressOutage } from './address.ts';
import type { AddressEvent, Event } from './events.ts';
import { dueLineReminders, REMINDER_LEAD_MS, type LineReminder, type Reminder } from './reminders.ts';
import { fromKyiv, kyivDate, TIME_ZONE, toRuns, type GroupDay, type GroupDays, type Line, type PowerState, type SourceName } from './schedule.ts';

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayMonth = new Intl.DateTimeFormat('uk-UA', { timeZone: TIME_ZONE, day: 'numeric', month: 'long' });

const time = (ms: number) => clock.format(ms);

export const SOURCE_TITLE: Record<SourceName, string> = { dtek: 'DTEK', yasno: 'Yasno' };

const noon = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return fromKyiv(y, m, d, 12);
};
const nextDate = (date: string) => kyivDate(noon(date) + 24 * 3_600_000);

function dayLabel(date: string, today: string) {
  const name = dayMonth.format(noon(date));
  if (date === today) return `Сьогодні, ${name}`;
  if (date === nextDate(today)) return `Завтра, ${name}`;
  return name[0].toUpperCase() + name.slice(1);
}

export function formatDuration(ms: number) {
  const minutes = Math.round(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} год` : '', m ? `${m} хв` : ''].filter(Boolean).join(' ') || '0 хв';
}

/** "17:00–20:30" ranges of one Power State in a day. */
function ranges(slots: PowerState[], state: PowerState) {
  const at = (i: number) => (i === slots.length ? '24:00' : `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  const out: { start: number; text: string }[] = [];
  for (let i = 0; i < slots.length; i++) {
    if (slots[i] !== state) continue;
    let j = i;
    while (j < slots.length && slots[j] === state) j++;
    out.push({ start: i, text: `${at(i)}–${at(j)}` });
    i = j - 1;
  }
  return out;
}

function dayLines(day: GroupDay | undefined): string[] {
  if (day === undefined) return ['Графік ще не опубліковано.'];
  if (day === 'emergency') return ['🚨 Аварійні відключення, графік не діє.'];
  const lines = [
    ...ranges(day, 'off').map((r) => ({ start: r.start, line: `🔴 ${r.text} відключення` })),
    ...ranges(day, 'possible').map((r) => ({ start: r.start, line: `🟡 ${r.text} можливе відключення` })),
  ].sort((a, b) => a.start - b.start);
  return lines.length ? lines.map((l) => l.line) : ['Відключень не заплановано.'];
}

/** Off and Possible Off ranges on one line, for "було → стало". */
function summary(day: PowerState[]) {
  const parts = [
    ...ranges(day, 'off').map((r) => ({ start: r.start, text: r.text })),
    ...ranges(day, 'possible').map((r) => ({ start: r.start, text: `${r.text} (можливе)` })),
  ].sort((a, b) => a.start - b.start);
  return parts.length ? parts.map((p) => p.text).join(', ') : 'відключень немає';
}

const lineTitle = (lines: Line[], group: string) =>
  lines.length === 1 ? `Черга ${group}` : `Лінія ${lines.findIndex((l) => l.group === group) + 1} · черга ${group}`;

const linesTitle = (lines: Line[], groups: string[]) => groups.map((g) => lineTitle(lines, g)).join(', ');

/** "09:30, 27 листопада" */
const moment = (ms: number) => `${time(ms)}, ${dayMonth.format(ms)}`;

function lineSchedule({ group, days }: Line, lines: Line[], today: string) {
  const tomorrow = nextDate(today);
  return [
    `<b>${lineTitle(lines, group)}</b>`,
    '',
    `<b>${dayLabel(today, today)}</b>`,
    ...dayLines(days[today]),
    '',
    `<b>${dayLabel(tomorrow, today)}</b>`,
    ...dayLines(days[tomorrow]),
  ].join('\n');
}

const MULTI_LINE_NOTE = (n: number) =>
  `Ваш будинок живлять ${n} лінії, тому квартири можуть відключатися за різними графіками. DTEK не знає, яка лінія у вашій квартирі, тому показую всі.`;

/** The Address Outage as DTEK describes it. */
export function renderOutage(outage: AddressOutage) {
  const title = outage.scheduleSuspended
    ? '🚨 <b>За вашою адресою екстрене відключення</b>'
    : outage.kind === 'planned'
      ? '🔧 <b>За вашою адресою планові ремонтні роботи</b>'
      : '⚡ <b>За вашою адресою відключення</b>';
  return [
    title,
    ...(!outage.scheduleSuspended && outage.kind === 'emergency' && outage.reason ? [`Причина: ${outage.reason}`] : []),
    ...(outage.start === null ? [] : [`Почалося: ${moment(outage.start)}`]),
    ...(outage.end === null ? ['Коли повернуть світло, DTEK не вказує.'] : [`Орієнтовно повернуть: до ${moment(outage.end)}`]),
    ...(outage.scheduleSuspended ? ['Графік для вашого будинку зараз не діє, тому нагадувань за графіком не буде.'] : []),
  ].join('\n');
}

export type ScheduleExtras = { address?: Address | null; outage?: AddressOutage | null };

/** The Schedules of all Lines for today and tomorrow, optionally headed by the Address and its outage. */
export function renderSchedule(lines: Line[], now: number, extras: ScheduleExtras = {}) {
  const today = kyivDate(now);
  const head: string[] = [];
  if (extras.address) head.push(`📍 ${formatAddress(extras.address)}`);
  const outage = outageActive(extras.outage ?? null, now) ? extras.outage! : null;
  if (outage) head.push(renderOutage(outage));
  // Like DTEK's own page: a Schedule that does not apply to the house is not shown at all.
  if (outage?.scheduleSuspended) return head.join('\n\n');
  // Explained with the Address only, not in every Publication and Reminder.
  if (lines.length > 1 && extras.address) head.push(MULTI_LINE_NOTE(lines.length));
  return [...head, ...lines.map((line) => lineSchedule(line, lines, today))].join('\n\n');
}

export function renderEvent(event: Event, lines: Line[], now: number) {
  const today = kyivDate(now);
  const which = event.date === today ? 'сьогодні' : event.date === nextDate(today) ? 'завтра' : dayMonth.format(noon(event.date));
  const schedule = renderSchedule(lines, now);
  // Which Lines an event is about, when it is not about all of them.
  const forLines = (groups: string[]) => (groups.length < lines.length ? [linesTitle(lines, groups)] : []);
  switch (event.kind) {
    case 'published':
      return [`📅 <b>Опубліковано графік на ${which}</b>`, ...forLines(event.groups), '', schedule].join('\n');
    case 'emergency-started':
      return ['🚨 <b>Аварійні відключення</b>', ...forLines(event.groups), 'Плановий графік не діє. Нагадувань не буде, доки режим не скасують.'].join('\n');
    case 'emergency-ended':
      return ['✅ <b>Аварійні відключення скасовано</b>', ...forLines(event.groups), 'Графік знову діє.', '', schedule].join('\n');
    case 'changed': {
      // A Reminder that would have been due by now is already missed: warn in the change itself.
      const soon = dueLineReminders(lines, now - REMINDER_LEAD_MS, now, { possible: false })
        .filter((r) => r.reminder.kind === 'outage-starts')
        .map(({ reminder: r, groups }) => {
          const start = (r as Extract<Reminder, { kind: 'outage-starts' }>).start;
          const who = groups.length < lines.length ? ` (${linesTitle(lines, groups)})` : '';
          return `⚠️ Відключення о ${time(start)}, через ${formatDuration(start - now)}${who}.`;
        });
      const diffs = event.changes.flatMap((c) => [
        ...(lines.length > 1 ? [`<b>${lineTitle(lines, c.group)}</b>`] : []),
        `Було: ${summary(c.before)}`,
        `Стало: ${summary(c.after)}`,
      ]);
      return [`<b>Зміна графіка на ${which}</b>`, ...soon, '', ...diffs, '', schedule].join('\n');
    }
  }
}

export function renderAddressEvent(event: AddressEvent, lines: Line[], now: number) {
  switch (event.kind) {
    case 'outage-started':
      return renderOutage(event.outage);
    case 'outage-changed': {
      const { before, after } = event;
      if (before.end === after.end) return renderOutage(after);
      const until = (o: AddressOutage) => (o.end === null ? 'невідомо' : `до ${moment(o.end)}`);
      return [
        '🕒 <b>Змінився час повернення світла за вашою адресою</b>',
        `Було: ${until(before)}`,
        `Стало: ${until(after)}`,
      ].join('\n');
    }
    case 'outage-ended': {
      const text = '✅ <b>DTEK більше не показує відключення за вашою адресою</b>\nСвітло має повернутися.';
      return event.before.scheduleSuspended ? `${text} Графік знову діє.\n\n${renderSchedule(lines, now)}` : text;
    }
  }
}

export function renderGroupsChanged(before: string[], lines: Line[], address: Address, now: number) {
  return [
    '🔄 <b>DTEK змінив черги для вашої адреси</b>',
    `Було: ${before.join(', ') || 'немає'}`,
    `Стало: ${lines.map((l) => l.group).join(', ')}`,
    '',
    renderSchedule(lines, now, { address }),
  ].join('\n');
}

export function renderReminder(r: Reminder) {
  switch (r.kind) {
    case 'outage-starts':
      return r.end === null
        ? `🔴 О ${time(r.start)} відключення. Коли повернеться світло, ще невідомо.`
        : `🔴 О ${time(r.start)} відключення, до ${time(r.end)}.`;
    case 'outage-ends':
      return `🟢 О ${time(r.end)} має повернутися світло.`;
    case 'outage-ends-into-possible':
      return `🟡 О ${time(r.end)} відключення закінчується, далі можливе відключення${r.possibleUntil === null ? '' : ` до ${time(r.possibleUntil)}`}.`;
    case 'possible-starts':
      return `🟡 О ${time(r.start)} можливе відключення${r.end === null ? '' : `, до ${time(r.end)}`}.`;
  }
}

/** A Reminder for some of the Lines names them; one for every Line does not. */
export function renderLineReminder({ reminder, groups }: LineReminder, lines: Line[]) {
  const text = renderReminder(reminder);
  return groups.length < lines.length ? `<b>${linesTitle(lines, groups)}</b>\n${text}` : text;
}

function lineStatus(days: GroupDays, now: number) {
  const today = days[kyivDate(now)];
  if (today === undefined) return 'Графіка на сьогодні немає.';
  if (today === 'emergency') return '🚨 Аварійні відключення, графік не діє.';
  const runs = toRuns(days);
  const i = runs.findIndex((r) => r.start <= now && (r.end === null || now < r.end));
  const run = runs[i];
  if (run.state === 'off') {
    return run.end === null
      ? '🔴 Зараз відключення. Коли повернеться світло, ще невідомо.'
      : `🔴 Зараз відключення. Світло має повернутися о ${time(run.end)}, через ${formatDuration(run.end - now)}.`;
  }
  if (run.state === 'possible') {
    return `🟡 Зараз можливе відключення${run.end === null ? '' : `, до ${time(run.end)}`}.`;
  }
  const next = runs.slice(i + 1).find((r) => r.state === 'off');
  return next
    ? `🟢 Зараз світло має бути. Наступне відключення о ${time(next.start)}, через ${formatDuration(next.start - now)}.`
    : '🟢 Зараз світло має бути. Відключень далі в графіку немає.';
}

/** What the Schedules (and an Address Outage) say about right now. */
export function renderStatus(lines: Line[], now: number, outage: AddressOutage | null = null) {
  const parts: string[] = [];
  if (outageActive(outage, now)) {
    parts.push(renderOutage(outage));
    if (outage.scheduleSuspended) return parts.join('\n\n');
  }
  if (lines.length === 1) parts.push(lineStatus(lines[0].days, now));
  else parts.push(...lines.map((line) => `<b>${lineTitle(lines, line.group)}</b>\n${lineStatus(line.days, now)}`));
  return parts.join('\n\n');
}

/** Last line of every message: where the Schedule came from. */
export function renderSource(chosen: Choice, preferred: SourceName) {
  const source = chosen.snapshot.source;
  const line = source === preferred
    ? `<i>Джерело: ${SOURCE_TITLE[source]}</i>`
    : `<i>Джерело: ${SOURCE_TITLE[source]}, бо ${SOURCE_TITLE[preferred]} не відповідає</i>`;
  return chosen.stale ? `${line}\n⚠️ Дані можуть бути застарілими: джерела графіків зараз не відповідають.` : line;
}
