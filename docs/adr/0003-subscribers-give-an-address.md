# Subscribers give an Address, not a Group

On 27 November 2026 DTEK and Yasno moved Dnipro from 12 Groups (1.1–6.2) to 18 (1.1–18.1) and reassigned every house. DTEK's site no longer shows a household its Group: it shows "individual schedules" for an address. Under the hood these are still per-Group Schedules, so both Sources keep working, but nobody can choose their Group any more, and every old Subscriber's Group became wrong.

So a Subscriber now gives an Address (settlement, street, house, as DTEK spells them) and the bot finds its Groups with DTEK's own lookup, the AJAX call behind the address form on the shutdowns page. It runs inside the same browser page the bot already keeps open for the Schedule, so a lookup costs about 100 ms.

- **Several Lines.** Some houses are fed by two or three Lines, each with its own Group, and DTEK does not know which Line feeds which flat. Like DTEK's page, the bot shows every Line's Schedule and reminds about each; Lines with the very same Reminder share one message.
- **Address Outages.** The lookup also returns outages at that address: planned repairs, emergencies, and "emergency without the Schedule", for which DTEK hides the Schedule entirely. The bot looks up every subscribed street on every poll (one call per street), tells Subscribers when an Address Outage starts, when its restoration time moves and when DTEK stops showing it, and sends no Schedule Reminders while the Schedule is suspended (until DTEK clears it or its estimated end passes). Yasno has no such data, so this works only while DTEK answers.
- **Groups follow DTEK.** The same lookup re-reads the Address's Groups; if DTEK moves the house, the Subscriber gets one message with the new Schedules.
- **The Address is kept** for these lookups. Houses served by ЦЕК, houses switched by their housing association, and houses without Groups are not subscribed: the bot says where to look instead.
- **Old Subscribers** keep their settings but lose their Group; they get one message asking for an Address and nothing else until they give one.
