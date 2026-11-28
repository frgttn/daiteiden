# Daiteiden

Telegram bot that tells people in Dnipro when their power is planned to go off and come back, based on the published outage schedules.

## Schedule

**Group**:
One of the numbered outage groups (1.1 … 18.1 since 27 November 2026) an Address belongs to; every Schedule is per Group. Households no longer know their Group: DTEK assigns it by Address. UI: «черга».
_Avoid_: queue, outrage group

**Address**:
A settlement, street and house number exactly as DTEK spells them; the bot looks up its Groups and Address Outages with DTEK. UI: «адреса».
_Avoid_: location

**Line**:
One of several Groups of one Address: some houses are fed by two or three power lines, and DTEK does not know which one feeds which flat, so every Line's Schedule applies. UI: «лінія».
_Avoid_: subgroup, feeder

**Address Outage**:
An outage at one Address that DTEK reports outside the Schedule: planned repairs or an emergency, with a start and an estimated restoration. During an emergency "without the Schedule" the Schedule does not apply to that Address.
_Avoid_: house outage, accident

**Schedule**:
The planned Power State of one Group for one calendar day (Europe/Kyiv), as published by a Source. UI: «графік».
_Avoid_: outrage, feed, timetable

**Slot**:
A 30-minute period of a Schedule with a single Power State.
_Avoid_: hour, interval

**Power State**:
What the Schedule promises for a Slot: On, Off, or Possible Off.
_Avoid_: status, light, unknown

**Possible Off**:
A Power State where an outage may or may not happen; always shown separately from Off. UI: «можливе відключення».
_Avoid_: maybe, probable outage

**Outage**:
A continuous run of Off Slots in one Group; it has a start and an end (restoration).
_Avoid_: outrage, shutdown, blackout

**Emergency Mode**:
A day when the grid operator declares emergency shutdowns for a whole Group and the Schedule does not apply. UI: «аварійні відключення».
_Avoid_: emergency outage, chaos mode

## Sources

**Source**:
A provider of Schedules for a region's grid operator.
_Avoid_: API, provider

**DTEK**:
The grid operator's own website, which publishes changes first, including at night. The default Preferred Source, and the only one that knows Addresses and Address Outages.

**Yasno**:
The supplier's public API, which lags DTEK and sometimes misses night changes.

**Preferred Source**:
The Source the Admin chose to trust first, for all Subscribers; the other one is the fallback.
_Avoid_: primary source, priority

**Active Source**:
The Source whose Schedules the bot currently trusts: the Preferred Source while it is fresh, otherwise the other one if it has newer data.

**Stale Schedule**:
The last Schedule of a Source that is no longer fresh, kept because the other Source has nothing newer; shown with a warning.

## Notifications

**Subscriber**:
A Telegram user who has given exactly one Address, and so follows its Groups (one per Line).
_Avoid_: user, account, client

**Admin**:
The bot's operator, who receives alerts about Sources and chooses the Preferred Source.

**Publication**:
The moment a Schedule for tomorrow first appears.

**Schedule Change**:
A difference in the Power States of any of a Subscriber's Groups compared with the last Schedule they were told about.
_Avoid_: update

**Reminder**:
A message sent 30 minutes before an Outage starts (naming its end) or ends, or before a Possible Off period. An end Reminder exists only for Outages longer than 30 minutes, and an Outage followed directly by Possible Off has no end Reminder.
_Avoid_: hourly broadcast, notification
