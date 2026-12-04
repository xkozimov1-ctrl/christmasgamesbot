import { MongoClient, ObjectId } from 'mongodb';
import { assert, matchesName, rarities, pickCard } from './core.js';

export class Store {
  constructor(client, db, { spawnEvery = 80, spawnTTL = 420000 } = {}) {
    this.client = client; this.db = db; this.spawnEvery = spawnEvery; this.spawnTTL = spawnTTL;
    for (const name of ['cards', 'players', 'inventory', 'groups', 'spawns', 'offers', 'operations', 'meta']) this[name] = db.collection(`cg2_${name}`);
  }
  static async connect(url, dbName, options) {
    const client = new MongoClient(url, { serverSelectionTimeoutMS: 10000, maxPoolSize: 10 });
    await client.connect();
    const store = new Store(client, client.db(dbName || undefined), options);
    try { await store.init(); } catch (e) { await client.close(); throw e; }
    return store;
  }
  async init() {
    const hello = await this.db.admin().command({ hello: 1 });
    assert(hello.setName || hello.msg === 'isdbgrid', 'MongoDB replica set kerak. Atlas ishlating; standalone MongoDB mos emas.');
    await Promise.all([
      this.cards.createIndex({ cardId: 1 }, { unique: true }),
      this.inventory.createIndex({ userId: 1, cardId: 1 }, { unique: true }),
      this.inventory.createIndex({ userId: 1, count: 1 }),
      this.offers.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 86400 }),
      this.operations.createIndex({ at: 1 }, { expireAfterSeconds: 604800 }),
      this.spawns.createIndex({ expiresAt: 1 }),
      this.players.createIndex({ coins: -1 }),
    ]);
    // Ensure all namespaces exist before the first transaction.
    for (const name of ['groups', 'meta']) await this[name].updateOne({ _id: '__schema' }, { $set: { schema: 2 } }, { upsert: true });
  }
  async tx(work) {
    const session = this.client.startSession();
    try { return await session.withTransaction(() => work(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }); }
    finally { await session.endSession(); }
  }
  async once(key, work) {
    return this.tx(async session => {
      if (await this.operations.findOne({ _id: key }, { session })) return { duplicate: true };
      await this.operations.insertOne({ _id: key, at: new Date() }, { session });
      return work(session);
    });
  }
  async touch(user, session) {
    await this.players.updateOne({ _id: user.id }, { $set: { name: [user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 80) || String(user.id), username: user.username || '', updatedAt: new Date() }, $setOnInsert: { coins: 0, catches: 0, lastDailyAt: new Date(0), favorite: null } }, { upsert: true, session });
  }
  async add(userId, cardId, amount, session) {
    if (amount < 0) {
      const r = await this.inventory.updateOne({ userId, cardId, count: { $gte: -amount } }, { $inc: { count: amount } }, { session });
      assert(r.modifiedCount, 'Karta yetarli emas. Taklifdagi karta sotilgan yoki sovg‘a qilingan bo‘lishi mumkin.');
    } else await this.inventory.updateOne({ userId, cardId }, { $inc: { count: amount } }, { upsert: true, session });
  }
  async countMessage(chat, user, updateId) {
    return this.once(`message:${updateId}`, async session => {
      await this.touch(user, session);
      const group = await this.groups.findOneAndUpdate({ _id: chat.id }, { $set: { title: chat.title || 'Guruh', active: true }, $setOnInsert: { paused: false, every: this.spawnEvery }, $inc: { messages: 1 } }, { upsert: true, returnDocument: 'after', session });
      if (group.paused) return null;
      const active = await this.spawns.findOne({ _id: chat.id, expiresAt: { $gt: new Date() } }, { session });
      if (active || group.messages < group.every) return null;
      return this.reserve(chat.id, session);
    });
  }
  async reserve(chatId, session) {
    const existing = await this.spawns.findOne({ _id: chatId }, { session });
    if (existing && existing.expiresAt > new Date()) return null;
    const group = await this.groups.findOne({ _id: chatId }, { session });
    if (group?.paused || group?.active === false) return null;
    const cards = await this.cards.find({ active: true, photoFileId: { $type: 'string', $ne: '' } }, { session }).toArray();
    const card = pickCard(cards);
    if (!card) return null;
    const spawn = { _id: chatId, token: new ObjectId().toHexString(), card, status: 'sending', createdAt: new Date(), expiresAt: new Date(Date.now() + 60000) };
    await this.spawns.replaceOne({ _id: chatId }, spawn, { upsert: true, session });
    await this.groups.updateOne({ _id: chatId }, { $set: { messages: 0 }, $setOnInsert: { paused: false, active: true, every: this.spawnEvery, title: String(chatId) } }, { upsert: true, session });
    return spawn;
  }
  async activate(spawn, messageId) {
    const r = await this.spawns.updateOne({ _id: spawn._id, token: spawn.token, status: 'sending' }, { $set: { status: 'active', messageId, createdAt: new Date(), expiresAt: new Date(Date.now() + this.spawnTTL) } });
    return r.modifiedCount === 1;
  }
  async catchCard(chatId, user, guess, updateId) {
    return this.once(`catch:${updateId}`, async session => {
      const group = await this.groups.findOne({ _id: chatId }, { session });
      assert(!group?.paused, 'Bu guruhda o‘yin to‘xtatilgan.');
      const spawn = await this.spawns.findOne({ _id: chatId, status: 'active', expiresAt: { $gt: new Date() } }, { session });
      assert(spawn, 'Hozir tutib olinadigan karta yo‘q.');
      assert(matchesName(spawn.card, guess), 'Ism noto‘g‘ri. Yana urinib ko‘ring!');
      await this.spawns.deleteOne({ _id: chatId, token: spawn.token }, { session });
      await this.touch(user, session);
      await this.add(user.id, spawn.card.cardId, 1, session);
      const bonus = rarities[spawn.card.rarityKey]?.bonus || 5;
      await this.players.updateOne({ _id: user.id }, { $inc: { coins: bonus, catches: 1 } }, { session });
      await this.groups.updateOne({ _id: chatId }, { $inc: { catches: 1 }, $set: { messages: 0 } }, { session });
      return { card: spawn.card, bonus, seconds: Math.floor((Date.now() - spawn.createdAt) / 1000) };
    });
  }
  async daily(user, updateId) {
    return this.once(`daily:${updateId}`, async session => {
      await this.touch(user, session);
      const r = await this.players.findOneAndUpdate({ _id: user.id, lastDailyAt: { $lte: new Date(Date.now() - 86400000) } }, { $inc: { coins: 75 }, $set: { lastDailyAt: new Date() } }, { session, returnDocument: 'after' });
      assert(r, 'Kunlik sovg‘a olingan. Oldingi olishdan 24 soat o‘tgach qayting.');
      return r;
    });
  }
  async offer(kind, user, target, cardId, wanted, chatId, updateId) {
    assert(target && !target.is_bot && target.id !== user.id, 'Boshqa ishtirokchining xabariga Reply qiling.');
    return this.once(`offer:${updateId}`, async session => {
      await this.touch(user, session); await this.touch(target, session);
      assert(await this.inventory.findOne({ userId: user.id, cardId, count: { $gte: 1 } }, { session }), 'Sizda bu karta yo‘q.');
      if (kind === 'trade') assert(await this.inventory.findOne({ userId: target.id, cardId: wanted, count: { $gte: 1 } }, { session }), 'Qabul qiluvchida so‘ralgan karta yo‘q.');
      const offer = { _id: new ObjectId(), kind, from: user.id, to: target.id, cardId, wanted, chatId, status: 'pending', expiresAt: new Date(Date.now() + 900000) };
      await this.offers.insertOne(offer, { session });
      return offer;
    });
  }
  async decide(id, actor, chatId, accept) {
    assert(ObjectId.isValid(id), 'Taklif ID noto‘g‘ri.');
    return this.tx(async session => {
      const o = await this.offers.findOne({ _id: new ObjectId(id) }, { session });
      assert(o && o.chatId === chatId, 'Taklif topilmadi.');
      assert(actor === (o.kind === 'gift' ? o.from : o.to) || (!accept && actor === o.from), 'Bu tugma siz uchun emas.');
      assert(o.status === 'pending' && o.expiresAt > new Date(), 'Taklif yakunlangan yoki muddati tugagan.');
      if (accept) {
        await this.add(o.from, o.cardId, -1, session);
        if (o.kind === 'trade') await this.add(o.to, o.wanted, -1, session);
        await this.add(o.to, o.cardId, 1, session);
        if (o.kind === 'trade') await this.add(o.from, o.wanted, 1, session);
      }
      await this.offers.updateOne({ _id: o._id }, { $set: { status: accept ? 'accepted' : 'cancelled' } }, { session });
      return o;
    });
  }
  async sell(user, cardId, updateId, dupes = false) {
    return this.once(`sell:${updateId}`, async session => {
      await this.touch(user, session);
      const rows = await this.inventory.find({ userId: user.id, ...(dupes ? { count: { $gt: 1 } } : { cardId, count: { $gt: 0 } }) }, { session }).toArray();
      assert(rows.length, 'Sotiladigan karta yo‘q.');
      let total = 0, quantity = 0;
      for (const row of rows) {
        const card = await this.cards.findOne({ cardId: row.cardId }, { session });
        const amount = dupes ? row.count - 1 : 1;
        await this.add(user.id, row.cardId, -amount, session);
        total += amount * (rarities[card?.rarityKey]?.bonus || 5) * 4; quantity += amount;
      }
      await this.players.updateOne({ _id: user.id }, { $inc: { coins: total } }, { session });
      return { total, quantity };
    });
  }
  async buy(user, cardId, updateId) {
    return this.once(`buy:${updateId}`, async session => {
      const card = await this.cards.findOne({ cardId, active: true, price: { $gt: 0 } }, { session });
      assert(card, 'Bu karta do‘konda sotilmaydi.');
      await this.touch(user, session);
      const paid = await this.players.updateOne({ _id: user.id, coins: { $gte: card.price } }, { $inc: { coins: -card.price } }, { session });
      assert(paid.modifiedCount, 'Coin yetarli emas.');
      await this.add(user.id, cardId, 1, session);
      return card;
    });
  }
  async favorite(user, cardId) {
    return this.tx(async session => {
      assert(await this.inventory.findOne({ userId: user.id, cardId, count: { $gt: 0 } }, { session }), 'Bu karta sizda yo‘q.');
      await this.touch(user, session);
      await this.players.updateOne({ _id: user.id }, { $set: { favorite: cardId } }, { session });
    });
  }
  async close() { await this.client.close(); }
}
