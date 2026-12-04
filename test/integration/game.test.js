import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Store } from '../../src/store.js';
import { migrate } from '../../src/migrate.js';
import { createBot } from '../../src/bot.js';
import { Telegram } from 'telegraf';
import { randomUUID } from 'node:crypto';
let repl, store;
const alice = { id: 1, first_name: 'Alice' }, bob = { id: 2, first_name: 'Bob' };
const santa = { cardId: 'santa', name: 'Santa Claus', rarityKey: 'rare', photoFileId: 'test-photo', active: true, price: 100 };
const elf = { ...santa, cardId: 'elf', name: 'Elf', rarityKey: 'common' };
before(async () => {
  if (!process.env.TEST_MONGO_URL) repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '7.0.14' } });
  store = await Store.connect(process.env.TEST_MONGO_URL || repl.getUri(), 'cg_test_' + randomUUID().replaceAll('-', ''));
});
after(async () => { if (store) { await store.db.dropDatabase(); await store.close(); } await repl?.stop(); });
beforeEach(async () => {
  for (const c of await store.db.collections()) await c.deleteMany({});
  await store.cards.insertMany([{ ...santa }, { ...elf }]);
  await store.touch(alice); await store.touch(bob);
});
const owned = async (id, card) => (await store.inventory.findOne({ userId: id, cardId: card }))?.count || 0;
async function spawn() { const s = await store.tx(session => store.reserve(-100, session)); await store.activate(s, 55); return s; }
test('simultaneous correct catches give exactly one card and reward', async () => {
  const s = await spawn();
  const results = await Promise.allSettled([store.catchCard(-100, alice, s.card.name, '1'), store.catchCard(-100, bob, s.card.name, '2')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(await owned(1, s.card.cardId) + await owned(2, s.card.cardId), 1);
  assert.equal(await store.spawns.countDocuments(), 0);
});
test('replayed catch update cannot issue a second reward', async () => {
  const s = await spawn();
  await store.catchCard(-100, alice, s.card.name, 'same');
  assert.equal((await store.catchCard(-100, alice, s.card.name, 'same')).duplicate, true);
  assert.equal(await owned(1, s.card.cardId), 1);
});
test('failed and expired guesses do not remove the spawn', async () => {
  const s = await spawn();
  await assert.rejects(store.catchCard(-100, alice, 'wrong', 'bad'));
  assert.equal(await store.spawns.countDocuments(), 1);
  await store.spawns.updateOne({ _id: -100 }, { $set: { expiresAt: new Date(0) } });
  await assert.rejects(store.catchCard(-100, alice, s.card.name, 'late'));
  assert.equal(await owned(1, s.card.cardId), 0);
});
test('daily cannot be claimed twice under concurrent requests', async () => {
  const r = await Promise.allSettled([store.daily(alice, 'd1'), store.daily(alice, 'd2')]);
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal((await store.players.findOne({ _id: 1 })).coins, 75);
});
test('gift authorization and repeat clicks preserve exactly one transferred copy', async () => {
  await store.add(1, 'santa', 1);
  const o = await store.offer('gift', alice, bob, 'santa', null, -100, 'offer');
  await assert.rejects(store.decide(o._id.toHexString(), 2, -100, true));
  const r = await Promise.allSettled([store.decide(String(o._id), 1, -100, true), store.decide(String(o._id), 1, -100, true)]);
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(await owned(1, 'santa'), 0); assert.equal(await owned(2, 'santa'), 1);
});
test('trade fully rolls back if the requested card disappears', async () => {
  await store.add(1, 'santa', 1); await store.add(2, 'elf', 1);
  const o = await store.offer('trade', alice, bob, 'santa', 'elf', -100, 'trade');
  await store.add(2, 'elf', -1);
  await assert.rejects(store.decide(String(o._id), 2, -100, true));
  assert.equal(await owned(1, 'santa'), 1); assert.equal(await owned(2, 'santa'), 0);
});
test('valid trade exchanges one copy; foreign chat and sender cannot accept', async () => {
  await store.add(1, 'santa', 2); await store.add(2, 'elf', 1);
  const o = await store.offer('trade', alice, bob, 'santa', 'elf', -100, 'trade');
  await assert.rejects(store.decide(String(o._id), 1, -100, true));
  await assert.rejects(store.decide(String(o._id), 2, -200, true));
  await store.decide(String(o._id), 2, -100, true);
  assert.equal(await owned(1, 'santa'), 1); assert.equal(await owned(1, 'elf'), 1);
  assert.equal(await owned(2, 'elf'), 0); assert.equal(await owned(2, 'santa'), 1);
});
test('concurrent purchases cannot overspend; duplicate sales leave one copy', async () => {
  await store.players.updateOne({ _id: 1 }, { $set: { coins: 100 } });
  const r = await Promise.allSettled([store.buy(alice, 'santa', 'b1'), store.buy(alice, 'santa', 'b2')]);
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal((await store.players.findOne({ _id: 1 })).coins, 0);
  await store.add(1, 'santa', 3);
  const sold = await store.sell(alice, null, 's1', true);
  assert.equal(sold.quantity, 3); assert.equal(await owned(1, 'santa'), 1);
});
test('message threshold reserves one spawn and restart sees the same record', async () => {
  await store.groups.insertOne({ _id: -100, every: 5, messages: 4, paused: false, active: true });
  const r = await Promise.all([store.countMessage({ id: -100 }, alice, 'm1'), store.countMessage({ id: -100 }, bob, 'm2')]);
  assert.equal(r.filter(s => s?.token).length, 1);
  const other = new Store(store.client, store.db);
  assert.equal(await other.spawns.countDocuments(), 1);
  const duplicate = await store.countMessage({ id: -100 }, alice, 'm1');
  assert.equal(duplicate.duplicate, true);
});
test('paused groups and photo-less catalogs cannot spawn', async () => {
  await store.groups.insertOne({ _id: -100, paused: true, active: true });
  assert.equal(await store.tx(s => store.reserve(-100, s)), null);
  await store.groups.deleteMany({}); await store.cards.updateMany({}, { $set: { photoFileId: null } });
  assert.equal(await store.tx(s => store.reserve(-100, s)), null);
});
test('migration merges old groups and refunds market/auction escrow exactly once', async () => {
  await store.db.collection('users').insertMany([
    { userId: 1, chatId: -1, fullName: 'A', coins: 10, cards: [{ cardId: 'santa' }] },
    { userId: 1, chatId: -2, fullName: 'A', coins: 20, cards: [{ cardId: 'santa' }, { cardId: 'elf' }] },
  ]);
  await store.db.collection('marketlistings').insertOne({ sellerId: 1, cardId: 'elf', status: 'active' });
  await store.db.collection('christmasfeatures').insertOne({ kind: 'auction', data: { status: 'open', seller: 1, bidder: 2, price: 50, card: { cardId: 'santa' } } });
  await migrate(store); await migrate(store);
  assert.equal(await owned(1, 'santa'), 3); assert.equal(await owned(1, 'elf'), 2);
  assert.equal((await store.players.findOne({ _id: 1 })).coins, 30);
  assert.equal((await store.players.findOne({ _id: 2 })).coins, 50);
  assert.equal(await store.db.collection('users').countDocuments(), 2);
});
test('Telegram routing: photo collection, admin denial, and image spawn via stub transport', async () => {
  const calls = [], original = Telegram.prototype.callApi;
  Telegram.prototype.callApi = async function(method, data) {
    calls.push({ method, data });
    if (method === 'getMe') return { id: 999, is_bot: true, first_name: 'Bot', username: 'testbot' };
    return { message_id: 50, chat: { id: data.chat_id }, ...data };
  };
  try {
    const app = createBot('12345:test', store, { admins: [10] });
    app.bot.botInfo = { id: 999, is_bot: true, first_name: 'Bot', username: 'testbot' };
    await store.add(1, 'santa', 1);
    await app.bot.handleUpdate({ update_id: 100, message: { message_id: 1, date: 1, from: alice, chat: { id: 1, type: 'private' }, text: '/christmas', entities: [{ offset: 0, length: 10, type: 'bot_command' }] } });
    assert(calls.some(c => c.method === 'sendPhoto' && c.data.photo === 'test-photo'));
    await app.bot.handleUpdate({ update_id: 101, message: { message_id: 2, date: 1, from: bob, chat: { id: 2, type: 'private' }, text: '/admin', entities: [{ offset: 0, length: 6, type: 'bot_command' }] } });
    assert(calls.some(c => c.method === 'sendMessage' && c.data.text.includes('faqat bot egasining')));
    const s = await store.tx(session => store.reserve(-100, session)); await app.sendSpawn(s);
    assert.equal((await store.spawns.findOne({ _id: -100 })).status, 'active');
  } finally { Telegram.prototype.callApi = original; }
});
