// Telegram commands and buttons on top of the App.

import { Bot, GrammyError, InlineKeyboard, type Context } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';

import { DEFAULT_CITY, formatAddress, matchHouse, searchNames, WHOLE_STREET, type Address, type House } from './address.ts';
import { BlockedError, type App } from './app.ts';
import { renderSchedule, renderStatus } from './messages.ts';
import type { Subscriber } from './store.ts';

const CEK_URL = 'https://cek.dp.ua/index.php/cpojivaham/vidkliuchennia/2-uncategorised/921-grafik-pogodinikh-vidklyuchen.html';

const OPTIONS = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } } as const;

const COMMANDS = [
  { command: 'start', description: 'Почати й вказати адресу' },
  { command: 'status', description: 'Що зараз за графіком' },
  { command: 'schedule', description: 'Графік на сьогодні й завтра' },
  { command: 'settings', description: 'Адреса й сповіщення' },
];

// Shown in an empty chat before "Start" (up to 512 characters).
const DESCRIPTION = [
  'Повідомляю про відключення світла в Дніпрі та області за даними DTEK для вашої адреси.',
  '',
  '• Коли опублікують графік на завтра',
  '• Коли графік зміниться, навіть уночі, з порівнянням «було → стало»',
  '• За 30 хвилин до відключення та до повернення світла',
  '• Про екстрені й аварійні відключення саме за вашою адресою',
  '',
  'Вкажіть вулицю й будинок, і я писатиму лише тоді, коли це важливо.',
].join('\n');

// Profile and link previews (up to 120 characters).
const SHORT_DESCRIPTION = 'Відключення світла в Дніпрі за вашою адресою: графік, зміни й нагадування за 30 хвилин.';

// Shown only in the Admin's chat.
const ADMIN_COMMANDS = [
  ...COMMANDS,
  { command: 'admin', description: 'Стан джерел і кількість підписників' },
];

const NOT_READY = 'Дані DTEK ще не завантажилися. Спробуйте за кілька хвилин.';
const DTEK_DOWN = 'Не вдалося отримати дані з сайту DTEK. Спробуйте за кілька хвилин.';

export type BotDeps = {
  token: string;
  app: App;
  adminChatId: number;
};

/** Where a chat is in finding its Address; options back the buttons of the last question. */
type Flow =
  | { id: number; step: 'city'; options: string[] }
  | { id: number; step: 'street'; city: string; options: string[] }
  | { id: number; step: 'house'; city: string; street: string; houses: Record<string, House>; options: string[] };

export function createBot({ token, app, adminChatId }: BotDeps) {
  const bot = new Bot(token);
  bot.api.config.use(autoRetry());

  const flows = new Map<number, Flow>();
  let nextFlowId = 1;

  const pickKeyboard = (flow: Flow, perRow: number) => {
    const keyboard = new InlineKeyboard();
    flow.options.forEach((option, i) => {
      keyboard.text(option === WHOLE_STREET ? 'Весь населений пункт' : option, `pick:${flow.id}:${i}`);
      if (i % perRow === perRow - 1) keyboard.row();
    });
    return keyboard;
  };

  const settingsKeyboard = (s: Subscriber) => new InlineKeyboard()
    .text(s.address ? `Адреса: ${formatAddress(s.address)} · змінити` : 'Вказати адресу', 'settings:address').row()
    .text(`Сповіщення: ${s.notify ? 'увімкнено' : 'вимкнено'}`, 'settings:notify').row()
    .text(`Можливі відключення: ${s.possible ? 'нагадувати' : 'не нагадувати'}`, 'settings:possible');

  async function askStreet(ctx: Context, city: string) {
    const streets = app.streets();
    if (!streets) return ctx.reply(NOT_READY);
    const list = streets[city] ?? [];
    // A settlement without streets: straight to its houses.
    if (list.length <= 1 && !list[0]) return chooseStreet(ctx, city, '');
    flows.set(ctx.chat!.id, { id: nextFlowId++, step: 'street', city, options: [] });
    const where = city === DEFAULT_CITY ? 'в Дніпрі' : `(${city})`;
    return ctx.reply(`Напишіть назву вулиці ${where}, наприклад «Науки» або «Яворницького».`, {
      reply_markup: new InlineKeyboard().text(city === DEFAULT_CITY ? 'Інший населений пункт' : 'Обрати інший населений пункт', 'address:city'),
    });
  }

  async function askCity(ctx: Context) {
    flows.set(ctx.chat!.id, { id: nextFlowId++, step: 'city', options: [] });
    return ctx.reply('Напишіть назву населеного пункту, наприклад «Підгородне».');
  }

  async function chooseStreet(ctx: Context, city: string, street: string) {
    let houses: Record<string, House>;
    try {
      houses = await app.houses(city, street);
    } catch (error) {
      console.error('House lookup failed:', error);
      return ctx.reply(DTEK_DOWN);
    }
    const numbers = Object.keys(houses);
    if (!numbers.length) {
      flows.delete(ctx.chat!.id);
      return ctx.reply('DTEK не має даних про будинки за цією адресою. Спробуйте іншу вулицю: /start');
    }
    if (numbers.length === 1 && numbers[0] === WHOLE_STREET) return finish(ctx, { city, street, house: WHOLE_STREET }, houses[WHOLE_STREET]);
    flows.set(ctx.chat!.id, { id: nextFlowId++, step: 'house', city, street, houses, options: [] });
    return ctx.reply(`Номер будинку${street ? ` (${street})` : ''}:`);
  }

  async function finish(ctx: Context, address: Address, house: House) {
    flows.delete(ctx.chat!.id);
    const where = formatAddress(address);
    if (house.cek) {
      return ctx.reply(
        `📍 ${where}\n\nЦей будинок обслуговує не DTEK, а ЦЕК (Центральна енергетична компанія), тож я не маю його графіка. Перевірте його <a href="${CEK_URL}">на сайті ЦЕК</a> за номером черги біля вашої адреси.`,
        OPTIONS,
      );
    }
    if (house.osbb) {
      return ctx.reply(`📍 ${where}\n\nDTEK пише, що графік відключень для цього будинку визначає ОСББ, ЖЕК або керуюча компанія. Зверніться до них.`, OPTIONS);
    }
    if (!house.groups.length) {
      return ctx.reply(`📍 ${where}\n\nDTEK не має графіка для цього будинку. Якщо світла немає, імовірно, це аварія; DTEK радить перевірити ще раз через 15 хвилин.`, OPTIONS);
    }
    const now = Date.now();
    app.subscribe(ctx.chat!.id, address, house, now);
    const subscriber = app.subscriber(ctx.chat!.id)!;
    const schedule = app.schedule(subscriber, now);
    const body = schedule
      ? renderSchedule(schedule.lines, now, { address, outage: house.outage }) + schedule.note
      : `📍 ${where}\n\nГрафіків поки немає: джерела ще не відповіли. Я напишу, щойно вони з'являться.`;
    return ctx.reply(`Збережено. Змінити адресу можна в /settings.\n\n${body}`, OPTIONS);
  }

  /** Answers what the chat typed for the current step of finding an Address. */
  async function onAddressText(ctx: Context, flow: Flow, text: string) {
    const streets = app.streets();
    if (!streets) return ctx.reply(NOT_READY);
    switch (flow.step) {
      case 'city': {
        const found = searchNames(Object.keys(streets), text);
        if (!found.length) return ctx.reply('Не знайшов такого населеного пункту серед тих, що обслуговує DTEK. Спробуйте написати інакше.');
        if (found.length === 1) return askStreet(ctx, found[0]);
        flow.options = found;
        return ctx.reply('Оберіть населений пункт:', { reply_markup: pickKeyboard(flow, 1) });
      }
      case 'street': {
        const found = searchNames(streets[flow.city] ?? [], text);
        if (!found.length) return ctx.reply('Не знайшов такої вулиці. Спробуйте лише головне слово назви, наприклад «Науки».');
        if (found.length === 1) return chooseStreet(ctx, flow.city, found[0]);
        flow.options = found;
        return ctx.reply('Оберіть вулицю:', { reply_markup: pickKeyboard(flow, 1) });
      }
      case 'house': {
        const { exact, candidates } = matchHouse(Object.keys(flow.houses), text);
        const address = { city: flow.city, street: flow.street };
        if (exact) return finish(ctx, { ...address, house: exact }, flow.houses[exact]);
        if (!candidates.length) return ctx.reply(`Будинку «${text}» немає в даних DTEK для цієї вулиці. Перевірте номер і напишіть ще раз.`);
        flow.options = candidates.slice(0, 24);
        return ctx.reply('Оберіть будинок:', { reply_markup: pickKeyboard(flow, 4) });
      }
    }
  }

  /** Runs `then` for a Subscriber with an Address, or asks for one first. */
  const withSubscriber = (then: (ctx: Context, subscriber: Subscriber) => Promise<unknown>) => async (ctx: Context) => {
    const subscriber = app.subscriber(ctx.chat!.id);
    if (!subscriber?.address) return ctx.reply('Спершу вкажіть свою адресу: /start');
    return then(ctx, subscriber);
  };

  bot.command('start', async (ctx) => {
    await ctx.reply(
      [
        'Вітаю! Я повідомлю, коли за даними DTEK за вашою адресою вимикатимуть і вмикатимуть світло:',
        '• коли опублікують графік на завтра,',
        '• коли графік зміниться, навіть уночі,',
        '• за 30 хвилин до відключення та до повернення світла,',
        '• про екстрені й аварійні відключення вашого будинку.',
      ].join('\n'),
    );
    return askStreet(ctx, DEFAULT_CITY);
  });

  bot.command('status', withSubscriber((ctx, subscriber) => {
    const now = Date.now();
    const schedule = app.schedule(subscriber, now);
    if (!schedule) return ctx.reply('Графіків поки немає: джерела ще не відповіли. Спробуйте за кілька хвилин.');
    return ctx.reply(renderStatus(schedule.lines, now, subscriber.outage) + schedule.note, OPTIONS);
  }));

  bot.command('schedule', withSubscriber((ctx, subscriber) => {
    const now = Date.now();
    const schedule = app.schedule(subscriber, now);
    if (!schedule) return ctx.reply('Графіків поки немає: джерела ще не відповіли. Спробуйте за кілька хвилин.');
    const body = renderSchedule(schedule.lines, now, { address: subscriber.address, outage: subscriber.outage });
    return ctx.reply(body + schedule.note, OPTIONS);
  }));

  bot.command('settings', (ctx) => {
    const subscriber = app.subscriber(ctx.chat.id);
    if (!subscriber) return ctx.reply('Спершу вкажіть свою адресу: /start');
    return ctx.reply('Налаштування:', { reply_markup: settingsKeyboard(subscriber) });
  });

  bot.callbackQuery('settings:address', async (ctx) => {
    await ctx.answerCallbackQuery();
    return askStreet(ctx, app.subscriber(ctx.chat!.id)?.address?.city ?? DEFAULT_CITY);
  });

  bot.callbackQuery('address:city', async (ctx) => {
    await ctx.answerCallbackQuery();
    return askCity(ctx);
  });

  bot.callbackQuery(/^pick:(\d+):(\d+)$/, async (ctx) => {
    const flow = flows.get(ctx.chat!.id);
    const option = flow?.id === Number(ctx.match[1]) ? flow.options[Number(ctx.match[2])] : undefined;
    if (!flow || option === undefined) return ctx.answerCallbackQuery('Ця кнопка вже не діє. Почніть знову: /start');
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(`✓ ${option === WHOLE_STREET ? 'Весь населений пункт' : option}`).catch(() => {});
    switch (flow.step) {
      case 'city': return askStreet(ctx, option);
      case 'street': return chooseStreet(ctx, flow.city, option);
      case 'house': return finish(ctx, { city: flow.city, street: flow.street, house: option }, flow.houses[option]);
    }
  });

  bot.callbackQuery(/^settings:(notify|possible)$/, async (ctx) => {
    const chatId = ctx.chat!.id;
    const subscriber = app.subscriber(chatId);
    if (!subscriber) return ctx.answerCallbackQuery('Спершу вкажіть адресу: /start');
    if (ctx.match[1] === 'notify') app.setNotify(chatId, !subscriber.notify, Date.now());
    else app.setPossible(chatId, !subscriber.possible);
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: settingsKeyboard(app.subscriber(chatId)!) });
  });

  const adminKeyboard = () => {
    const mark = (source: 'dtek' | 'yasno') => (app.preference() === source ? '✓ ' : '');
    return new InlineKeyboard()
      .text(`${mark('dtek')}Пріоритет DTEK`, 'admin:prefer:dtek')
      .text(`${mark('yasno')}Пріоритет Yasno`, 'admin:prefer:yasno');
  };

  bot.command('admin', (ctx) => {
    if (ctx.chat.id !== adminChatId) return;
    return ctx.reply(app.adminStatus(Date.now()), { reply_markup: adminKeyboard() });
  });

  bot.callbackQuery(/^admin:prefer:(dtek|yasno)$/, async (ctx) => {
    if (ctx.chat?.id !== adminChatId) return ctx.answerCallbackQuery();
    const source = ctx.match[1] as 'dtek' | 'yasno';
    if (app.preference() === source) return ctx.answerCallbackQuery('Вже обрано');
    app.setPreference(source);
    await ctx.answerCallbackQuery(`Пріоритет: ${source === 'dtek' ? 'DTEK' : 'Yasno'}`);
    await ctx.editMessageText(app.adminStatus(Date.now()), { reply_markup: adminKeyboard() });
  });

  // Buttons from older messages, e.g. the Group buttons from before addresses.
  bot.on('callback_query:data', (ctx) => ctx.answerCallbackQuery('Ця кнопка вже не діє. Натисніть /start'));

  // Free text is an answer while finding an Address; anything else gets a hint.
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return;
    const flow = flows.get(ctx.chat.id);
    if (!flow) return ctx.reply('Щоб вказати чи змінити адресу, натисніть /start.');
    return onAddressText(ctx, flow, text);
  });

  bot.catch((error) => console.error('Bot error:', error.error));

  return {
    bot,
    async start() {
      await bot.api.setMyCommands(COMMANDS);
      await bot.api.setMyCommands(ADMIN_COMMANDS, { scope: { type: 'chat', chat_id: adminChatId } });
      await bot.api.setMyDescription(DESCRIPTION);
      await bot.api.setMyShortDescription(SHORT_DESCRIPTION);
      void bot.start({ drop_pending_updates: true });
    },
    async send(chatId: number, text: string) {
      try {
        await bot.api.sendMessage(chatId, text, OPTIONS);
      } catch (error) {
        // 403: the user blocked the bot or deleted the chat.
        if (error instanceof GrammyError && error.error_code === 403) throw new BlockedError(error.description);
        throw error;
      }
    },
  };
}
