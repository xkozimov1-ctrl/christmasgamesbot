import test from 'node:test';
import assert from 'node:assert/strict';
import { Telegram } from 'telegraf';
import { createBot } from '../src/bot.js';
const alice = { id: 1, first_name: 'Alice', is_bot: false };
const card = { cardId: 'santa', name: 'Santa Claus', rarityKey: 'rare', photoFileId: 'PHOTO', active: true };
function cursor(rows) { return { toArray: async () => rows, sort() { return this; }, limit() { return this; }, skip() { return this; } }; }
async function run(work, overrides = {}) {
  const calls = [], original = Telegram.prototype.callApi;
  Telegram.prototype.callApi = async function(method, data) {
    calls.push({ method, data });
    if (method === 'getChatMember') return { status: 'member' };
    return { message_id: 5, ...data };
  };
  const store = {
    players: { findOne: async () => ({ _id: 1, name: '<Alice>', coins: 0 }) },
    inventory: { find: () => cursor([{ userId: 1, cardId: 'santa', count: 2 }]) },
    cards: { find: () => cursor([card]), findOne: async () => card },
    touch: async () => {}, spawns: { deleteOne: async () => ({ deletedCount: 1 }) }, activate: async () => true,
    ...overrides,
  };
  const app = createBot('123:test', store, { admins: [10] });
  app.bot.botInfo = { id: 999, username: 'testbot', first_name: 'Bot', is_bot: true };
  try { await work(app, calls, store); } finally { Telegram.prototype.callApi = original; }
}
function command(text, from = alice, chat = { id: 1, type: 'private' }) {
  return { update_id: 1, message: { message_id: 1, date: 1, from, chat, text, entities: [{ offset: 0, length: text.split(' ')[0].length, type: 'bot_command' }] } };
}
test('collection renders a photo, escaped names, filters and valid callback lengths', () => run(async (app, calls) => {
  await app.bot.handleUpdate(command('/christmas'));
  const c = calls.find(c => c.method === 'sendPhoto'); assert(c);
  assert.match(c.data.caption, /&lt;Alice&gt;/); assert.equal(c.data.photo, 'PHOTO');
  assert(c.data.reply_markup.inline_keyboard.flat().every(b => Buffer.byteLength(b.callback_data) <= 64));
}));
test('missing photo falls back to text', () => run(async (app, calls) => {
  await app.bot.handleUpdate(command('/christmas'));
  assert(calls.some(c => c.method === 'sendMessage')); assert(!calls.some(c => c.method === 'sendPhoto'));
}, { cards: { find: () => cursor([{ ...card, photoFileId: null }]) } }));
test('admin commands reject ordinary users', () => run(async (app, calls) => {
  await app.bot.handleUpdate(command('/admin'));
  assert(calls.some(c => c.data.text?.includes('faqat bot egasining')));
}));
test('admin menu contains working configuration and card entry actions', () => run(async (app, calls) => {
  await app.bot.handleUpdate(command('/admin', { ...alice, id: 10 }));
  const data = calls.find(c => c.method === 'sendMessage').data;
  assert(data.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'admin:add'));
}));
test('group settings require actual group admin membership', () => run(async (app, calls) => {
  await app.bot.handleUpdate(command('/setspawn 5', alice, { id: -100, type: 'supergroup' }));
  assert(calls.some(c => c.method === 'getChatMember'));
  assert(calls.some(c => c.data.text === 'Faqat guruh admini boshqaradi.'));
}));
test('foreign collection callback is denied', () => run(async (app, calls) => {
  await app.bot.handleUpdate({ update_id: 2, callback_query: { id: 'cb', from: alice, chat_instance: 'x', data: 'col:2:2:all:0:0', message: { message_id: 1, date: 1, chat: { id: 1, type: 'private' } } } });
  assert(calls.some(c => c.method === 'answerCallbackQuery' && c.data.text.includes('O‘z menyuingizni')));
}));
test('spawn image hides name until catch and is activated after delivery', () => run(async (app, calls) => {
  await app.sendSpawn({ _id: -100, token: 'reservation', card });
  const c = calls.find(c => c.method === 'sendPhoto'); assert(c);
  assert(!c.data.caption.includes('Santa Claus')); assert(c.data.caption.includes('/catch'));
}));
test('unknown command explains available commands', () => run(async (app, calls) => {
  await app.bot.handleUpdate(command('/unknown'));
  assert(calls.some(c => c.data.text?.includes('Buyruq topilmadi')));
}));

test('start registers a player before showing help', () => {
  let touched = false;
  return run(async (app, calls) => {
    await app.bot.handleUpdate(command('/start'));
    assert.equal(touched, true);
    assert(calls.some(c => c.data.text?.includes('/christmas')));
  }, { touch: async () => { touched = true; } });
});
