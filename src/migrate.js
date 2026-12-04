import { assert, rarities } from './core.js';
// Legacy collections are read-only. Permanent per-record markers make reruns safe.
export async function migrate(store) {
  const db = store.db;
  assert(!await store.meta.findOne({ _id: 'runtime', expiresAt: { $gt: new Date() } }), 'Yangi botni ham to‘xtating.');
  const done = await store.meta.findOne({ _id: 'legacy-migration', status: 'done' });
  if (done) return { alreadyDone: true };
  await store.meta.updateOne({ _id: 'legacy-migration' }, { $set: { status: 'running' } }, { upsert: true });
  async function record(id, work) {
    return store.tx(async session => {
      if (await store.meta.findOne({ _id: id }, { session })) return;
      await work(session);
      await store.meta.insertOne({ _id: id, at: new Date() }, { session });
    });
  }
  async function person(id, session) {
    await store.players.updateOne({ _id: id }, { $setOnInsert: { name: String(id), coins: 0, catches: 0, lastDailyAt: new Date(0), favorite: null } }, { upsert: true, session });
  }
  let users = 0, cards = 0, escrow = 0;
  for await (const c of db.collection('cards').find()) {
    assert(typeof c.cardId === 'string' && c.cardId.length <= 64, 'Eski karta ID noto‘g‘ri: ' + c._id);
    await record(`legacy:card:${c._id}`, async session => {
      await store.cards.updateOne({ cardId: c.cardId }, { $setOnInsert: {
        cardId: c.cardId, name: String(c.name || c.cardId).slice(0, 60), rarityKey: Object.hasOwn(rarities, c.rarityKey) ? c.rarityKey : 'common',
        grabName: c.grabName || '', aliases: [], series: c.collection || 'Christmas', photoFileId: c.photoFileId || null, active: Boolean(c.photoFileId), price: 0,
      } }, { upsert: true, session });
    }); cards++;
  }
  for await (const u of db.collection('users').find({ userId: { $exists: true } })) {
    assert(Number.isSafeInteger(u.userId) && u.userId > 0 && Number.isSafeInteger(u.coins ?? 0) && (u.coins ?? 0) >= 0, 'Eski profil ma’lumoti noto‘g‘ri: ' + u._id);
    await record(`legacy:user:${u._id}`, async session => {
      await person(u.userId, session);
      await store.players.updateOne({ _id: u.userId }, { $set: { name: String(u.fullName || u.userId).slice(0, 80) }, $inc: { coins: u.coins || 0 }, $max: { lastDailyAt: u.lastDailyAt || new Date(0) } }, { session });
      const counts = new Map();
      for (const c of u.cards || []) { assert(typeof c.cardId === 'string', 'Eski inventarda karta ID yo‘q: ' + u._id); counts.set(c.cardId, (counts.get(c.cardId) || 0) + 1); }
      for (const [id, n] of counts) await store.add(u.userId, id, n, session);
    }); users++;
  }
  for await (const g of db.collection('chatcounters').find()) {
    await record(`legacy:group:${g._id}`, async session => {
      await store.groups.updateOne({ _id: g.chatId }, { $setOnInsert: { title: g.title || 'Guruh', paused: !!g.paused, active: g.botActive !== false, every: Math.min(500, Math.max(5, g.customSpawnEvery || store.spawnEvery)), messages: 0 } }, { upsert: true, session });
    });
  }
  for await (const lot of db.collection('marketlistings').find({ status: 'active' })) {
    await record(`legacy:market:${lot._id}`, async session => { await person(lot.sellerId, session); await store.add(lot.sellerId, lot.cardId, 1, session); }); escrow++;
  }
  for await (const lot of db.collection('christmasfeatures').find({ kind: 'auction', 'data.status': 'open' })) {
    const d = lot.data;
    await record(`legacy:auction:${lot._id}`, async session => {
      await person(d.seller, session); await store.add(d.seller, d.card.cardId, 1, session);
      if (d.bidder) { assert(Number.isSafeInteger(d.price) && d.price >= 0, 'Auksion narxi noto‘g‘ri.'); await person(d.bidder, session); await store.players.updateOne({ _id: d.bidder }, { $inc: { coins: d.price } }, { session }); }
    }); escrow++;
  }
  await store.meta.updateOne({ _id: 'legacy-migration' }, { $set: { status: 'done', completedAt: new Date(), users, cards, escrow } });
  return { users, cards, escrow };
}
