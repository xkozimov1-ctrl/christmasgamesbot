import { Telegraf, Markup } from 'telegraf';
import { FloodGuard, GameError, assert, html, integer, cardInput, inventoryView, rarities, redact } from './core.js';

const help = `🎄 Christmas Games — kartalarni to‘plang!
Guruhdagi suhbatdan keyin rasm paydo bo‘ladi. Ismini birinchi topgan uni oladi.

/catch ism — tutish (/guess, /grab ham ishlaydi)
/christmas — global rasmli kolleksiya
/profile — profil va balans
/cards [qidiruv] — katalog
/card ID — karta rasmi
/fav ID — sevimli karta
/daily — har 24 soatda 75 coin
/shop — aniq narxli kartalar
/buy ID — sotib olish
/sell ID — bitta nusxani sotish
/sell_dupes — har kartadan bittadan qoldirib sotish
/gift ID — Reply orqali sovg‘a; tasdiqlash kerak
/trade mening_ID uning_ID — Reply orqali almashuv
/top — kolleksionerlar reytingi
/spawnstatus — guruh holati
/setspawn 80 — guruh admini uchun (5–500)
/pause · /resume — guruh admini uchun
/admin — bot egasi paneli

Kolleksiya barcha guruhlarda va shaxsiy chatda bitta. Coinlar faqat o‘yin ichida, pulga aylantirilmaydi.`;
const args = ctx => (ctx.message?.text || '').trim().split(/\s+/).slice(1);
const group = ctx => ['group', 'supergroup'].includes(ctx.chat?.type);
const key = ctx => String(ctx.update.update_id);
const target = ctx => ctx.message?.reply_to_message?.from;
const options = { parse_mode: 'HTML' };

export function createBot(token, store, { admins = [] } = {}) {
  const bot = new Telegraf(token, { handlerTimeout: 30000 });
  const guard = new FloodGuard(), commands = new FloodGuard(), states = new Map(), errors = [];
  const owner = ctx => admins.includes(ctx.from?.id);
  const logger = err => {
    const text = redact(err?.description || err?.message || String(err)).slice(0, 400);
    console.error(new Date().toISOString(), text); errors.unshift(text); errors.splice(10);
  };
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot || ctx.message?.sender_chat) return;
    if (ctx.message?.text?.startsWith('/') || ctx.callbackQuery) {
      if (!commands.allow(ctx.chat?.id ?? ctx.from.id, ctx.from.id, '', Date.now())) {
        if (ctx.callbackQuery) await ctx.answerCbQuery('Bir oz sekinroq bosing.');
        return;
      }
    }
    return next();
  });
  async function groupAdmin(ctx) {
    assert(group(ctx), 'Bu buyruq guruh ichida ishlaydi.');
    if (owner(ctx)) return;
    const member = await ctx.getChatMember(ctx.from.id);
    assert(['creator', 'administrator'].includes(member.status), 'Faqat guruh admini boshqaradi.');
  }
  function admin(ctx) {
    assert(owner(ctx) && ctx.chat?.type === 'private', 'Admin panel faqat bot egasining shaxsiy chatida ochiladi.');
  }
  async function sendSpawn(spawn) {
    if (!spawn?.token) return;
    try {
      const sent = await bot.telegram.sendPhoto(spawn._id, spawn.card.photoFileId, {
        caption: `❄️ Rojdestvo qahramoni paydo bo‘ldi!\n✨ ${rarities[spawn.card.rarityKey].label}\n⏳ 7 daqiqa\n\nIsmini toping: /catch ism`,
      });
      if (!await store.activate(spawn, sent.message_id)) {
        await bot.telegram.deleteMessage(spawn._id, sent.message_id).catch(logger);
      }
    } catch (err) {
      await store.spawns.deleteOne({ _id: spawn._id, token: spawn.token, status: 'sending' });
      logger(err);
    }
  }
  async function cardReply(ctx, card) {
    assert(card, 'Karta topilmadi. /cards');
    const caption = `🎄 <b>${html(card.name)}</b>\n🆔 <code>${html(card.cardId)}</code>\n✨ ${html(rarities[card.rarityKey]?.label || card.rarityKey)}\n📚 ${html(card.series || 'Christmas')}`;
    if (card.photoFileId) {
      try { return await ctx.replyWithPhoto(card.photoFileId, { caption, ...options }); }
      catch (err) { if (err.response?.error_code !== 400) throw err; logger(err); }
    }
    return ctx.reply(caption + '\nRasm mavjud emas. Admin /editcard orqali yangilashi mumkin.', options);
  }
  async function collection(ctx, userId = ctx.from.id, page = 0, filter = 'all', selected = 0, edit = false) {
    const [player, rows] = await Promise.all([store.players.findOne({ _id: userId }), store.inventory.find({ userId, count: { $gt: 0 } }).toArray()]);
    const cards = rows.length ? await store.cards.find({ cardId: { $in: rows.map(r => r.cardId) } }).toArray() : [];
    const view = inventoryView(rows, cards, filter, page, player?.favorite);
    const picked = view.entries[selected] || view.entries[0];
    const caption = [
      `🎄 <b>${html((player?.name || 'Yangi ishtirokchi').slice(0, 35))}</b>`,
      `💰 ${player?.coins || 0} coin · 🃏 ${view.unique} xil / ${view.total} nusxa`,
      `🔎 ${html(rarities[filter]?.label || 'Barchasi')} · ${view.page + 1}/${view.pages}`, '',
      ...view.entries.map((r, i) => `${r === picked ? '❄️' : '•'} ${i + 1}. ${html(r.card.name.slice(0, 40))} ×${r.count}\n   <code>${html(r.cardId)}</code>`),
      ...(!view.entries.length ? ['Bu bo‘limda karta yo‘q. Guruhda /catch bilan to‘plang.'] : []),
    ].join('\n');
    const prefix = `col:${ctx.from.id}:${userId}:`;
    const rowsButtons = [];
    if (view.entries.length > 1) rowsButtons.push(view.entries.map((_, i) => Markup.button.callback(String(i + 1), `${prefix}${filter}:${view.page}:${i}`)));
    rowsButtons.push([
      Markup.button.callback('⬅️', `${prefix}${filter}:${Math.max(0, view.page - 1)}:0`),
      Markup.button.callback('➡️', `${prefix}${filter}:${Math.min(view.pages - 1, view.page + 1)}:0`),
    ]);
    const filters = ['all', ...Object.keys(rarities)].map(f => Markup.button.callback(f === 'all' ? 'Barchasi' : rarities[f].label, `${prefix}${f}:0:0`));
    for (let i = 0; i < filters.length; i += 3) rowsButtons.push(filters.slice(i, i + 3));
    const extra = { ...options, ...Markup.inlineKeyboard(rowsButtons) }, photo = picked?.card.photoFileId;
    if (edit) {
      try {
        if (photo && ctx.callbackQuery.message?.photo) return await ctx.editMessageMedia({ type: 'photo', media: photo, caption, parse_mode: 'HTML' }, { reply_markup: extra.reply_markup });
        if (!photo && !ctx.callbackQuery.message?.photo) return await ctx.editMessageText(caption, extra);
      } catch (err) {
        if (/message is not modified/.test(err.description || '')) return;
        if (err.response?.error_code !== 400) throw err;
        logger(err);
      }
    }
    if (photo) {
      try { await ctx.replyWithPhoto(photo, { caption, ...extra }); }
      catch (err) { if (err.response?.error_code !== 400) throw err; logger(err); await ctx.reply(caption, extra); }
    } else await ctx.reply(caption, extra);
    if (edit) await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(logger);
  }
  bot.start(async ctx => { await store.touch(ctx.from); return ctx.reply(help); });
  bot.command(['help', 'rules', 'gamehelp'], ctx => ctx.reply(help));
  bot.command(['catch', 'guess', 'grab', 'collect', 'hunt', 'santa', 'protecc'], async ctx => {
    assert(group(ctx), 'Kartalar guruhda tutiladi.');
    assert(args(ctx).length, '/catch qahramon ismi');
    const r = await store.catchCard(ctx.chat.id, ctx.from, args(ctx).join(' '), key(ctx));
    if (r.duplicate) return;
    await ctx.reply(`🎉 ${html(ctx.from.first_name)} — <b>${html(r.card.name)}</b>ni tutdi!\n💰 +${r.bonus} coin · ⏱ ${r.seconds} soniya\n/christmas`, options);
  });
  bot.command(['christmas', 'harem', 'collection'], ctx => collection(ctx, target(ctx)?.is_bot ? ctx.from.id : target(ctx)?.id || ctx.from.id));
  bot.action(/^col:(\d+):(\d+):(all|common|uncommon|rare|legendary|limited|mythic):(\d+):([0-3])$/, async ctx => {
    assert(Number(ctx.match[1]) === ctx.from.id, 'O‘z menyuingizni /christmas bilan oching.');
    await ctx.answerCbQuery();
    return collection(ctx, Number(ctx.match[2]), Number(ctx.match[4]), ctx.match[3], Number(ctx.match[5]), true);
  });
  bot.command(['profile', 'balance'], async ctx => {
    await store.touch(ctx.from);
    const p = await store.players.findOne({ _id: ctx.from.id });
    const rows = await store.inventory.find({ userId: ctx.from.id, count: { $gt: 0 } }).toArray();
    return ctx.reply(`🎄 ${html(p.name)}\n🆔 <code>${p._id}</code>\n💰 ${p.coins} coin\n🃏 ${rows.length} xil / ${rows.reduce((n, r) => n + r.count, 0)} nusxa\n🎯 ${p.catches} ta tutish\n/christmas`, options);
  });
  bot.command(['fav', 'favorite'], async ctx => { await store.favorite(ctx.from, args(ctx)[0]); await ctx.reply('⭐ Profil muqovasi yangilandi. /christmas'); });
  async function catalog(ctx, page = 0, edit = false, query = '') {
    const search = query.slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter = { ...(search ? { $or: [{ name: { $regex: search, $options: 'i' } }, { cardId: { $regex: search, $options: 'i' } }, { series: { $regex: search, $options: 'i' } }] } : {}) };
    const count = await store.cards.countDocuments(filter);
    page = Math.min(Math.max(page, 0), Math.max(0, Math.ceil(count / 15) - 1));
    const cards = await store.cards.find(filter).sort({ cardId: 1 }).skip(page * 15).limit(15).toArray();
    const text = ['🃏 Kartalar katalogi', ...cards.map(c => `${html(c.name)} — <code>${html(c.cardId)}</code>${c.active ? '' : ' (arxiv)'}`), '', cards.length ? '/card ID — rasmni ochish' : 'Hozircha karta yo‘q.', `Sahifa ${page + 1}/${Math.max(1, Math.ceil(count / 15))}`].join('\n');
    const extra = { ...options, ...Markup.inlineKeyboard(query ? [] : [[Markup.button.callback('⬅️', `cat:${ctx.from.id}:${Math.max(0, page - 1)}`), Markup.button.callback('➡️', `cat:${ctx.from.id}:${page + 1}`)]]) };
    if (edit) return ctx.editMessageText(text, extra);
    return ctx.reply(text, extra);
  }
  bot.command(['cards', 'findcard'], ctx => catalog(ctx, 0, false, args(ctx).join(' ')));
  bot.action(/^cat:(\d+):(\d+)$/, async ctx => { assert(Number(ctx.match[1]) === ctx.from.id, 'O‘z katalogingizni /cards orqali oching.'); await ctx.answerCbQuery(); return catalog(ctx, Number(ctx.match[2]), true); });
  bot.command(['card', 'check'], async ctx => cardReply(ctx, await store.cards.findOne({ cardId: args(ctx)[0] || '' })));
  bot.command(['daily', 'dailygift'], async ctx => { const p = await store.daily(ctx.from, key(ctx)); if (!p.duplicate) await ctx.reply(`🎁 +75 coin! Balans: ${p.coins}`); });
  bot.command('shop', async ctx => {
    const page = args(ctx)[0] ? integer(args(ctx)[0], 1, 100000) : 1;
    const cards = await store.cards.find({ active: true, price: { $gt: 0 } }).sort({ price: 1, cardId: 1 }).skip((page - 1) * 15).limit(15).toArray();
    await ctx.reply(['🛍 Kartalar do‘koni', ...cards.map(c => `${html(c.name)} — ${c.price} coin\n<code>/buy ${html(c.cardId)}</code>`), cards.length ? `Har xarid aynan ko‘rsatilgan kartani beradi.\nSahifa ${page}. Keyingisi: /shop ${page + 1}` : 'Bu sahifada sotuvdagi karta yo‘q. /shop 1'].join('\n'), options);
  });
  bot.command('buy', async ctx => { const r = await store.buy(ctx.from, args(ctx)[0], key(ctx)); if (!r.duplicate) await ctx.reply(`✅ ${r.name} olindi. /christmas`); });
  bot.command(['sell', 'sell_dupes'], async ctx => {
    const dupes = ctx.message.text.split(/[@\s]/)[0] === '/sell_dupes';
    const r = await store.sell(ctx.from, args(ctx)[0], key(ctx), dupes);
    if (!r.duplicate) await ctx.reply(`✅ ${r.quantity} nusxa sotildi: +${r.total} coin.`);
  });
  for (const kind of ['gift', 'trade']) bot.command(kind, async ctx => {
    assert(group(ctx), 'Guruhda ishtirokchining xabariga Reply qiling.');
    const [cardId, wanted] = args(ctx);
    assert(cardId && (kind === 'gift' || wanted), kind === 'gift' ? '/gift karta_ID' : '/trade mening_ID uning_ID');
    const o = await store.offer(kind, ctx.from, target(ctx), cardId, wanted || null, ctx.chat.id, key(ctx));
    if (o.duplicate) return;
    try {
      await ctx.reply(`${kind === 'gift' ? '🎁 Sovg‘ani yuborishni tasdiqlang' : '🔄 Qabul qiluvchi almashuvni tasdiqlasin'}\n${html(ctx.from.first_name)} → ${html(target(ctx).first_name)}\nKarta: <code>${html(cardId)}</code>${wanted ? ` ↔ <code>${html(wanted)}</code>` : ''}\n⏳ 15 daqiqa.`, { ...options, ...Markup.inlineKeyboard([[Markup.button.callback('✅ Tasdiqlash', `offer:${o._id}:yes`), Markup.button.callback('❌ Bekor qilish', `offer:${o._id}:no`)]]) });
    } catch (e) { await store.offers.updateOne({ _id: o._id, status: 'pending' }, { $set: { status: 'cancelled' } }); throw e; }
  });
  bot.action(/^offer:([a-f0-9]{24}):(yes|no)$/, async ctx => {
    const accept = ctx.match[2] === 'yes';
    await store.decide(ctx.match[1], ctx.from.id, ctx.chat.id, accept);
    await ctx.answerCbQuery(accept ? 'Bajarildi' : 'Bekor qilindi');
    await ctx.editMessageText(accept ? '✅ Karta o‘tkazildi. /christmas' : '❌ Taklif bekor qilindi.');
  });
  bot.command(['top', 'collectors', 'rank'], async ctx => {
    const top = await store.inventory.aggregate([{ $match: { count: { $gt: 0 } } }, { $group: { _id: '$userId', unique: { $sum: 1 }, total: { $sum: '$count' } } }, { $sort: { unique: -1, total: -1, _id: 1 } }, { $limit: 10 }]).toArray();
    const people = await store.players.find({ _id: { $in: top.map(r => r._id) } }).toArray();
    return ctx.reply(['🏆 Global kolleksionerlar', ...top.map((r, i) => `${i + 1}. ${html(people.find(p => p._id === r._id)?.name || r._id)} — ${r.unique} xil (${r.total})`), ...(!top.length ? ['Hali kartalar tutilmagan.'] : [])].join('\n'), options);
  });
  bot.command(['setspawn', 'ctime'], async ctx => { await groupAdmin(ctx); const every = integer(args(ctx)[0], 5, 500); await store.groups.updateOne({ _id: ctx.chat.id }, { $set: { every }, $setOnInsert: { active: true, paused: false, messages: 0 } }, { upsert: true }); return ctx.reply(`Har ${every} ta hisoblangan xabardan keyin karta chiqadi.`); });
  for (const cmd of ['pause', 'resume']) bot.command(cmd, async ctx => {
    await groupAdmin(ctx);
    await store.tx(async session => {
      await store.groups.updateOne({ _id: ctx.chat.id }, { $set: { paused: cmd === 'pause', messages: 0 }, $setOnInsert: { every: store.spawnEvery, active: true } }, { upsert: true, session });
      if (cmd === 'pause') await store.spawns.deleteOne({ _id: ctx.chat.id }, { session });
    });
    return ctx.reply(cmd === 'pause' ? '⏸ O‘yin to‘xtatildi.' : '▶️ O‘yin davom etadi.');
  });
  bot.command('spawnstatus', async ctx => {
    assert(group(ctx), 'Bu buyruq guruhda ishlaydi.');
    const [g, s] = await Promise.all([store.groups.findOne({ _id: ctx.chat.id }), store.spawns.findOne({ _id: ctx.chat.id, expiresAt: { $gt: new Date() } })]);
    return ctx.reply(g?.paused ? '⏸ To‘xtatilgan.' : s ? `❄️ Karta faol. Qolgan vaqt: ${Math.max(0, Math.ceil((s.expiresAt - Date.now()) / 1000))} soniya.` : `💬 ${Math.min(g?.messages || 0, g?.every || store.spawnEvery)}/${g?.every || store.spawnEvery} xabar. Takroriy va juda tez xabarlar hisoblanmaydi.`);
  });
  const adminMenu = () => Markup.inlineKeyboard([
    [Markup.button.callback('📊 Statistika', 'admin:stats'), Markup.button.callback('🃏 Karta qo‘shish', 'admin:add')],
    [Markup.button.callback('🗂 Kartalar', 'admin:cards'), Markup.button.callback('👥 Guruhlar', 'admin:groups')],
    [Markup.button.callback('⚙️ Yo‘riqnoma', 'admin:help'), Markup.button.callback('⚠️ Xatolar', 'admin:errors')],
  ]);
  const adminHelp = `⚙️ Admin buyruqlari (faqat shaxsiy chat)
/addcard — rasm bilan yangi karta
/editcard ID — rasm va ma’lumotlarini yangilash
/archive ID — spawn/do‘kondan yashirish; kolleksiyada qoladi
/restore ID — qaytarish
/price ID SON — do‘kon narxi; 0 = sotilmaydi
/spawn GURUH_ID — sinov spawn
/group GURUH_ID pause|resume — guruh boshqaruvi
/credit USER_ID SON — coin qo‘shish
/grant USER_ID KARTA_ID — karta berish
/cancel — kiritishni bekor qilish

Yangi karta: rasm captionida
ID | Ism | rarity | Seriya | taxallus1,taxallus2
Masalan: santa | Santa Claus | rare | Christmas | qorbobo,santa

Botga tegishli Telegram rasm file_id ishlatiladi. Boshqa botning file_id sini ko‘chirmang.`;
  bot.command('admin', ctx => { admin(ctx); return ctx.reply('🎄 Christmas Games • Admin', adminMenu()); });
  bot.action(/^admin:(stats|add|cards|groups|help|errors)$/, async ctx => {
    admin(ctx); await ctx.answerCbQuery();
    const action = ctx.match[1];
    if (action === 'help') return ctx.reply(adminHelp);
    if (action === 'add') { states.set(ctx.from.id, { expires: Date.now() + 600000 }); return ctx.reply('Karta rasmini yuboring. Caption: ID | Ism | rarity | Seriya | taxalluslar\n/cancel — bekor qilish'); }
    if (action === 'cards') return catalog(ctx);
    if (action === 'errors') return ctx.reply(errors.length ? errors.join('\n\n') : 'Qayd etilgan xato yo‘q.');
    if (action === 'groups') {
      const list = await store.groups.find({ _id: { $type: 'number' } }).limit(30).toArray();
      return ctx.reply(['👥 Guruhlar (birinchi 30 ta)', ...list.map(g => `${html((g.title || '').slice(0, 45))} · <code>${g._id}</code> · ${g.paused ? '⏸' : '▶️'}`), '/group ID pause yoki /group ID resume'].join('\n'), options);
    }
    const counts = await Promise.all([store.players.countDocuments(), store.cards.countDocuments(), store.groups.countDocuments({ _id: { $type: 'number' } }), store.spawns.countDocuments({ status: 'active', expiresAt: { $gt: new Date() } })]);
    return ctx.reply(`📊 Ishtirokchi: ${counts[0]}\nKarta: ${counts[1]}\nGuruh: ${counts[2]}\nFaol spawn: ${counts[3]}`);
  });
  bot.command(['addcard', 'editcard'], async ctx => {
    admin(ctx); const edit = ctx.message.text.startsWith('/editcard');
    const id = args(ctx)[0];
    if (edit) assert(await store.cards.findOne({ cardId: id || '' }), 'Karta topilmadi.');
    states.set(ctx.from.id, { edit: edit ? id : null, expires: Date.now() + 600000 });
    return ctx.reply('Rasm yuboring. Caption: ID | Ism | rarity | Seriya | taxalluslar\nTahrirda ID o‘zgarmaydi. Faqat rasmni almashtirish uchun captionsiz yuboring.\n/cancel — bekor qilish');
  });
  bot.command('cancel', ctx => { states.delete(ctx.from.id); return ctx.reply('Kiritish bekor qilindi.'); });
  for (const cmd of ['archive', 'restore']) bot.command(cmd, async ctx => {
    admin(ctx); const result = await store.cards.updateOne({ cardId: args(ctx)[0] || '' }, { $set: { active: cmd === 'restore' } });
    assert(result.matchedCount, 'Karta topilmadi.'); return ctx.reply('✅ Yangilandi. Oldingi kolleksiyalar saqlandi.');
  });
  bot.command('price', async ctx => {
    admin(ctx); const [id, value] = args(ctx), price = integer(value, 0);
    const card = await store.cards.findOne({ cardId: id || '' }); assert(card, 'Karta topilmadi.');
    assert(price === 0 || price >= (rarities[card.rarityKey]?.bonus || 5) * 4, 'Narx qayta sotish qiymatidan past bo‘lmasin.');
    await store.cards.updateOne({ cardId: id }, { $set: { price } }); return ctx.reply('✅ Narx yangilandi.');
  });
  bot.command('spawn', async ctx => {
    admin(ctx); const id = Number(args(ctx)[0]); assert(Number.isSafeInteger(id) && id < 0, 'Manfiy guruh ID kiriting.');
    const s = await store.tx(session => store.reserve(id, session));
    assert(s, 'Spawn faol, guruh to‘xtatilgan yoki rasmli karta yo‘q.'); await sendSpawn(s); return ctx.reply('Spawn yuborishga urinish bajarildi. Holat: /admin → Xatolar.');
  });
  bot.command('group', async ctx => {
    admin(ctx); const [id, action] = args(ctx); const chatId = Number(id);
    assert(Number.isSafeInteger(chatId) && chatId < 0 && ['pause', 'resume'].includes(action), '/group -1001234567890 pause|resume');
    await store.tx(async session => {
      const r = await store.groups.updateOne({ _id: chatId }, { $set: { paused: action === 'pause', messages: 0 } }, { session }); assert(r.matchedCount, 'Guruh topilmadi.');
      if (action === 'pause') await store.spawns.deleteOne({ _id: chatId }, { session });
    }); return ctx.reply('✅ Guruh yangilandi.');
  });
  for (const cmd of ['credit', 'grant']) bot.command(cmd, async ctx => {
    admin(ctx); const [who, value] = args(ctx), userId = integer(who, 1, Number.MAX_SAFE_INTEGER);
    await store.once(`admin:${key(ctx)}`, async session => {
      assert(await store.players.findOne({ _id: userId }, { session }), 'Foydalanuvchi avval /start yoki /profile orqali kirishi kerak.');
      if (cmd === 'credit') await store.players.updateOne({ _id: userId }, { $inc: { coins: integer(value) } }, { session });
      else { assert(await store.cards.findOne({ cardId: value || '' }, { session }), 'Karta topilmadi.'); await store.add(userId, value, 1, session); }
    }); return ctx.reply('✅ Bajarildi.');
  });
  bot.on('inline_query', async ctx => {
    const query = ctx.inlineQuery.query.trim().slice(0, 60);
    const safe = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rows = await store.inventory.find({ userId: ctx.from.id, count: { $gt: 0 } }).toArray();
    const cards = await store.cards.find({ cardId: { $in: rows.map(r => r.cardId) }, photoFileId: { $type: 'string', $ne: '' }, ...(safe ? { name: { $regex: safe, $options: 'i' } } : {}) }).limit(30).toArray();
    return ctx.answerInlineQuery(cards.map(c => ({ type: 'photo', id: c.cardId, photo_file_id: c.photoFileId, title: c.name, caption: `🎄 ${c.name}\n🆔 ${c.cardId}\n✨ ${rarities[c.rarityKey]?.label || ''}` })), { cache_time: 0, is_personal: true });
  });
  bot.on('my_chat_member', async ctx => {
    if (!group(ctx)) return;
    const active = ['member', 'administrator'].includes(ctx.myChatMember.new_chat_member.status);
    await store.groups.updateOne({ _id: ctx.chat.id }, { $set: { active, title: ctx.chat.title }, $setOnInsert: { paused: false, every: store.spawnEvery, messages: 0 } }, { upsert: true });
    if (!active) await store.spawns.deleteOne({ _id: ctx.chat.id });
  });
  bot.on('message', async ctx => {
    const state = states.get(ctx.from.id);
    if (state && owner(ctx) && ctx.chat.type === 'private') {
      if (state.expires < Date.now()) { states.delete(ctx.from.id); return ctx.reply('Kiritish muddati tugadi. /addcard yoki /editcard'); }
      assert(ctx.message.photo?.length, 'Rasmni Photo sifatida yuboring. /cancel');
      const photo = ctx.message.photo.at(-1).file_id;
      if (state.edit && !ctx.message.caption) await store.cards.updateOne({ cardId: state.edit }, { $set: { photoFileId: photo } });
      else {
        const data = cardInput(ctx.message.caption || '', photo);
        assert(!state.edit || state.edit === data.cardId, 'Tahrirda ID o‘zgarmaydi.');
        if (state.edit) {
          const old = await store.cards.findOne({ cardId: state.edit });
          if (old?.price && old.price < rarities[data.rarityKey].bonus * 4) data.price = 0;
          await store.cards.updateOne({ cardId: state.edit }, { $set: data });
        } else {
          try { await store.cards.insertOne({ ...data, price: 0 }); }
          catch (err) { if (err.code === 11000) throw new GameError('Bu ID band. /editcard ID bilan tahrirlang.'); throw err; }
        }
      }
      states.delete(ctx.from.id); return ctx.reply('✅ Karta saqlandi.', adminMenu());
    }
    if (ctx.message.text?.startsWith('/')) return ctx.reply('Buyruq topilmadi. /help orqali yangi buyruqlarni ko‘ring.');
    if (!group(ctx) || !(ctx.message.text || ctx.message.photo || ctx.message.sticker || ctx.message.video || ctx.message.document || ctx.message.voice)) return;
    if (!guard.allow(ctx.chat.id, ctx.from.id, ctx.message.text || ctx.message.caption || ctx.message.sticker?.file_unique_id || 'media')) return;
    const spawn = await store.countMessage(ctx.chat, ctx.from, key(ctx));
    return sendSpawn(spawn);
  });
  bot.catch(async (err, ctx) => {
    if (/message is not modified/.test(err.description || '')) return;
    const text = err instanceof GameError ? err.message : 'Amal yakunlanmadi. Bir ozdan keyin tekshiring; /profile yoki /christmas orqali natijani ko‘rishingiz mumkin.';
    if (!(err instanceof GameError)) logger(err);
    try {
      if (ctx.callbackQuery) await ctx.answerCbQuery(text.slice(0, 180), { show_alert: true });
      else if (ctx.chat) await ctx.reply(text);
    } catch (replyError) { logger(replyError); }
  });
  async function cleanup() {
    for (const [id, state] of states) if (state.expires < Date.now()) states.delete(id);
    const expired = await store.spawns.find({ expiresAt: { $lte: new Date() } }).limit(100).toArray();
    for (const s of expired) {
      const r = await store.spawns.deleteOne({ _id: s._id, token: s.token, expiresAt: { $lte: new Date() } });
      if (r.deletedCount && s.status === 'active') await bot.telegram.sendMessage(s._id, `💨 ${s.card.name} qor bo‘ronida ko‘rinmay ketdi. Keyingi kartani kuting!`).catch(logger);
    }
  }
  return { bot, cleanup, logger, sendSpawn };
}
