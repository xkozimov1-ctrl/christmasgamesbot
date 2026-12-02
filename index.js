import "dotenv/config";
import http from "node:http";
import { Telegraf, Markup } from "telegraf";
import mongoose from "mongoose";
import cron from "node-cron";

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = Number(process.env.ADMIN_ID);
const CHANNEL_ID = process.env.CHANNEL_ID ? Number(process.env.CHANNEL_ID) : null;
const MONGO_URL = process.env.MONGO_URL;
const PORT = Number(process.env.PORT) || 3000;

if (!BOT_TOKEN || !MONGO_URL) {
  console.error("Xatolik: .env faylida BOT_TOKEN yoki MONGO_URL ko‘rsatilmagan!");
  process.exit(1);
}

const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ status: "ok", service: "christmas-games-bot" }));
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
});

server.on("error", (err) => {
  console.error("[httpServer]", err?.message || String(err));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`HTTP server ${PORT} portda ishga tushdi!`);
});

const bot = new Telegraf(BOT_TOKEN);

// --- KARTALAR TURLARI (RARITY) ---
const RARITIES = {
  common: { label: "Oddiy (Common)", tier: "common", sellPrice: 20, catchBonus: 5, weight: 40 },
  uncommon: { label: "Nozik (Uncommon)", tier: "uncommon", sellPrice: 35, catchBonus: 10, weight: 25 },
  rare: { label: "Nodir (Rare)", tier: "rare", sellPrice: 60, catchBonus: 20, weight: 18 },
  legendary: { label: "Afsonaviy (Legendary)", tier: "legendary", sellPrice: 250, catchBonus: 50, weight: 9 },
  limited: { label: "Cheklangan (Limited)", tier: "limited", sellPrice: 350, catchBonus: 75, weight: 5 },
  mythic: { label: "Mifik (Mythic)", tier: "mythic", sellPrice: 500, catchBonus: 120, weight: 3 },
};

const RARE_PLUS_TIERS = new Set(["rare", "legendary", "limited", "mythic"]);
const HIGH_RARITY_ANNOUNCE = new Set(["legendary", "limited", "mythic"]);

// --- DO'KON SANDIQLARI ---
const SHOP_CHESTS = {
  wood: {
    id: "wood",
    name: "📦 Oddiy Qor Sandiq",
    price: 100,
    desc: "Common, Uncommon, Rare, Legendary, Limited, Mythic",
    weights: { common: 50, uncommon: 25, rare: 15, legendary: 6, limited: 3, mythic: 1 },
  },
  silver: {
    id: "silver",
    name: "🧊 Kumush Muz Sandiq",
    price: 250,
    desc: "Uncommon, Rare, Legendary, Limited, Mythic",
    weights: { common: 0, uncommon: 30, rare: 40, legendary: 18, limited: 8, mythic: 4 },
  },
  royal: {
    id: "royal",
    name: "👑 Qorbobo Oltin Sandig‘i",
    price: 500,
    desc: "Rare, Legendary, Limited, Mythic",
    weights: { common: 0, uncommon: 0, rare: 35, legendary: 35, limited: 18, mythic: 12 },
  },
};

const SPAWN_TIMEOUT_MS = 7 * 60 * 1000; // 7 daqiqa
const TRADE_TIMEOUT_MS = 15 * 60 * 1000; // 15 daqiqa
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 soat
const DAILY_BONUS_COINS = 75;
const FULL_COLLECTION_REWARD_COINS = 1000;
const RARE_PLUS_REWARD_COINS = 300;
const MIN_SPAWN_EVERY = 5;
const MAX_SPAWN_EVERY = 500;

// --- MONGODB SXEMALARI ---
const cardSchema = new mongoose.Schema(
  {
    cardId: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    rarityKey: {
      type: String,
      enum: Object.keys(RARITIES),
      required: true,
    },
    rarityLabel: { type: String, required: true },
    grabName: { type: String, required: true, lowercase: true, trim: true },
    photoFileId: { type: String, default: null },
  },
  { timestamps: true }
);

const userSchema = new mongoose.Schema(
  {
    userId: { type: Number, required: true },
    chatId: { type: Number, required: true },
    fullName: { type: String, required: true },
    coins: { type: Number, default: 0, min: 0 },
    dailyMsgs: { type: Number, default: 0 },
    lastDailyAt: { type: Date, default: null },
    lastRewardDate: { type: String, default: null },
    collectionRewardClaimed: { type: Boolean, default: false },
    rarePlusRewardClaimed: { type: Boolean, default: false },
    cards: [
      {
        cardId: String,
        cardName: String,
        rarity: String,
      },
    ],
  },
  { timestamps: true }
);

userSchema.index({ userId: 1, chatId: 1 }, { unique: true });

const chatCounterSchema = new mongoose.Schema(
  {
    chatId: { type: Number, required: true, unique: true },
    title: { type: String, default: "Noma'lum guruh" },
    paused: { type: Boolean, default: false },
    botActive: { type: Boolean, default: true },
    spawnCount: { type: Number, default: 0 },
    giftCount: { type: Number, default: 0 },
    customSpawnEvery: { type: Number, default: null },
  },
  { timestamps: true }
);

const activeSpawnSchema = new mongoose.Schema({
  chatId: { type: Number, required: true, unique: true },
  card: {
    cardId: String,
    name: String,
    rarityKey: String,
    rarityLabel: String,
    grabName: String,
    photoFileId: { type: String, default: null },
  },
  messageId: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
});

const tradeSchema = new mongoose.Schema(
  {
    chatId: { type: Number, required: true },
    fromUserId: { type: Number, required: true },
    fromUserName: { type: String, required: true },
    fromCardId: { type: String, required: true },
    toUserId: { type: Number, required: true },
    toUserName: { type: String, required: true },
    toCardId: { type: String, required: true },
    status: {
      type: String,
      enum: ["pending", "accepted", "declined", "expired"],
      default: "pending",
    },
    expiresAt: { type: Date, default: () => new Date(Date.now() + TRADE_TIMEOUT_MS) },
  },
  { timestamps: true }
);

const marketListingSchema = new mongoose.Schema(
  {
    chatId: { type: Number, required: true },
    sellerId: { type: Number, required: true },
    sellerName: { type: String, required: true },
    cardId: { type: String, required: true },
    cardName: { type: String, required: true },
    rarity: { type: String, required: true },
    price: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ["active", "sold", "cancelled"],
      default: "active",
    },
  },
  { timestamps: true }
);

const gameConfigSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  spawnEvery: { type: Number, default: 30 },
  giftEvery: { type: Number, default: 50 },
  dailyRewardCoins: { type: Number, default: 200 },
});

const CardModel = mongoose.model("Card", cardSchema);
const User = mongoose.model("User", userSchema);
const ChatCounter = mongoose.model("ChatCounter", chatCounterSchema);
const ActiveSpawn = mongoose.model("ActiveSpawn", activeSpawnSchema);
const Trade = mongoose.model("Trade", tradeSchema);
const MarketListing = mongoose.model("MarketListing", marketListingSchema);
const GameConfig = mongoose.model("GameConfig", gameConfigSchema);

// --- XOTIRA HOLATLARI ---
const activeSpawns = new Map(); // chatId -> { card, messageId, timer }
const adminStates = new Map(); // adminUserId -> { step, data }
const recentErrors = [];

function logError(context, err) {
  const msg = err?.message || String(err);
  console.error(`[${context}]`, msg);
  recentErrors.unshift({
    time: new Date().toLocaleString("uz-UZ", { timeZone: "Asia/Tashkent" }),
    context,
    message: msg,
  });
  if (recentErrors.length > 10) {
    recentErrors.pop();
  }
}

// --- TRANZAKSIYALAR ---
// MongoDB tranzaksiyalari faqat replica set / mongos da ishlaydi.
// Oddiy (standalone) mongod da xato beradi — shu holatda kod tranzaksiyasiz davom etadi,
// aks holda /santa, /shop va /market butunlay ishlamay qoladi.
let transactionsSupported = true;

function isTransactionUnsupported(err) {
  const msg = String(err?.message || "");
  return (
    err?.code === 20 ||
    err?.codeName === "IllegalOperation" ||
    /Transaction numbers are only allowed/i.test(msg) ||
    /Transaction API error/i.test(msg) ||
    /does not support sessions/i.test(msg) ||
    /replica set/i.test(msg)
  );
}

async function runInTransaction(work) {
  if (!transactionsSupported) {
    return work(null);
  }

  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isTransactionUnsupported(err)) {
      transactionsSupported = false;
      logError("transactions", err);
      return work(null);
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

async function getAllCards() {
  return CardModel.find().sort({ createdAt: 1 });
}

async function getCardById(cardId) {
  return CardModel.findOne({ cardId });
}

function getCardSellPrice(cardDoc) {
  return RARITIES[cardDoc.rarityKey]?.sellPrice || 20;
}

function getCardCatchBonus(cardDoc) {
  return RARITIES[cardDoc.rarityKey]?.catchBonus || 5;
}

async function getConfig() {
  let cfg = await GameConfig.findOne({ key: "main" });
  if (!cfg) {
    cfg = await GameConfig.create({
      key: "main",
      spawnEvery: 30,
      giftEvery: 50,
      dailyRewardCoins: 200,
    });
  }
  return cfg;
}

function getEffectiveSpawnEvery(cfg, counter) {
  if (counter?.customSpawnEvery && Number.isInteger(counter.customSpawnEvery)) {
    return counter.customSpawnEvery;
  }
  return cfg.spawnEvery;
}

function randomItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

async function rollCardFromWeights(weights) {
  const cards = await getAllCards();
  if (cards.length === 0) return null;

  const available = Object.entries(weights)
    .map(([rarityKey, weight]) => ({
      rarityKey,
      weight,
      pool: cards.filter((card) => card.rarityKey === rarityKey),
    }))
    .filter((entry) => entry.weight > 0 && entry.pool.length > 0);
  const totalWeight = available.reduce((sum, entry) => sum + entry.weight, 0);
  if (totalWeight <= 0) return null;

  const roll = Math.random() * totalWeight;
  let cumulative = 0;
  for (const entry of available) {
    cumulative += entry.weight;
    if (roll < cumulative) {
      return randomItem(entry.pool);
    }
  }
  return randomItem(available[available.length - 1].pool);
}

function getFullName(user) {
  return [user?.first_name, user?.last_name].filter(Boolean).join(" ") || user?.username || "O‘yinchi";
}

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const TG_MESSAGE_LIMIT = 3800;

// Telegram bitta xabarda 4096 belgidan ko‘p matn qabul qilmaydi.
// Matnni "\n\n" (yoki qator) chegaralarida bo‘lib yuboramiz — HTML teglari buzilmaydi.
function splitMessage(text, limit = TG_MESSAGE_LIMIT) {
  const parts = [];
  let rest = String(text ?? "");

  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit * 0.5) cut = limit;

    const chunk = rest.slice(0, cut).trimEnd();
    if (chunk.length > 0) parts.push(chunk);
    rest = rest.slice(cut).replace(/^\n+/, "");
  }

  if (rest.trim().length > 0) parts.push(rest);
  return parts.length > 0 ? parts : [""];
}

async function replyLong(ctx, text, extra = {}) {
  for (const part of splitMessage(text)) {
    await ctx.reply(part, extra);
  }
}

function isGroupChat(ctx) {
  return Boolean(ctx.chat && ["group", "supergroup"].includes(ctx.chat.type));
}

async function isGroupAdmin(ctx) {
  if (!isGroupChat(ctx) || !ctx.from) return false;
  if (isAdmin(ctx)) return true;
  try {
    const member = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
    return ["creator", "administrator"].includes(member.status);
  } catch {
    return false;
  }
}

async function notifyChannelCardEvent(actionType, cardData) {
  if (!CHANNEL_ID || !cardData) return;

  const titles = {
    added: "🆕 <b>Yangi karta qo‘shildi!</b>",
    edited: "✏️ <b>Karta tahrirlandi!</b>",
    deleted: "🗑 <b>Karta o‘chirildi!</b>",
  };

  const caption =
    `${titles[actionType] || "🃏 <b>Karta yangilandi!</b>"}\n\n` +
    `🃏 Karta nomi: <b>${escapeHtml(cardData.name)}</b>\n` +
    `🆔 ID: <code>${escapeHtml(cardData.cardId)}</code>\n` +
    `✨ Turi: <b>${escapeHtml(cardData.rarityLabel)}</b>\n` +
    `🎯 Tutib olish: <code>/santa ${escapeHtml(cardData.grabName)}</code>`;

  try {
    if (cardData.photoFileId) {
      await bot.telegram.sendPhoto(CHANNEL_ID, cardData.photoFileId, {
        caption,
        parse_mode: "HTML",
      });
    } else {
      await bot.telegram.sendMessage(CHANNEL_ID, caption, {
        parse_mode: "HTML",
      });
    }
  } catch (err) {
    logError(`notifyChannelCardEvent:${actionType}`, err);
  }
}

function hasCard(userDoc, cardId) {
  return Boolean(userDoc && userDoc.cards.some((c) => c.cardId === cardId));
}

function removeOneCard(userDoc, cardId) {
  const idx = userDoc.cards.findIndex((c) => c.cardId === cardId);
  if (idx === -1) return false;
  userDoc.cards.splice(idx, 1);
  return true;
}

function isAdmin(ctx) {
  return Boolean(ADMIN_ID && ctx.from && ctx.from.id === ADMIN_ID);
}

function slugifyId(text) {
  const slug = String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  // Telegram callback_data 64 baytdan oshmasligi kerak:
  // "sell_card:<id>:<userId>" va "adm:editcard:<id>" shu chegaraga sig‘ishi uchun qisqartiramiz.
  return (slug || `card_${Date.now()}`).slice(0, 20);
}

async function checkAndGrantCollectionReward(userDoc, chatId) {
  if (!userDoc) return;

  const allCards = await getAllCards();
  if (allCards.length === 0) return;

  const ownedSet = new Set(userDoc.cards.map((c) => c.cardId));
  let changed = false;

  if (!userDoc.rarePlusRewardClaimed) {
    const rarePlusCards = allCards.filter((c) => RARE_PLUS_TIERS.has(c.rarityKey));
    if (rarePlusCards.length > 0 && rarePlusCards.every((c) => ownedSet.has(c.cardId))) {
      userDoc.rarePlusRewardClaimed = true;
      userDoc.coins += RARE_PLUS_REWARD_COINS;
      changed = true;

      try {
        await bot.telegram.sendMessage(
          chatId,
          `✨ <b>NODIR+ TO‘PLAM MUKOFOTI!</b>\n\n` +
            `🎅 <a href="tg://user?id=${userDoc.userId}">${escapeHtml(userDoc.fullName)}</a> barcha <b>Rare+ (${rarePlusCards.length} ta)</b> kartalarni yig‘di!\n` +
            `💰 Mukofot: <b>+${RARE_PLUS_REWARD_COINS} coin</b>`,
          { parse_mode: "HTML" }
        );
      } catch (err) {
        logError("rarePlusRewardNotify", err);
      }
    }
  }

  if (!userDoc.collectionRewardClaimed && allCards.every((c) => ownedSet.has(c.cardId))) {
    userDoc.collectionRewardClaimed = true;
    userDoc.coins += FULL_COLLECTION_REWARD_COINS;
    changed = true;

    try {
      await bot.telegram.sendMessage(
        chatId,
        `🏆 <b>TABRIKLAYMIZ! TO‘LIQ KOLLEKSIYA MUKOFOTI!</b>\n\n` +
          `🎅 <a href="tg://user?id=${userDoc.userId}">${escapeHtml(userDoc.fullName)}</a> bazadagi barcha <b>${allCards.length} ta</b> kartani yig‘di!\n` +
          `💰 Mukofot: <b>+${FULL_COLLECTION_REWARD_COINS} coin</b>`,
        { parse_mode: "HTML" }
      );
    } catch (err) {
      logError("collectionRewardNotify", err);
    }
  }

  if (changed) {
    await userDoc.save();
  }
}

async function clearActiveSpawn(chatId) {
  const existing = activeSpawns.get(chatId);
  if (existing?.timer) {
    clearTimeout(existing.timer);
  }
  activeSpawns.delete(chatId);
  await ActiveSpawn.deleteOne({ chatId });
}

function scheduleSpawnExpiry(chatId, spawn) {
  const timer = setTimeout(async () => {
    const current = activeSpawns.get(chatId);
    if (!current || current.messageId !== spawn.messageId) return;
    activeSpawns.delete(chatId);

    try {
      const deleted = await ActiveSpawn.deleteOne({ chatId, messageId: spawn.messageId });
      if (deleted.deletedCount > 0) {
        await bot.telegram.sendMessage(
          chatId,
          "💨 Spawn bo‘lgan kartani hech kim tutib ololmadi va u qor bo‘ronida ko‘rinmay ketdi!",
          { parse_mode: "HTML" }
        );
      }
    } catch (err) {
      logError(`spawnTimeout:${chatId}`, err);
    }
  }, Math.max(0, new Date(spawn.expiresAt).getTime() - Date.now()));

  activeSpawns.set(chatId, { card: spawn.card, messageId: spawn.messageId, expiresAt: spawn.expiresAt, timer });
}

async function restoreActiveSpawns() {
  const now = new Date();
  await ActiveSpawn.deleteMany({ expiresAt: { $lte: now } });
  const pending = await ActiveSpawn.find({ expiresAt: { $gt: now } }).lean();
  for (const spawn of pending) scheduleSpawnExpiry(spawn.chatId, spawn);
}

// Guruhga karta spawn qilish (ism ko'rsatilmaydi)
async function triggerSpawnInChat(chatId, customCard = null) {
  const cards = await getAllCards();
  const cardObj = customCard || randomItem(cards);
  if (!cardObj) return null;

  await clearActiveSpawn(chatId);
  const card = cardObj.toObject ? cardObj.toObject() : cardObj;

  if (HIGH_RARITY_ANNOUNCE.has(card.rarityKey)) {
    try {
      await bot.telegram.sendMessage(
        chatId,
        `🚨 <b>DIQQAT! YUQORI DARAJALI KARTA PAYDO BO‘LDI!</b>\n` +
          `✨ Turi: <i>${escapeHtml(card.rarityLabel)}</i> — ismini topib, tezroq <code>/santa &lt;ism&gt;</code> deb yozing!`,
        { parse_mode: "HTML" }
      );
    } catch (err) {
      logError(`highRarityAnnounce:${chatId}`, err);
    }
  }

  const caption =
    `❄️ <b>Yovvoyi Rojdestvo kartasi paydo bo‘ldi!</b>\n\n` +
    `✨ Turi: <b>${escapeHtml(card.rarityLabel)}</b>\n` +
    `⏳ Vaqt: <b>7 daqiqa</b>\n\n` +
    `Karta ismini topib tutib olish uchun yozing:\n` +
    `<code>/santa &lt;ism&gt;</code>`;

  let sentMsg;
  if (card.photoFileId) {
    sentMsg = await bot.telegram.sendPhoto(chatId, card.photoFileId, {
      caption,
      parse_mode: "HTML",
    });
  } else {
    sentMsg = await bot.telegram.sendMessage(chatId, caption, {
      parse_mode: "HTML",
    });
  }

  const spawn = {
    chatId,
    card,
    messageId: sentMsg.message_id,
    expiresAt: new Date(Date.now() + SPAWN_TIMEOUT_MS),
  };
  await ActiveSpawn.findOneAndUpdate(
    { chatId },
    { $set: { card, messageId: spawn.messageId, expiresAt: spawn.expiresAt } },
    { upsert: true }
  );
  scheduleSpawnExpiry(chatId, spawn);

  return card;
}

async function triggerGiftInChat(chatId) {
  let activeUsers = await User.find({ chatId, dailyMsgs: { $gt: 0 } });
  if (activeUsers.length === 0) {
    activeUsers = await User.find({ chatId });
  }
  if (activeUsers.length === 0) return null;

  const cards = await getAllCards();
  if (cards.length === 0) return null;

  const luckyUser = randomItem(activeUsers);
  const giftCard = randomItem(cards);

  luckyUser.cards.push({
    cardId: giftCard.cardId,
    cardName: giftCard.name,
    rarity: giftCard.rarityLabel,
  });
  await luckyUser.save();
  await checkAndGrantCollectionReward(luckyUser, chatId);

  await bot.telegram.sendMessage(
    chatId,
    `🎅 <b>Qorboboning tasodifiy sovg‘asi!</b>\n\n` +
      `Omadli ishtirokchi: <a href="tg://user?id=${luckyUser.userId}">${escapeHtml(luckyUser.fullName)}</a>\n` +
      `Sovg‘a karta: <b>${escapeHtml(giftCard.name)}</b> (${escapeHtml(giftCard.rarityLabel)}) 🎁`,
    { parse_mode: "HTML" }
  );

  return { luckyUser, giftCard };
}

// --- BOTNING GURUHDAGI HOLATINI KUZATISH ---
bot.on("my_chat_member", async (ctx) => {
  const chat = ctx.chat;
  if (!chat || !["group", "supergroup"].includes(chat.type)) return;

  const newStatus = ctx.myChatMember?.new_chat_member?.status;
  const isNowActive = newStatus === "member" || newStatus === "administrator";

  try {
    await ChatCounter.findOneAndUpdate(
      { chatId: chat.id },
      {
        $set: {
          title: chat.title || "Guruh",
          botActive: isNowActive,
        },
      },
      { upsert: true }
    );

    if (newStatus === "kicked" || newStatus === "left") {
      await clearActiveSpawn(chat.id);
      logError("my_chat_member", `Bot guruhdan chiqarildi yoki tark etdi: ${chat.title} (${chat.id})`);
    }
  } catch (err) {
    logError("my_chat_member_db", err);
  }
});

// --- GURUH ADMINI UCHUN SPAWN ORALIG'INI SOZLASH (/setspawn) ---
bot.command("setspawn", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Bu buyruq guruh ichida ishlaydi!");
  }
  if (!(await isGroupAdmin(ctx))) {
    return ctx.reply("Bu buyruq faqat guruh administratorlari uchun.");
  }

  const parts = ctx.message.text.trim().split(/\s+/);
  const raw = parts[1];
  const counter = await ChatCounter.findOneAndUpdate(
    { chatId: ctx.chat.id },
    { $set: { title: ctx.chat.title || "Guruh", botActive: true } },
    { upsert: true, returnDocument: "after" }
  );

  if (!raw) {
    const cfg = await getConfig();
    const current = getEffectiveSpawnEvery(cfg, counter);
    return ctx.reply(
      `⚙️ Guruhda karta spawn oralig‘i: <b>${current} xabar</b> ${counter.customSpawnEvery ? "(guruh sozlamasi)" : "(global)"}\n` +
        `O‘zgartirish: <code>/setspawn &lt;${MIN_SPAWN_EVERY}..${MAX_SPAWN_EVERY}&gt;</code> yoki <code>/setspawn reset</code>`,
      { parse_mode: "HTML" }
    );
  }

  if (raw.toLowerCase() === "reset") {
    counter.customSpawnEvery = null;
    counter.spawnCount = 0;
    await counter.save();
    const cfg = await getConfig();
    return ctx.reply(`♻️ Guruh spawn oralig‘i global qiymatga qaytarildi: <b>${cfg.spawnEvery} xabar</b>.`, {
      parse_mode: "HTML",
    });
  }

  const num = Number(raw);
  if (!Number.isInteger(num) || num < MIN_SPAWN_EVERY || num > MAX_SPAWN_EVERY) {
    return ctx.reply(
      `Son <b>${MIN_SPAWN_EVERY}</b> dan <b>${MAX_SPAWN_EVERY}</b> gacha butun son bo‘lishi kerak!`,
      { parse_mode: "HTML" }
    );
  }

  counter.customSpawnEvery = num;
  counter.spawnCount = 0;
  await counter.save();

  return ctx.reply(`✅ Guruhda karta spawn oralig‘i <b>${num} xabar</b> etib belgilandi!`, {
    parse_mode: "HTML",
  });
});

// --- KARTANI /santa <ism> ORQALI TUTIB OLISH VA PROFILGA QO'SHISH ---
bot.command("santa", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Bu buyruq guruh ichida ishlaydi!");
  }
  if (!ctx.from || ctx.from.is_bot) return;

  const chatId = ctx.chat.id;
  const active = activeSpawns.get(chatId) || await ActiveSpawn.findOne({ chatId, expiresAt: { $gt: new Date() } }).lean();

  if (!active) {
    return ctx.reply("Hozir guruhda tutib olinadigan karta yo‘q.");
  }

  const spawnedCard = active.card;
  const parts = ctx.message.text.trim().split(/\s+/);
  const typedName = parts.slice(1).join(" ").trim().toLowerCase();

  if (!typedName) {
    return ctx.reply("Karta ismini yozing! Masalan: <code>/santa &lt;ism&gt;</code>", { parse_mode: "HTML" });
  }

  const expectedGrabName = String(spawnedCard.grabName || "").trim().toLowerCase();
  const expectedHeroName = String(spawnedCard.name || "").trim().toLowerCase();

  if (typedName !== expectedGrabName && typedName !== expectedHeroName) {
    return ctx.reply("❌ Noto‘g‘ri ism! Qayta urinib ko‘ring.", { parse_mode: "HTML" });
  }

  let updatedUser;
  let claimed = false;
  const fullName = getFullName(ctx.from);
  const catchBonus = getCardCatchBonus(spawnedCard);
  await runInTransaction(async (session) => {
    const deleteQuery = ActiveSpawn.findOneAndDelete({
      chatId,
      messageId: active.messageId,
      expiresAt: { $gt: new Date() },
    });
    if (session) deleteQuery.session(session);
    const claimedSpawn = await deleteQuery;
    if (!claimedSpawn) return;
    claimed = true;

    const counterUpdate = ChatCounter.findOneAndUpdate({ chatId }, { $set: { spawnCount: 0 } });
    if (session) counterUpdate.session(session);
    await counterUpdate;

    updatedUser = await User.findOneAndUpdate(
      { userId: ctx.from.id, chatId },
      {
        $setOnInsert: { dailyMsgs: 0 },
        $set: { fullName },
        $inc: { coins: catchBonus },
        $push: { cards: { cardId: spawnedCard.cardId, cardName: spawnedCard.name, rarity: spawnedCard.rarityLabel } },
      },
      { upsert: true, returnDocument: "after", session: session || undefined }
    );
  });

  if (!claimed || !updatedUser) {
    const local = activeSpawns.get(chatId);
    if (local?.timer) clearTimeout(local.timer);
    activeSpawns.delete(chatId);
    return ctx.reply("Bu karta allaqachon tutib olindi yoki vaqti tugadi.");
  }
  const local = activeSpawns.get(chatId);
  if (local?.timer) clearTimeout(local.timer);
  activeSpawns.delete(chatId);

  await ctx.reply(
    `🎉 Tabriklaymiz! <b>${escapeHtml(fullName)}</b> kartani birinchi bo‘lib tutib oldi va profiliga qo‘shildi!\n\n` +
      `🃏 Qahramon: <b>${escapeHtml(spawnedCard.name)}</b>\n` +
      `✨ Turi: <b>${escapeHtml(spawnedCard.rarityLabel)}</b>\n` +
      `💰 Tutish bonusi: <b>+${catchBonus} coin</b> (Balans: <b>${updatedUser.coins}</b>)\n` +
      `🎄 Profilni ko‘rish: <code>/christmas</code>`,
    { parse_mode: "HTML" }
  );

  await checkAndGrantCollectionReward(updatedUser, chatId);
});

// --- QOIDALAR (/rules) ---
bot.command("rules", async (ctx) => {
  const cfg = await getConfig();
  let spawnEveryText = `${cfg.spawnEvery} ta`;
  if (isGroupChat(ctx)) {
    const counter = await ChatCounter.findOne({ chatId: ctx.chat.id });
    spawnEveryText = `${getEffectiveSpawnEvery(cfg, counter)} ta`;
  }

  await ctx.reply(
    `📜 <b>Christmas Games — Qoidalar va Buyruqlar</b>\n\n` +
      `1️⃣ <b>Karta spawn:</b> Karta olinmaguncha yangisi tushmaydi. Karta olingach, har <b>${spawnEveryText}</b> xabarda yangi karta tushadi (7 daqiqa ichida <code>/santa &lt;ism&gt;</code> deb tutib oling).\n` +
      `2️⃣ <b>Tasodifiy sovg‘a:</b> Har <b>${cfg.giftEvery} ta</b> xabarda faol o‘yinchiga sovg‘a karta beriladi.\n` +
      `3️⃣ <b>21:00 Reyting:</b> Har kuni soat 21:00 da eng faol <b>Top 5</b> o‘yinchiga <b>+${cfg.dailyRewardCoins} coin</b> beriladi.\n` +
      `4️⃣ <b>To‘plam mukofotlari:</b> Barcha <b>Rare+</b> kartalarga <b>+${RARE_PLUS_REWARD_COINS} coin</b>, barcha kartalarga <b>+${FULL_COLLECTION_REWARD_COINS} coin</b>!\n\n` +
      `📌 <b>Asosiy buyruqlar:</b>\n` +
      `• /christmas — profil, coinlar va kartalar\n` +
      `• /cards — barcha kartalar katalogi\n` +
      `• /daily — har 24 soatda kunlik bonus (+${DAILY_BONUS_COINS} coin)\n` +
      `• /shop — sandiq sotib olish\n` +
      `• /market — o‘yinchilar bozori (karta sotish/olish)\n` +
      `• /sell — bitta kartani sotish\n` +
      `• /sell_dupes — ortiqcha dublikat kartalarni sotish\n` +
      `• /gift <code>&lt;karta_id&gt;</code> — Reply orqali boshqaga karta sovg‘a qilish\n` +
      `• /trade <code>&lt;sizning_id&gt;</code> <code>&lt;uning_id&gt;</code> — Reply orqali karta almashtirish\n` +
      `• /setspawn <code>&lt;son&gt;</code> — guruh admini uchun spawn oralig‘i\n` +
      `• /top — bugungi faollar reytingi`,
    { parse_mode: "HTML" }
  );
});

// --- KARTALAR KATALOGI (/cards) ---
bot.command("cards", async (ctx) => {
  const allCards = await getAllCards();
  if (allCards.length === 0) {
    return ctx.reply("Bazadagi kartalar hali qo‘shilmagan.");
  }

  let ownedSet = new Set();
  if (isGroupChat(ctx) && ctx.from) {
    const userDoc = await User.findOne({ userId: ctx.from.id, chatId: ctx.chat.id });
    if (userDoc) {
      ownedSet = new Set(userDoc.cards.map((c) => c.cardId));
    }
  }

  let text = `🃏 <b>Christmas Games — Kartalar Katalogi (${allCards.length} ta)</b>\n\n`;
  allCards.forEach((c, idx) => {
    const mark = ownedSet.has(c.cardId) ? "✅" : "▫️";
    const bonus = getCardCatchBonus(c);
    text +=
      `${idx + 1}. ${mark} <b>${escapeHtml(c.name)}</b> (<code>${escapeHtml(c.cardId)}</code>)\n` +
      `└ Turi: <b>${escapeHtml(c.rarityLabel)}</b> | Bonus: <b>+${bonus}</b> | <code>/santa ${escapeHtml(c.grabName)}</code>\n\n`;
  });

  // Katalog 4096 belgidan oshib ketishi mumkin — bo‘lib yuboramiz.
  await replyLong(ctx, text, { parse_mode: "HTML" });
});

// --- KUNLIK BONUS (/daily) ---
bot.command("daily", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Kunlik bonusni olish uchun guruh ichida /daily yozing!");
  }
  if (!ctx.from || ctx.from.is_bot) return;

  const chatId = ctx.chat.id;
  const userId = ctx.from.id;
  const fullName = getFullName(ctx.from);
  const now = Date.now();

  // Ensure the user row exists, then claim the cooldown with one atomic update.
  // Two simultaneous /daily requests cannot both pass this filter.
  try {
    await User.updateOne(
      { userId, chatId },
      { $setOnInsert: { fullName, coins: 0, dailyMsgs: 0, cards: [] } },
      { upsert: true }
    );
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }

  const cutoff = new Date(now - DAILY_COOLDOWN_MS);
  const userDoc = await User.findOneAndUpdate(
    {
      userId,
      chatId,
      $or: [{ lastDailyAt: null }, { lastDailyAt: { $lte: cutoff } }],
    },
    { $set: { fullName, lastDailyAt: new Date(now) }, $inc: { coins: DAILY_BONUS_COINS } },
    { returnDocument: "after" }
  );

  if (!userDoc) {
    const existing = await User.findOne({ userId, chatId }).select("lastDailyAt");
    const remainingMs = Math.max(0, DAILY_COOLDOWN_MS - (now - new Date(existing?.lastDailyAt || now).getTime()));
    const hours = Math.floor(remainingMs / (1000 * 60 * 60));
    const minutes = Math.floor((remainingMs % (1000 * 60 * 60)) / (1000 * 60));
    return ctx.reply(
      `⏳ Siz bugungi kunlik bonusni olgansiz!\nKeyingi bonusga: <b>${hours} soat ${minutes} daqiqa</b> qoldi.`,
      { parse_mode: "HTML" }
    );
  }

  await ctx.reply(
    `🎁 <b>Kunlik bonus olindi!</b>\n\n` +
      `🎅 <b>${escapeHtml(fullName)}</b> ga <b>+${DAILY_BONUS_COINS} coin</b> berildi!\n` +
      `💰 Joriy balans: <b>${userDoc.coins} coin</b>`,
    { parse_mode: "HTML" }
  );
});

// --- KARTA SOVG'A QILISH (/gift) ---
bot.command("gift", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Karta sovg‘a qilish uchun guruh ichida foydalanuvchi xabariga Reply qilib /gift yozing!");
  }

  const replyUser = ctx.message.reply_to_message?.from;
  if (!replyUser || replyUser.is_bot || replyUser.id === ctx.from.id) {
    return ctx.reply(
      "Karta sovg‘a qilish uchun boshqa foydalanuvchi xabariga <b>Reply</b> qilib yozing:\n" +
        "<code>/gift &lt;karta_id&gt;</code> (masalan: <code>/gift rudolf</code>)",
      { parse_mode: "HTML" }
    );
  }

  const parts = ctx.message.text.trim().split(/\s+/);
  const cardId = (parts[1] || "").toLowerCase();
  const cardDoc = await getCardById(cardId);

  if (!cardDoc) {
    return ctx.reply("Noto‘g‘ri karta ID! Katalog uchun <code>/cards</code> buyrug‘ini yozing.", {
      parse_mode: "HTML",
    });
  }

  const chatId = ctx.chat.id;
  const senderDoc = await User.findOne({ userId: ctx.from.id, chatId });

  if (!hasCard(senderDoc, cardId)) {
    return ctx.reply(`Sizda <b>${escapeHtml(cardDoc.name)}</b> kartasi yo‘q!`, { parse_mode: "HTML" });
  }

  removeOneCard(senderDoc, cardId);
  await senderDoc.save();

  const receiverName = getFullName(replyUser);
  let receiverDoc;
  try {
    receiverDoc = await User.findOneAndUpdate(
      { userId: replyUser.id, chatId },
      {
        $setOnInsert: { coins: 0, dailyMsgs: 0 },
        $set: { fullName: receiverName },
        $push: {
          cards: {
            cardId: cardDoc.cardId,
            cardName: cardDoc.name,
            rarity: cardDoc.rarityLabel,
          },
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  } catch (err) {
    // Qabul qiluvchiga yozib bo‘lmadi — kartani yuboruvchiga qaytaramiz (karta yo‘qolmasin).
    senderDoc.cards.push({ cardId: cardDoc.cardId, cardName: cardDoc.name, rarity: cardDoc.rarityLabel });
    await senderDoc.save();
    logError("gift:rollback", err);
    return ctx.reply("Sovg‘a yuborishda xatolik yuz berdi. Karta sizga qaytarildi.");
  }

  await ctx.reply(
    `🎁 <b>Sovg‘a topshirildi!</b>\n\n` +
      `<b>${escapeHtml(getFullName(ctx.from))}</b> ➔ <b>${escapeHtml(receiverName)}</b>\n` +
      `🃏 Karta: <b>${escapeHtml(cardDoc.name)}</b> (${escapeHtml(cardDoc.rarityLabel)})`,
    { parse_mode: "HTML" }
  );

  await checkAndGrantCollectionReward(receiverDoc, chatId);
});

// --- O'YINCHILAR BOZORI (/market) ---
bot.command("market", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Bozordan foydalanish uchun guruh ichida /market yozing!");
  }

  const parts = ctx.message.text.trim().split(/\s+/);
  const sub = (parts[1] || "").toLowerCase();
  const chatId = ctx.chat.id;

  if (!sub || sub === "list") {
    const listings = await MarketListing.find({ chatId, status: "active" }).sort({ createdAt: -1 }).limit(10);
    if (listings.length === 0) {
      return ctx.reply(
        "🏪 <b>Guruh bozori hozircha bo‘sh.</b>\n\n" +
          "Karta qo‘yish: <code>/market sell &lt;karta_id&gt; &lt;narx&gt;</code>\n" +
          "Sotib olish: <code>/market buy &lt;lot_id&gt;</code>\n" +
          "Bekor qilish: <code>/market cancel &lt;lot_id&gt;</code>",
        { parse_mode: "HTML" }
      );
    }

    let text = "🏪 <b>Guruh Kartalar Bozori (oxirgi 10 ta):</b>\n\n";
    for (const item of listings) {
      text +=
        `• Lot <code>${item._id}</code> — <b>${escapeHtml(item.cardName)}</b> (<i>${escapeHtml(item.rarity)}</i>)\n` +
        `  Sotuvchi: <b>${escapeHtml(item.sellerName)}</b> | Narx: <b>${item.price} coin</b>\n` +
        `  Olish: <code>/market buy ${item._id}</code>\n\n`;
    }

    return ctx.reply(text, { parse_mode: "HTML" });
  }

  if (sub === "sell") {
    const cardId = (parts[2] || "").toLowerCase();
    const price = Number(parts[3]);
    if (!cardId || !Number.isInteger(price) || price < 1 || price > 100000) {
      return ctx.reply(
        "Foydalanish: <code>/market sell &lt;karta_id&gt; &lt;narx&gt;</code> (masalan: <code>/market sell elf 50</code>)",
        { parse_mode: "HTML" }
      );
    }

    const cardDoc = await getCardById(cardId);
    if (!cardDoc) {
      return ctx.reply(`Noto‘g‘ri karta ID: <code>${escapeHtml(cardId)}</code>`, { parse_mode: "HTML" });
    }

    let listing;
    try {
      await runInTransaction(async (session) => {
        const sellerQuery = User.findOne({ userId: ctx.from.id, chatId });
        if (session) sellerQuery.session(session);
        const sellerDoc = await sellerQuery;
        if (!hasCard(sellerDoc, cardId)) {
          const err = new Error("NO_CARD");
          err.code = "NO_CARD";
          throw err;
        }

        removeOneCard(sellerDoc, cardId);
        await sellerDoc.save({ session: session || undefined });
        [listing] = await MarketListing.create(
          [{
            chatId,
            sellerId: ctx.from.id,
            sellerName: getFullName(ctx.from),
            cardId: cardDoc.cardId,
            cardName: cardDoc.name,
            rarity: cardDoc.rarityLabel,
            price,
            status: "active",
          }],
          { session: session || undefined }
        );
      });
    } catch (err) {
      if (err?.code === "NO_CARD") {
        return ctx.reply(`Sizda <b>${escapeHtml(cardDoc.name)}</b> kartasi yo‘q!`, { parse_mode: "HTML" });
      }
      throw err;
    }

    return ctx.reply(
      `🏷 Karta bozorga qo‘yildi!\n` +
        `• Lot ID: <code>${listing._id}</code>\n` +
        `• Karta: <b>${escapeHtml(cardDoc.name)}</b>\n` +
        `• Narx: <b>${price} coin</b>`,
      { parse_mode: "HTML" }
    );
  }

  if (sub === "buy") {
    const lotId = parts[2] || "";
    if (!mongoose.Types.ObjectId.isValid(lotId)) {
      return ctx.reply("Noto‘g‘ri Lot ID! Ro‘yxat uchun <code>/market</code> yozing.", { parse_mode: "HTML" });
    }

    let result;
    await runInTransaction(async (session) => {
      result = { type: "missing" };
      const listingQuery = MarketListing.findOne({ _id: lotId, chatId, status: "active" });
      if (session) listingQuery.session(session);
      const listing = await listingQuery;
      if (!listing) return;
      if (listing.sellerId === ctx.from.id) {
        result = { type: "self" };
        return;
      }

      const buyerQuery = User.findOne({ userId: ctx.from.id, chatId });
      if (session) buyerQuery.session(session);
      const buyerDoc = await buyerQuery;
      if (!buyerDoc || buyerDoc.coins < listing.price) {
        result = { type: "coins", price: listing.price, coins: buyerDoc?.coins || 0 };
        return;
      }

      listing.status = "sold";
      await listing.save({ session: session || undefined });
      buyerDoc.coins -= listing.price;
      buyerDoc.fullName = getFullName(ctx.from);
      buyerDoc.cards.push({ cardId: listing.cardId, cardName: listing.cardName, rarity: listing.rarity });
      await buyerDoc.save({ session: session || undefined });
      await User.findOneAndUpdate(
        { userId: listing.sellerId, chatId },
        {
          $setOnInsert: { fullName: listing.sellerName, dailyMsgs: 0, cards: [] },
          $inc: { coins: listing.price },
        },
        { upsert: true, session: session || undefined }
      );
      result = { type: "sold", listing: listing.toObject(), buyer: buyerDoc.toObject() };
    });

    if (!result || result.type === "missing") return ctx.reply("Bu lot topilmadi yoki allaqachon sotilgan/bekor qilingan.");
    if (result?.type === "self") {
      return ctx.reply(
        "O‘zingiz qo‘ygan kartani o‘zingiz sotib ola olmaysiz! Bekor qilish: <code>/market cancel " +
          escapeHtml(lotId) + "</code>",
        { parse_mode: "HTML" }
      );
    }
    if (result?.type === "coins") {
      return ctx.reply(
        `Coinlaringiz yetarli emas! Kerak: <b>${result.price} coin</b>, sizda: <b>${result.coins} coin</b>.`,
        { parse_mode: "HTML" }
      );
    }
    const { listing, buyer } = result;

    await ctx.reply(
      `🤝 <b>Bozor bitimi amalga oshdi!</b>\n` +
      `• Xaridor: <b>${escapeHtml(buyer.fullName)}</b>\n` +
        `• Sotuvchi: <b>${escapeHtml(listing.sellerName)}</b> (+${listing.price} coin)\n` +
        `• Karta: <b>${escapeHtml(listing.cardName)}</b>`,
      { parse_mode: "HTML" }
    );

    const refreshedBuyer = await User.findOne({ userId: ctx.from.id, chatId });
    await checkAndGrantCollectionReward(refreshedBuyer, chatId);
    return;
  }

  if (sub === "cancel") {
    const lotId = parts[2] || "";
    if (!mongoose.Types.ObjectId.isValid(lotId)) {
      return ctx.reply("Noto‘g‘ri Lot ID!");
    }

    let listing;
    await runInTransaction(async (session) => {
      const listingQuery = MarketListing.findOne({ _id: lotId, chatId, sellerId: ctx.from.id, status: "active" });
      if (session) listingQuery.session(session);
      listing = await listingQuery;
      if (!listing) return;
      listing.status = "cancelled";
      await listing.save({ session: session || undefined });
      await User.findOneAndUpdate(
        { userId: ctx.from.id, chatId },
        {
          $setOnInsert: { fullName: getFullName(ctx.from), coins: 0, dailyMsgs: 0 },
          $push: { cards: { cardId: listing.cardId, cardName: listing.cardName, rarity: listing.rarity } },
        },
        { upsert: true, session: session || undefined }
      );
    });
    if (!listing) return ctx.reply("Sizga tegishli faol lot topilmadi.");

    return ctx.reply(`↩️ Lot bekor qilindi va <b>${escapeHtml(listing.cardName)}</b> kartangiz qaytarildi.`, {
      parse_mode: "HTML",
    });
  }

  return ctx.reply(
    "Foydalanish:\n• <code>/market</code> — ro‘yxat\n• <code>/market sell &lt;karta_id&gt; &lt;narx&gt;</code>\n• <code>/market buy &lt;lot_id&gt;</code>\n• <code>/market cancel &lt;lot_id&gt;</code>",
    { parse_mode: "HTML" }
  );
});

// --- DUBLIKAT KARTALARNI TEZ SOTISH (/sell_dupes) ---
bot.command("sell_dupes", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Bu buyruqni guruh ichida yozing!");
  }

  const chatId = ctx.chat.id;
  const userDoc = await User.findOne({ userId: ctx.from.id, chatId });

  if (!userDoc || userDoc.cards.length === 0) {
    return ctx.reply("Sizda kartalar yo‘q.");
  }

  const allCards = await getAllCards();
  const priceMap = new Map(allCards.map((c) => [c.cardId, getCardSellPrice(c)]));

  const seen = new Set();
  const keptCards = [];
  let soldCount = 0;
  let earnedCoins = 0;

  for (const c of userDoc.cards) {
    if (!seen.has(c.cardId)) {
      seen.add(c.cardId);
      keptCards.push(c);
    } else {
      soldCount += 1;
      earnedCoins += priceMap.get(c.cardId) || 20;
    }
  }

  if (soldCount === 0) {
    return ctx.reply("Sizda sotiladigan ortiqcha (dublikat) kartalar yo‘q — har bir kartadan bittadan bor.");
  }

  userDoc.cards = keptCards;
  userDoc.coins += earnedCoins;
  await userDoc.save();

  await ctx.reply(
    `♻️ <b>Dublikat kartalar sotildi!</b>\n\n` +
      `• Sotilgan ortiqcha kartalar: <b>${soldCount} ta</b>\n` +
      `• Qo‘shilgan coin: <b>+${earnedCoins} coin</b>\n` +
      `💰 Joriy balans: <b>${userDoc.coins} coin</b>`,
    { parse_mode: "HTML" }
  );
});

// --- ASOSIY BUYRUQLAR ---
bot.start(async (ctx) => {
  const cfg = await getConfig();
  await ctx.reply(
    "🎄 <b>Christmas Games</b> botiga xush kelibsiz!\n\n" +
      "Guruhda faol bo‘ling, kartalarni tutib oling va coinlar yig‘ing:\n" +
      `• Karta olinmaguncha yangi karta spawn bo‘lmaydi; olingach, har <b>${cfg.spawnEvery} ta</b> xabarda karta paydo bo‘ladi — <code>/santa &lt;ism&gt;</code> deb tutib oling!\n` +
      `• Har <b>${cfg.giftEvery} ta</b> xabarda bot tasodifiy faol ishtirokchiga sovg‘a karta beradi!\n` +
      `• Har kuni soat <b>21:00</b> da eng ko‘p yozgan <b>Top 5</b> foydalanuvchiga <b>+${cfg.dailyRewardCoins} coin</b> beriladi!\n\n` +
      "🎄 Profil: /christmas | 🃏 Katalog: /cards | 🎁 Kunlik: /daily\n" +
      "🛒 Do‘kon: /shop | 🏪 Bozor: /market | 💰 Sotish: /sell\n" +
      "♻️ Dublikatlar: /sell_dupes | 🔄 Almashtirish: /trade | 🎀 Sovg‘a: /gift\n" +
      "📜 Qoidalar: /rules | 🏆 Bugungi reyting: /top",
    { parse_mode: "HTML" }
  );
});

// Profil faqat /christmas orqali ochiladi
bot.command("christmas", async (ctx) => {
  if (ctx.chat.type === "private") {
    return ctx.reply("Bu buyruqni o‘yin o‘ynalayotgan guruh ichida yozing!");
  }

  const user = await User.findOne({
    userId: ctx.from.id,
    chatId: ctx.chat.id,
  });

  const coins = user ? user.coins : 0;
  const msgs = user ? user.dailyMsgs : 0;

  let cardsText = "Hali kartalaringiz yo‘q.";
  if (user && user.cards.length > 0) {
    const grouped = new Map();
    for (const c of user.cards) {
      const key = c.cardId;
      if (!grouped.has(key)) {
        grouped.set(key, { id: c.cardId, name: c.cardName, rarity: c.rarity, count: 0 });
      }
      grouped.get(key).count += 1;
    }

    cardsText = Array.from(grouped.values())
      .map(
        (item) =>
          `• ${escapeHtml(item.name)} (<code>${escapeHtml(item.id)}</code>) [${escapeHtml(item.rarity)}] — <b>${item.count} ta</b>`
      )
      .join("\n");
  }

  // Kartalar ko‘p bo‘lsa matn 4096 belgidan oshadi — bo‘lib yuboramiz.
  await replyLong(
    ctx,
    `🎄 <b>Rojdestvo Profili</b>\n\n` +
      `🎅 <b>O‘yinchi:</b> ${escapeHtml(getFullName(ctx.from))}\n` +
      `💰 <b>Coinlar:</b> ${coins}\n` +
      `💬 <b>Bugungi xabarlar:</b> ${msgs} ta\n\n` +
      `🃏 <b>Sizning kartalaringiz:</b>\n${cardsText}`,
    { parse_mode: "HTML" }
  );
});

// --- DO'KON (/shop) ---
bot.command("shop", async (ctx) => {
  if (ctx.chat.type === "private") {
    return ctx.reply("Do‘kondan foydalanish uchun guruh ichida /shop yozing!");
  }

  const user = await User.findOne({
    userId: ctx.from.id,
    chatId: ctx.chat.id,
  });
  const balance = user ? user.coins : 0;

  let shopText =
    `🛒 <b>Rojdestvo Sehrli Do‘koni</b>\n` +
    `💰 Sizning balansingiz: <b>${balance} coin</b>\n\n`;

  for (const chest of Object.values(SHOP_CHESTS)) {
    shopText += `${escapeHtml(chest.name)} — <b>${chest.price} coin</b>\n└ <i>${escapeHtml(chest.desc)}</i>\n\n`;
  }

  shopText += "Sotib olish uchun quyidagi tugmalardan birini bosing:";

  await ctx.reply(shopText, {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard([
      [Markup.button.callback(`📦 Qor Sandiq (100 💰)`, `buy_chest:wood:${ctx.from.id}`)],
      [Markup.button.callback(`🧊 Kumush Sandiq (250 💰)`, `buy_chest:silver:${ctx.from.id}`)],
      [Markup.button.callback(`👑 Oltin Sandiq (500 💰)`, `buy_chest:royal:${ctx.from.id}`)],
    ]),
  });
});

bot.action(/^buy_chest:(\w+):(\d+)$/, async (ctx) => {
  if (!ctx.chat?.id || !ctx.from) {
    return ctx.answerCbQuery("Kontekst topilmadi.", { show_alert: true });
  }

  const chestId = ctx.match[1];
  const ownerId = Number(ctx.match[2]);
  const clickerId = ctx.from.id;

  if (ownerId !== clickerId) {
    return ctx.answerCbQuery("Bu do‘kon menyusi boshqa o‘yinchi uchun ochilgan! O‘zingiz /shop yozing.", {
      show_alert: true,
    });
  }

  const chest = SHOP_CHESTS[chestId];
  if (!chest) {
    return ctx.answerCbQuery("Bunday sandiq topilmadi.");
  }

  const chatId = ctx.chat.id;

  // Avval balansni tekshiramiz — puli yetmaydigan o‘yinchi uchun karta "roll" qilinmaydi.
  const balanceDoc = await User.findOne({ userId: clickerId, chatId }).select("coins");
  const balance = balanceDoc?.coins || 0;
  if (balance < chest.price) {
    return ctx.answerCbQuery(
      `Coinlaringiz yetarli emas! Sizda: ${balance} coin, kerak: ${chest.price} coin.`,
      { show_alert: true }
    );
  }

  const wonCard = await rollCardFromWeights(chest.weights);
  if (!wonCard) {
    return ctx.answerCbQuery("Bazadagi kartalar topilmadi.", { show_alert: true });
  }

  let user;
  let currentCoins = 0;
  await runInTransaction(async (session) => {
    const userQuery = User.findOne({ userId: clickerId, chatId });
    if (session) userQuery.session(session);
    user = await userQuery;
    currentCoins = user?.coins || 0;
    if (!user || currentCoins < chest.price) return;
    user.coins -= chest.price;
    user.cards.push({ cardId: wonCard.cardId, cardName: wonCard.name, rarity: wonCard.rarityLabel });
    await user.save({ session: session || undefined });
  });

  if (!user || currentCoins < chest.price) {
    return ctx.answerCbQuery(
      `Coinlaringiz yetarli emas! Sizda: ${currentCoins} coin, kerak: ${chest.price} coin.`,
      { show_alert: true }
    );
  }

  await ctx.answerCbQuery("Sandiq ochildi! 🎉");
  await ctx.reply(
    `🎁 <b>${escapeHtml(user.fullName)}</b> do‘kondan <b>${escapeHtml(chest.name)}</b> sotib oldi va ochdi!\n\n` +
      `✨ Ichidan chiqqan karta: <b>${escapeHtml(wonCard.name)}</b>\n` +
      `🏷 Turi: <b>${escapeHtml(wonCard.rarityLabel)}</b>\n` +
      `💰 Qolgan balans: <b>${user.coins} coin</b>`,
    { parse_mode: "HTML" }
  );

  await checkAndGrantCollectionReward(user, chatId);
});

// --- KARTA SOTISH (/sell) ---
bot.command("sell", async (ctx) => {
  if (ctx.chat.type === "private") {
    return ctx.reply("Kartalarni sotish uchun guruh ichida /sell yozing!");
  }

  const user = await User.findOne({
    userId: ctx.from.id,
    chatId: ctx.chat.id,
  });

  if (!user || user.cards.length === 0) {
    return ctx.reply("Sizda sotish uchun karta yo‘q.");
  }

  const allCards = await getAllCards();
  const priceByCardId = new Map(allCards.map((c) => [c.cardId, getCardSellPrice(c)]));

  const grouped = new Map();
  for (const c of user.cards) {
    const price = priceByCardId.get(c.cardId) || 20;
    if (!grouped.has(c.cardId)) {
      grouped.set(c.cardId, { id: c.cardId, name: c.cardName, count: 0, price });
    }
    grouped.get(c.cardId).count += 1;
  }

  const buttons = Array.from(grouped.values()).map((item) => [
    Markup.button.callback(
      `${item.name} (${item.count} ta) — +${item.price} 💰`,
      `sell_card:${item.id}:${ctx.from.id}`
    ),
  ]);

  await ctx.reply(
    `💰 <b>Kartalarni sotish bo‘limi</b>\nSotmoqchi bo‘lgan kartangizni tanlang (1 dona sotiladi):`,
    {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard(buttons),
    }
  );
});

bot.action(/^sell_card:([a-z0-9_]+):(\d+)$/, async (ctx) => {
  if (!ctx.chat?.id || !ctx.from) {
    return ctx.answerCbQuery("Kontekst topilmadi.", { show_alert: true });
  }

  const cardId = ctx.match[1];
  const ownerId = Number(ctx.match[2]);

  if (ctx.from.id !== ownerId) {
    return ctx.answerCbQuery("Bu menyu boshqa o‘yinchi uchun! O‘zingiz /sell yozing.", {
      show_alert: true,
    });
  }

  const chatId = ctx.chat.id;
  const user = await User.findOne({ userId: ownerId, chatId });
  const cardDoc = await getCardById(cardId);
  const sellPrice = cardDoc ? getCardSellPrice(cardDoc) : 20;

  if (!user || !removeOneCard(user, cardId)) {
    return ctx.answerCbQuery("Sizda bu kartadan qolmagan!", { show_alert: true });
  }

  user.coins += sellPrice;
  await user.save();

  await ctx.answerCbQuery(`+${sellPrice} coin qo‘shildi!`);
  await ctx.editMessageText(
    `💸 <b>${escapeHtml(user.fullName)}</b> <b>${escapeHtml(cardDoc ? cardDoc.name : cardId)}</b> kartasini sotdi!\n\n` +
      `➕ Olindi: <b>+${sellPrice} coin</b>\n` +
      `💰 Joriy balans: <b>${user.coins} coin</b>`,
    { parse_mode: "HTML" }
  );
});

// --- KARTA ALMASHTIRISH (/trade) ---
bot.command("trade", async (ctx) => {
  if (ctx.chat.type === "private") {
    return ctx.reply("Karta almashtirish uchun guruh ichida foydalanuvchi xabariga Reply qilib /trade yozing!");
  }

  const replyUser = ctx.message.reply_to_message?.from;
  if (!replyUser || replyUser.is_bot || replyUser.id === ctx.from.id) {
    return ctx.reply(
      "Karta almashtirish uchun boshqa foydalanuvchining xabariga <b>Reply</b> qilib yozing:\n" +
        "<code>/trade &lt;sizning_karta_id&gt; &lt;uning_karta_id&gt;</code>\n" +
        "Masalan: <code>/trade elf santa</code>",
      { parse_mode: "HTML" }
    );
  }

  const parts = ctx.message.text.trim().split(/\s+/);
  const fromCardId = (parts[1] || "").toLowerCase();
  const toCardId = (parts[2] || "").toLowerCase();

  const fromCard = await getCardById(fromCardId);
  const toCard = await getCardById(toCardId);

  if (!fromCard || !toCard) {
    const allCards = await getAllCards();
    const validIds = allCards.map((c) => escapeHtml(c.cardId)).join(", ");
    return ctx.reply(`Noto‘g‘ri karta ID! Mavjud ID lar: <code>${validIds}</code>`, { parse_mode: "HTML" });
  }

  const chatId = ctx.chat.id;
  const senderDoc = await User.findOne({ userId: ctx.from.id, chatId });
  const targetDoc = await User.findOne({ userId: replyUser.id, chatId });

  if (!hasCard(senderDoc, fromCardId)) {
    return ctx.reply(`Sizda <b>${escapeHtml(fromCard.name)}</b> kartasi mavjud emas!`, { parse_mode: "HTML" });
  }

  if (!hasCard(targetDoc, toCardId)) {
    return ctx.reply(
      `<b>${escapeHtml(getFullName(replyUser))}</b> da <b>${escapeHtml(toCard.name)}</b> kartasi mavjud emas!`,
      { parse_mode: "HTML" }
    );
  }

  const trade = await Trade.create({
    chatId,
    fromUserId: ctx.from.id,
    fromUserName: getFullName(ctx.from),
    fromCardId,
    toUserId: replyUser.id,
    toUserName: getFullName(replyUser),
    toCardId,
    expiresAt: new Date(Date.now() + TRADE_TIMEOUT_MS),
  });

  await ctx.reply(
    `🔄 <b>Karta almashtirish taklifi!</b> (15 daqiqa amal qiladi)\n\n` +
      `👤 <b>${escapeHtml(trade.fromUserName)}</b> beradi: <b>${escapeHtml(fromCard.name)}</b>\n` +
      `👤 <b>${escapeHtml(trade.toUserName)}</b> beradi: <b>${escapeHtml(toCard.name)}</b>\n\n` +
      `Faqat <b>${escapeHtml(trade.toUserName)}</b> javob bera oladi:`,
    {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        [
          Markup.button.callback("✅ Qabul qilish", `trade_accept:${trade._id}`),
          Markup.button.callback("❌ Rad etish", `trade_decline:${trade._id}`),
        ],
      ]),
    }
  );
});

bot.action(/^trade_accept:([a-f0-9]{24})$/, async (ctx) => {
  if (!ctx.from) return ctx.answerCbQuery("Foydalanuvchi aniqlanmadi.", { show_alert: true });

  const tradeId = ctx.match[1];
  const trade = await Trade.findById(tradeId);

  if (!trade || trade.status !== "pending") {
    return ctx.answerCbQuery("Bu taklif allaqachon yakunlangan.", { show_alert: true });
  }

  if (trade.expiresAt && new Date(trade.expiresAt).getTime() < Date.now()) {
    await Trade.updateOne({ _id: trade._id, status: "pending" }, { $set: { status: "expired" } });
    await ctx.editMessageText("⌛ Karta almashtirish taklifining 15 daqiqalik muddati tugadi.");
    return ctx.answerCbQuery("Taklif muddati tugagan.", { show_alert: true });
  }

  if (ctx.from.id !== trade.toUserId) {
    return ctx.answerCbQuery("Bu taklif faqat boshqa foydalanuvchiga yuborilgan!", { show_alert: true });
  }

  // Taklifni atomar "band qilamiz" — tugma ikki marta bosilsa, ikki marta almashinuv bo‘lmaydi.
  const claimedTrade = await Trade.findOneAndUpdate(
    { _id: trade._id, status: "pending" },
    { $set: { status: "accepted" } },
    { returnDocument: "after" }
  );
  if (!claimedTrade) {
    return ctx.answerCbQuery("Bu taklif allaqachon yakunlangan.", { show_alert: true });
  }

  const senderDoc = await User.findOne({ userId: claimedTrade.fromUserId, chatId: claimedTrade.chatId });
  const targetDoc = await User.findOne({ userId: claimedTrade.toUserId, chatId: claimedTrade.chatId });

  if (!hasCard(senderDoc, claimedTrade.fromCardId) || !hasCard(targetDoc, claimedTrade.toCardId)) {
    await Trade.updateOne({ _id: claimedTrade._id }, { $set: { status: "declined" } });
    return ctx.editMessageText("⚠️ Almashtirish bekor qilindi: ishtirokchilardan birida kerakli karta qolmagan.");
  }

  const fromCard = await getCardById(claimedTrade.fromCardId);
  const toCard = await getCardById(claimedTrade.toCardId);

  if (!fromCard || !toCard) {
    await Trade.updateOne({ _id: claimedTrade._id }, { $set: { status: "declined" } });
    return ctx.editMessageText("⚠️ Almashtirish bekor qilindi: kartalardan biri bazadan o‘chirilgan.");
  }

  removeOneCard(senderDoc, claimedTrade.fromCardId);
  removeOneCard(targetDoc, claimedTrade.toCardId);

  senderDoc.cards.push({ cardId: toCard.cardId, cardName: toCard.name, rarity: toCard.rarityLabel });
  targetDoc.cards.push({ cardId: fromCard.cardId, cardName: fromCard.name, rarity: fromCard.rarityLabel });

  await senderDoc.save();
  await targetDoc.save();

  await ctx.answerCbQuery("Karta muvaffaqiyatli almashtirildi! 🎉");
  await ctx.editMessageText(
    `✅ <b>Karta almashtirish muvaffaqiyatli amalga oshdi!</b>\n\n` +
      `<b>${escapeHtml(trade.fromUserName)}</b> ➔ <b>${escapeHtml(toCard.name)}</b>\n` +
      `<b>${escapeHtml(trade.toUserName)}</b> ➔ <b>${escapeHtml(fromCard.name)}</b>`,
    { parse_mode: "HTML" }
  );

  await checkAndGrantCollectionReward(senderDoc, trade.chatId);
  await checkAndGrantCollectionReward(targetDoc, trade.chatId);
});

bot.action(/^trade_decline:([a-f0-9]{24})$/, async (ctx) => {
  if (!ctx.from) return ctx.answerCbQuery("Foydalanuvchi aniqlanmadi.", { show_alert: true });

  const tradeId = ctx.match[1];
  const trade = await Trade.findById(tradeId);

  if (!trade || trade.status !== "pending") {
    return ctx.answerCbQuery("Bu taklif allaqachon yakunlangan.", { show_alert: true });
  }

  if (ctx.from.id !== trade.toUserId && ctx.from.id !== trade.fromUserId) {
    return ctx.answerCbQuery("Siz bu taklifga aralasha olmaysiz.", { show_alert: true });
  }

  trade.status = "declined";
  await trade.save();

  await ctx.answerCbQuery("Taklif rad etildi.");
  await ctx.editMessageText("❌ Karta almashtirish taklifi rad etildi.");
});

// --- REYTING (/top) ---
bot.command("top", async (ctx) => {
  if (ctx.chat.type === "private") {
    return ctx.reply("Bu buyruqni guruh ichida yozing!");
  }

  const cfg = await getConfig();
  const topUsers = await User.find({
    chatId: ctx.chat.id,
    dailyMsgs: { $gt: 0 },
  })
    .sort({ dailyMsgs: -1 })
    .limit(10);

  if (topUsers.length === 0) {
    return ctx.reply("Bugun hali hech kim xabar yozmadi.");
  }

  let text = `🏆 <b>Bugungi eng faol o‘yinchilar (21:00 da Top-5 ga +${cfg.dailyRewardCoins} coin):</b>\n\n`;
  topUsers.forEach((u, i) => {
    const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
    text += `${medal} <b>${escapeHtml(u.fullName)}</b> — ${u.dailyMsgs} xabar (💰 ${u.coins})\n`;
  });

  await ctx.reply(text, { parse_mode: "HTML" });
});

// --- KARTA QO'SHISH REJIMI (/addcard) ---
async function startAddCardFlow(ctx) {
  if (!isAdmin(ctx)) {
    return ctx.reply("Bu buyruq faqat admin uchun.");
  }
  if (ctx.chat.type !== "private") {
    return ctx.reply("Yangi karta qo‘shish uchun bot bilan <b>shaxsiy chatda</b> <code>/addcard</code> yozing!", {
      parse_mode: "HTML",
    });
  }

  adminStates.set(ctx.from.id, { step: "addcard_photo", data: {} });
  await ctx.reply(
    "🃏 <b>Yangi karta qo‘shish rejimi (1/4)</b>\n\n" +
      "1-qadam: Karta <b>rasmini</b> yuboring (bekor qilish: <code>/cancel</code>).",
    { parse_mode: "HTML" }
  );
}

bot.command("addcard", startAddCardFlow);

// --- TO'LIQ ADMIN PANEL (/admin) ---
function adminMainKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback("➕ Karta qo‘shish", "adm:addcard"),
      Markup.button.callback("🃏 Kartalar", "adm:cards"),
    ],
    [
      Markup.button.callback("📊 Statistika", "adm:stats"),
      Markup.button.callback("🎄 Guruhlar & Spawn", "adm:groups"),
    ],
    [
      Markup.button.callback("💰 Coin / Karta", "adm:economy"),
      Markup.button.callback("⚙️ Sozlamalar", "adm:config"),
    ],
    [
      Markup.button.callback("📢 E'lon", "adm:broadcast"),
      Markup.button.callback("🪵 Xatoliklar", "adm:errors"),
    ],
    [Markup.button.callback("🕘 21:00 Mukofotni berish", "adm:reward_now")],
  ]);
}

async function renderStatsText() {
  const cfg = await getConfig();
  const cards = await getAllCards();
  const totalUsers = await User.countDocuments();
  const totalGroups = await ChatCounter.countDocuments();
  const activeGroups = await ChatCounter.countDocuments({ paused: false, botActive: true });
  const acceptedTrades = await Trade.countDocuments({ status: "accepted" });
  const activeMarket = await MarketListing.countDocuments({ status: "active" });

  const coinAgg = await User.aggregate([{ $group: { _id: null, totalCoins: { $sum: "$coins" } } }]);
  const totalCoins = coinAgg[0]?.totalCoins || 0;

  const cardAgg = await User.aggregate([
    { $project: { cardCount: { $size: "$cards" } } },
    { $group: { _id: null, totalCards: { $sum: "$cardCount" } } },
  ]);
  const totalCards = cardAgg[0]?.totalCards || 0;

  return (
    `📊 <b>Christmas Games — Admin Statistika</b>\n\n` +
      `🃏 Bazadagi karta turlari: <b>${cards.length} ta</b>\n` +
      `👥 Jami foydalanuvchi yozuvlari: <b>${totalUsers}</b>\n` +
      `💬 Guruhlar: <b>${totalGroups}</b> (Faol: <b>${activeGroups}</b>)\n` +
      `💰 Jami aylanmadagi coinlar: <b>${totalCoins}</b>\n` +
      `📦 O‘yinchilar qo‘lidagi jami kartalar: <b>${totalCards}</b>\n` +
      `🏪 Bozordagi faol lotlar: <b>${activeMarket}</b>\n` +
      `🔄 Muvaffaqiyatli almashtirishlar: <b>${acceptedTrades}</b>\n\n` +
      `⚙️ <b>Joriy sozlamalar:</b>\n` +
      `• Spawn oralig‘i: <b>${cfg.spawnEvery}</b> xabar\n` +
      `• Sovg‘a oralig‘i: <b>${cfg.giftEvery}</b> xabar\n` +
      `• Top-5 mukofoti: <b>+${cfg.dailyRewardCoins}</b> coin`
  );
}

bot.command("admin", async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply("Bu buyruq faqat admin uchun.");
  }
  if (ctx.chat.type !== "private") {
    return ctx.reply("Xavfsizlik va qulaylik uchun <code>/admin</code> panelni bot bilan <b>shaxsiy chatda</b> oching!", {
      parse_mode: "HTML",
    });
  }

  adminStates.delete(ctx.from.id);
  await ctx.reply("🛠 <b>Christmas Games Admin Panel</b>\nKerakli bo‘limni tanlang:", {
    parse_mode: "HTML",
    ...adminMainKeyboard(),
  });
});

bot.action("adm:home", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  adminStates.delete(ctx.from.id);
  await ctx.editMessageText("🛠 <b>Christmas Games Admin Panel</b>\nKerakli bo‘limni tanlang:", {
    parse_mode: "HTML",
    ...adminMainKeyboard(),
  });
});

bot.action("adm:addcard", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  await ctx.answerCbQuery();
  adminStates.set(ctx.from.id, { step: "addcard_photo", data: {} });
  await ctx.reply(
    "🃏 <b>Yangi karta qo‘shish rejimi (1/4)</b>\n\n" +
      "1-qadam: Karta <b>rasmini</b> yuboring (bekor qilish: <code>/cancel</code>).",
    { parse_mode: "HTML" }
  );
});

bot.action("adm:cards", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cards = await getAllCards();

  if (cards.length === 0) {
    return ctx.editMessageText("Kartalar topilmadi.", {
      ...Markup.inlineKeyboard([[Markup.button.callback("⬅️ Ortga", "adm:home")]]),
    });
  }

  let text = "🃏 <b>Bazadagi kartalar (tahrirlash yoki o‘chirish):</b>\n\n";
  const rows = [];
  // Telegram cheklovlari: matn 4096 belgi, inline klaviatura 100 tugma.
  const MAX_CARDS_PER_PAGE = 30;
  const visibleCards = cards.slice(0, MAX_CARDS_PER_PAGE);

  for (const c of visibleCards) {
    text +=
      `• <b>${escapeHtml(c.name)}</b> (<code>${escapeHtml(c.cardId)}</code>)\n` +
      `└ Turi: <code>${escapeHtml(c.rarityKey)}</code> | Ism: <code>/santa ${escapeHtml(c.grabName)}</code> | Rasm: ${c.photoFileId ? "✅" : "❌"}\n\n`;

    rows.push([
      Markup.button.callback(`✏️ ${c.cardId}`, `adm:editcard:${c.cardId}`),
      Markup.button.callback(`🗑 O‘chirish`, `adm:delcard:${c.cardId}`),
    ]);
  }

  if (cards.length > visibleCards.length) {
    text += `… yana <b>${cards.length - visibleCards.length}</b> ta karta ko‘rsatilmadi.\n`;
  }

  rows.push([Markup.button.callback("⬅️ Ortga", "adm:home")]);

  await ctx.editMessageText(text, {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard(rows),
  });
});

bot.action(/^adm:editcard:([a-z0-9_]+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cardId = ctx.match[1];
  const cardDoc = await getCardById(cardId);
  if (!cardDoc) return ctx.answerCbQuery("Karta topilmadi.", { show_alert: true });

  adminStates.set(ctx.from.id, { step: "editcard_input", data: { cardId } });
  await ctx.answerCbQuery();
  await ctx.reply(
    `✏️ <b>Kartani tahrirlash:</b> <b>${escapeHtml(cardDoc.name)}</b> (<code>${escapeHtml(cardDoc.cardId)}</code>)\n\n` +
      `Quyidagi formatda yuboring:\n` +
      `<code>&lt;name | rarity | grabName&gt; &lt;yangi_qiymat&gt;</code>\n\n` +
      `Masalan:\n` +
      `• <code>name Sehrli Rudolf</code>\n` +
      `• <code>rarity mythic</code>\n` +
      `• <code>grabName rudolf_pro</code>\n\n` +
      `Yoki yangi rasm yuborsangiz, karta rasmi yangilanadi (bekor qilish: <code>/cancel</code>).`,
    { parse_mode: "HTML" }
  );
});

bot.action(/^adm:delcard:([a-z0-9_]+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cardId = ctx.match[1];
  const deleted = await CardModel.findOneAndDelete({ cardId });
  if (!deleted) return ctx.answerCbQuery("Karta topilmadi.", { show_alert: true });

  await notifyChannelCardEvent("deleted", deleted);

  await ctx.answerCbQuery(`O‘chirildi: ${cardId}`);
  ctx.update.callback_query.data = "adm:cards";
  return bot.handleUpdate(ctx.update);
});

bot.action("adm:stats", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const text = await renderStatsText();
  await ctx.editMessageText(text, {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard([[Markup.button.callback("⬅️ Ortga", "adm:home")]]),
  });
});

bot.action("adm:groups", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cfg = await getConfig();
  const groups = await ChatCounter.find().sort({ updatedAt: -1 }).limit(15);

  if (groups.length === 0) {
    return ctx.editMessageText("Hali birorta guruh qayd etilmagan.", {
      ...Markup.inlineKeyboard([[Markup.button.callback("⬅️ Ortga", "adm:home")]]),
    });
  }

  let text = "🎄 <b>Guruhlar ro‘yxati:</b>\n\n";
  const rows = [];

  for (const g of groups) {
    const statusIcon = !g.botActive ? "🚫" : g.paused ? "⏸" : "▶️";
    const effectiveSpawn = getEffectiveSpawnEvery(cfg, g);
    text +=
      `${statusIcon} <b>${escapeHtml(g.title)}</b> (<code>${g.chatId}</code>)\n` +
      `└ Spawn: <b>${g.spawnCount}/${effectiveSpawn}</b> | Sovg‘a: <b>${g.giftCount}/${cfg.giftEvery}</b>\n\n`;

    rows.push([
      Markup.button.callback(g.paused ? `▶️ Yoqish` : `⏸ To‘xtatish`, `adm:g_pause:${g.chatId}`),
      Markup.button.callback(`♻️ 0-lash`, `adm:g_reset:${g.chatId}`),
      Markup.button.callback(`❄️ Spawn`, `adm:g_spawn:${g.chatId}`),
      Markup.button.callback(`🎁 Sovg‘a`, `adm:g_gift:${g.chatId}`),
    ]);
  }

  rows.push([Markup.button.callback("⬅️ Ortga", "adm:home")]);

  await ctx.editMessageText(text, {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard(rows),
  });
});

bot.action(/^adm:g_pause:(-?\d+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const chatId = Number(ctx.match[1]);
  const g = await ChatCounter.findOne({ chatId });
  if (!g) return ctx.answerCbQuery("Guruh topilmadi.");
  g.paused = !g.paused;
  await g.save();
  await ctx.answerCbQuery(g.paused ? "Guruh o‘yini to‘xtatildi." : "Guruh o‘yini yoqildi.");
  ctx.update.callback_query.data = "adm:groups";
  return bot.handleUpdate(ctx.update);
});

bot.action(/^adm:g_reset:(-?\d+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const chatId = Number(ctx.match[1]);
  await ChatCounter.findOneAndUpdate({ chatId }, { $set: { spawnCount: 0, giftCount: 0 } });
  await ctx.answerCbQuery("Hisoblagichlar 0 ga tushirildi!");
  ctx.update.callback_query.data = "adm:groups";
  return bot.handleUpdate(ctx.update);
});

bot.action(/^adm:g_spawn:(-?\d+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const chatId = Number(ctx.match[1]);
  try {
    const card = await triggerSpawnInChat(chatId);
    await ctx.answerCbQuery(`Spawn qilindi: ${card ? card.grabName : "ok"}`);
  } catch (err) {
    logError("adm:g_spawn", err);
    await ctx.answerCbQuery("Guruhga yuborib bo‘lmadi.", { show_alert: true });
  }
});

bot.action(/^adm:g_gift:(-?\d+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const chatId = Number(ctx.match[1]);
  try {
    const res = await triggerGiftInChat(chatId);
    if (!res) return ctx.answerCbQuery("Guruhda foydalanuvchilar yo‘q.", { show_alert: true });
    await ctx.answerCbQuery(`Sovg‘a berildi: ${res.luckyUser.fullName}`);
  } catch (err) {
    logError("adm:g_gift", err);
    await ctx.answerCbQuery("Sovg‘a yuborishda xatolik.", { show_alert: true });
  }
});

bot.action("adm:economy", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cards = await getAllCards();
  const validIds = cards.map((c) => escapeHtml(c.cardId)).join(", ");
  await ctx.editMessageText(
    `💰 <b>Coin va Karta Boshqaruvi</b>\n\n` +
      `Mavjud kartalar ID lari: <code>${validIds}</code>`,
    {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        [
          Markup.button.callback("💵 Coin berish/ayirish", "adm:ask:coin"),
          Markup.button.callback("🃏 Karta berish", "adm:ask:give_card"),
        ],
        [
          Markup.button.callback("🗑 Karta olish", "adm:ask:take_card"),
          Markup.button.callback("🔍 Profil tekshirish", "adm:ask:check_user"),
        ],
        [Markup.button.callback("⬅️ Ortga", "adm:home")],
      ]),
    }
  );
});

bot.action(/^adm:ask:(coin|give_card|take_card|check_user|config|broadcast)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const mode = ctx.match[1];
  adminStates.set(ctx.from.id, { step: mode });

  const prompts = {
    coin: "💵 <b>Coin o‘zgartirish</b> uchun yuboring:\n<code>&lt;chatId&gt; &lt;userId&gt; &lt;coin_miqdori&gt;</code>",
    give_card: "🃏 <b>Karta berish</b> uchun yuboring:\n<code>&lt;chatId&gt; &lt;userId&gt; &lt;cardId&gt;</code>",
    take_card: "🗑 <b>Karta olib tashlash</b> uchun yuboring:\n<code>&lt;chatId&gt; &lt;userId&gt; &lt;cardId&gt;</code>",
    check_user: "🔍 <b>Profilni tekshirish</b> uchun yuboring:\n<code>&lt;chatId&gt; &lt;userId&gt;</code>",
    config:
      "⚙️ <b>Sozlamani o‘zgartirish</b> uchun yuboring:\n<code>&lt;spawnEvery|giftEvery|dailyRewardCoins&gt; &lt;son&gt;</code>",
    broadcast: "📢 <b>Barcha guruhlarga yuboriladigan e'lon matnini</b> yozing (bekor qilish: <code>/cancel</code>):",
  };

  await ctx.answerCbQuery();
  await ctx.reply(prompts[mode], { parse_mode: "HTML" });
});

bot.action("adm:config", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cfg = await getConfig();
  await ctx.editMessageText(
    `⚙️ <b>O‘yin Sozlamalari</b>\n\n` +
      `• <code>spawnEvery</code>: <b>${cfg.spawnEvery}</b>\n` +
      `• <code>giftEvery</code>: <b>${cfg.giftEvery}</b>\n` +
      `• <code>dailyRewardCoins</code>: <b>${cfg.dailyRewardCoins}</b>`,
    {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        [Markup.button.callback("✏️ Qiymatni o‘zgartirish", "adm:ask:config")],
        [Markup.button.callback("⬅️ Ortga", "adm:home")],
      ]),
    }
  );
});

bot.action("adm:broadcast", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  adminStates.set(ctx.from.id, { step: "broadcast" });
  await ctx.answerCbQuery();
  await ctx.reply("📢 Barcha guruhlarga yuboriladigan e'lon matnini kiriting (bekor qilish: <code>/cancel</code>):", {
    parse_mode: "HTML",
  });
});

bot.action("adm:errors", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const text =
    recentErrors.length === 0
      ? "🪵 <b>Xatoliklar logi bo‘sh.</b>"
      : "🪵 <b>Oxirgi xatoliklar:</b>\n\n" +
        recentErrors
          .map(
            (e, i) =>
              `${i + 1}. [${escapeHtml(e.time)}] <b>${escapeHtml(e.context)}</b>: <code>${escapeHtml(e.message)}</code>`
          )
          .join("\n");

  await ctx.editMessageText(text, {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard([
      [Markup.button.callback("🧹 Logni tozalash", "adm:clear_errors")],
      [Markup.button.callback("⬅️ Ortga", "adm:home")],
    ]),
  });
});

bot.action("adm:clear_errors", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  recentErrors.length = 0;
  await ctx.answerCbQuery("Log tozalandi.");
  ctx.update.callback_query.data = "adm:errors";
  return bot.handleUpdate(ctx.update);
});

bot.action("adm:reward_now", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  await distributeDailyRewards();
  await ctx.answerCbQuery("21:00 mukofotlari tarqatildi! ✅", { show_alert: true });
});

bot.command("cancel", async (ctx) => {
  if (isAdmin(ctx) && adminStates.has(ctx.from.id)) {
    adminStates.delete(ctx.from.id);
    await ctx.reply("❌ Joriy amal bekor qilindi.", adminMainKeyboard());
  }
});

// --- GURUHDAGI TEZKOR ADMIN BUYRUQLARI ---
async function resolveTargetUser(ctx, explicitUserId) {
  const replyUser = ctx.message.reply_to_message?.from;
  if (replyUser && !replyUser.is_bot) {
    return { userId: replyUser.id, fullName: getFullName(replyUser) };
  }
  if (explicitUserId && !Number.isNaN(Number(explicitUserId))) {
    const uid = Number(explicitUserId);
    const existing = await User.findOne({ userId: uid, chatId: ctx.chat.id });
    return { userId: uid, fullName: existing ? existing.fullName : `Foydalanuvchi (${uid})` };
  }
  return null;
}

bot.command("give_coin", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("Bu buyruq faqat admin uchun.");
  if (ctx.chat.type === "private") return ctx.reply("Bu buyruqni guruh ichida ishlating.");

  const parts = ctx.message.text.trim().split(/\s+/);
  let targetUserId = null;
  let amount = 0;

  if (ctx.message.reply_to_message?.from) {
    amount = Number(parts[1]);
  } else {
    targetUserId = Number(parts[1]);
    amount = Number(parts[2]);
  }

  if (!Number.isInteger(amount) || amount === 0) {
    return ctx.reply(
      "Foydalanish: Reply orqali <code>/give_coin 200</code> yoki <code>/give_coin &lt;userId&gt; 200</code>",
      { parse_mode: "HTML" }
    );
  }

  const target = await resolveTargetUser(ctx, targetUserId);
  if (!target) return ctx.reply("Foydalanuvchi topilmadi.");

  const updated = await User.findOneAndUpdate(
    { userId: target.userId, chatId: ctx.chat.id },
    [
      {
        $set: {
          fullName: target.fullName,
          dailyMsgs: { $ifNull: ["$dailyMsgs", 0] },
          cards: { $ifNull: ["$cards", []] },
          coins: { $max: [0, { $add: [{ $ifNull: ["$coins", 0] }, amount] }] },
        },
      },
    ],
    { upsert: true, returnDocument: "after" }
  );

  await ctx.reply(
    `✅ Admin <b>${escapeHtml(target.fullName)}</b> balansini yangiladi (<b>${amount > 0 ? "+" : ""}${amount}</b>)!\n` +
      `💰 Yangi balans: <b>${updated.coins} coin</b>`,
    { parse_mode: "HTML" }
  );
});

bot.command("give_card", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("Bu buyruq faqat admin uchun.");
  if (ctx.chat.type === "private") return ctx.reply("Bu buyruqni guruh ichida ishlating.");

  const parts = ctx.message.text.trim().split(/\s+/);
  let targetUserId = null;
  let cardId = "";

  if (ctx.message.reply_to_message?.from) {
    cardId = (parts[1] || "").toLowerCase();
  } else {
    targetUserId = Number(parts[1]);
    cardId = (parts[2] || "").toLowerCase();
  }

  const cardDoc = await getCardById(cardId);
  if (!cardDoc) {
    const allCards = await getAllCards();
    const validIds = allCards.map((c) => escapeHtml(c.cardId)).join(", ");
    return ctx.reply(
      `Foydalanish: Reply orqali <code>/give_card santa</code> yoki <code>/give_card &lt;userId&gt; santa</code>\nMavjud kartalar: <code>${validIds}</code>`,
      { parse_mode: "HTML" }
    );
  }

  const target = await resolveTargetUser(ctx, targetUserId);
  if (!target) return ctx.reply("Foydalanuvchi topilmadi.");

  const updatedUser = await User.findOneAndUpdate(
    { userId: target.userId, chatId: ctx.chat.id },
    {
      $setOnInsert: { coins: 0, dailyMsgs: 0 },
      $set: { fullName: target.fullName },
      $push: {
        cards: {
          cardId: cardDoc.cardId,
          cardName: cardDoc.name,
          rarity: cardDoc.rarityLabel,
        },
      },
    },
    { upsert: true, returnDocument: "after" }
  );

  await ctx.reply(
    `🎁 Admin <b>${escapeHtml(target.fullName)}</b> ga <b>${escapeHtml(cardDoc.name)}</b> (${escapeHtml(cardDoc.rarityLabel)}) kartasini sovg‘a qildi!`,
    { parse_mode: "HTML" }
  );

  await checkAndGrantCollectionReward(updatedUser, ctx.chat.id);
});

bot.command("reward_now", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("Bu buyruq faqat admin uchun.");
  await distributeDailyRewards();
  await ctx.reply("✅ Kunlik Top-5 mukofotlari tarqatildi.");
});

// --- XABARLARNI QAYTA ISHLASH ---
bot.on("message", async (ctx, next) => {
  if (ctx.chat?.type === "private" && isAdmin(ctx) && adminStates.has(ctx.from.id)) {
    const state = adminStates.get(ctx.from.id);
    const text = (ctx.message?.text || "").trim();

    if (text.startsWith("/")) {
      return next();
    }

    try {
      if (state.step === "editcard_input") {
        const cardDoc = await getCardById(state.data.cardId);
        if (!cardDoc) {
          adminStates.delete(ctx.from.id);
          return ctx.reply("Karta topilmadi.", adminMainKeyboard());
        }

        const photos = ctx.message?.photo;
        if (photos && photos.length > 0) {
          cardDoc.photoFileId = photos[photos.length - 1].file_id;
          await cardDoc.save();
          await notifyChannelCardEvent("edited", cardDoc);
          adminStates.delete(ctx.from.id);
          return ctx.replyWithPhoto(cardDoc.photoFileId, {
            caption: `✅ <b>${escapeHtml(cardDoc.name)}</b> kartasining rasmi yangilandi!`,
            parse_mode: "HTML",
            ...adminMainKeyboard(),
          });
        }

        const firstSpace = text.indexOf(" ");
        if (firstSpace === -1) {
          return ctx.reply(
            "Format: <code>name Yangi Ism</code> yoki <code>rarity mythic</code> yoki <code>grabName yangi_ism</code>",
            { parse_mode: "HTML" }
          );
        }

        const prop = text.slice(0, firstSpace).trim().toLowerCase();
        const val = text.slice(firstSpace + 1).trim();

        if (!val) {
          return ctx.reply("Qiymat bo‘sh bo‘lmasligi kerak.");
        }

        if (prop === "name") {
          cardDoc.name = val;
        } else if (prop === "rarity") {
          const rKey = val.toLowerCase();
          if (!RARITIES[rKey]) {
            return ctx.reply(
              "Noto‘g‘ri rarity! <code>common</code>, <code>uncommon</code>, <code>rare</code>, <code>legendary</code>, <code>limited</code>, <code>mythic</code>",
              { parse_mode: "HTML" }
            );
          }
          cardDoc.rarityKey = rKey;
          cardDoc.rarityLabel = RARITIES[rKey].label;
        } else if (prop === "grabname") {
          cardDoc.grabName = val.toLowerCase();
        } else {
          return ctx.reply("Faqat <code>name</code>, <code>rarity</code> yoki <code>grabName</code> ni o‘zgartirish mumkin.", {
            parse_mode: "HTML",
          });
        }

        await cardDoc.save();
        await notifyChannelCardEvent("edited", cardDoc);
        adminStates.delete(ctx.from.id);
        return ctx.reply(
          `✅ Karta yangilandi: <b>${escapeHtml(cardDoc.name)}</b> (<code>${escapeHtml(cardDoc.cardId)}</code>)\n` +
            `• Turi: <b>${escapeHtml(cardDoc.rarityLabel)}</b>\n` +
            `• Buyruq: <code>/santa ${escapeHtml(cardDoc.grabName)}</code>`,
          { parse_mode: "HTML", ...adminMainKeyboard() }
        );
      }

      if (state.step === "addcard_photo") {
        const photos = ctx.message?.photo;
        if (!photos || photos.length === 0) {
          return ctx.reply("Iltimos, karta uchun <b>rasm</b> yuboring (bekor qilish: <code>/cancel</code>).", {
            parse_mode: "HTML",
          });
        }
        state.data.photoFileId = photos[photos.length - 1].file_id;
        state.step = "addcard_name";
        adminStates.set(ctx.from.id, state);

        return ctx.reply(
          "✅ Rasm qabul qilindi (2/4).\n\n" +
            "2-qadam: Kartadagi <b>qahramon nomini</b> kiriting (masalan: <code>Rudolf Bug‘usi</code>):",
          { parse_mode: "HTML" }
        );
      }

      if (state.step === "addcard_name") {
        if (!text) return ctx.reply("Qahramon nomini matn ko‘rinishida kiriting:");
        state.data.name = text;
        state.step = "addcard_rarity";
        adminStates.set(ctx.from.id, state);

        const rarityList = Object.keys(RARITIES)
          .map((k) => `• <code>${escapeHtml(k)}</code> — ${escapeHtml(RARITIES[k].label)}`)
          .join("\n");

        return ctx.reply(
          "✅ Qahramon nomi saqlandi (3/4).\n\n" +
            "3-qadam: Karta <b>turini</b> yozing:\n" +
            rarityList,
          { parse_mode: "HTML" }
        );
      }

      if (state.step === "addcard_rarity") {
        const rarityKey = text.toLowerCase();
        if (!RARITIES[rarityKey]) {
          return ctx.reply(
            "Noto‘g‘ri tur! Quyidagilardan birini yozing:\n" +
              "<code>common</code>, <code>uncommon</code>, <code>rare</code>, <code>legendary</code>, <code>limited</code>, <code>mythic</code>",
            { parse_mode: "HTML" }
          );
        }
        state.data.rarityKey = rarityKey;
        state.data.rarityLabel = RARITIES[rarityKey].label;
        state.step = "addcard_grabname";
        adminStates.set(ctx.from.id, state);

        return ctx.reply(
          "✅ Karta turi saqlandi (4/4).\n\n" +
            "4-qadam: Foydalanuvchilar kartani tutib olish uchun <code>/santa &lt;ism&gt;</code> buyrug‘ida yozadigan <b>ismni</b> kiriting\n" +
            "(masalan: <code>rudolf</code> — guruhda <code>/santa rudolf</code> deb yoziladi):",
          { parse_mode: "HTML" }
        );
      }

      if (state.step === "addcard_grabname") {
        const grabName = text.toLowerCase();
        if (!grabName) {
          return ctx.reply("Tutib olish uchun ism kiriting (masalan: <code>rudolf</code>):", { parse_mode: "HTML" });
        }

        let baseId = slugifyId(grabName);
        let uniqueId = baseId;
        let counter = 1;
        while (await CardModel.exists({ cardId: uniqueId })) {
          uniqueId = `${baseId}_${counter}`;
          counter += 1;
        }

        const newCard = await CardModel.create({
          cardId: uniqueId,
          name: state.data.name,
          rarityKey: state.data.rarityKey,
          rarityLabel: state.data.rarityLabel,
          grabName,
          photoFileId: state.data.photoFileId,
        });

        await notifyChannelCardEvent("added", newCard);
        adminStates.delete(ctx.from.id);

        return ctx.replyWithPhoto(newCard.photoFileId, {
          caption:
            `🎉 <b>Yangi karta muvaffaqiyatli qo‘shildi!</b>\n\n` +
            `🆔 Karta ID: <code>${escapeHtml(newCard.cardId)}</code>\n` +
            `🃏 Qahramon: <b>${escapeHtml(newCard.name)}</b>\n` +
            `✨ Turi: <b>${escapeHtml(newCard.rarityLabel)}</b>\n` +
            `🎯 Tutib olish buyrug‘i: <code>/santa ${escapeHtml(newCard.grabName)}</code>`,
          parse_mode: "HTML",
          ...adminMainKeyboard(),
        });
      }

      if (state.step === "broadcast") {
        adminStates.delete(ctx.from.id);
        const groups = await ChatCounter.find({ botActive: true });
        let sent = 0;
        let failed = 0;

        for (const g of groups) {
          try {
            await bot.telegram.sendMessage(
              g.chatId,
              `📢 <b>Christmas Games E'loni:</b>\n\n${escapeHtml(text)}`,
              { parse_mode: "HTML" }
            );
            sent += 1;
          } catch (err) {
            failed += 1;
            logError(`broadcast:${g.chatId}`, err);
          }
        }

        return ctx.reply(
          `✅ E'lon yuborildi!\n• Muvaffaqiyatli: <b>${sent}</b> guruh\n• Xatolik: <b>${failed}</b> guruh`,
          { parse_mode: "HTML", ...adminMainKeyboard() }
        );
      }

      if (state.step === "config") {
        const [field, rawVal] = text.split(/\s+/);
        const val = Number(rawVal);
        const allowed = ["spawnEvery", "giftEvery", "dailyRewardCoins"];

        if (!allowed.includes(field) || !Number.isInteger(val) || val <= 0) {
          return ctx.reply(
            "Noto‘g‘ri format! Masalan: <code>spawnEvery 20</code> yoki <code>dailyRewardCoins 300</code>",
            { parse_mode: "HTML" }
          );
        }

        const cfg = await getConfig();
        cfg[field] = val;
        await cfg.save();
        adminStates.delete(ctx.from.id);

        return ctx.reply(`✅ Sozlama yangilandi: <code>${escapeHtml(field)}</code> = <b>${val}</b>`, {
          parse_mode: "HTML",
          ...adminMainKeyboard(),
        });
      }

      const parts = text.split(/\s+/);
      const chatId = Number(parts[0]);
      const userId = Number(parts[1]);

      if (!chatId || !userId || Number.isNaN(chatId) || Number.isNaN(userId)) {
        return ctx.reply(
          "Noto‘g‘ri <code>chatId</code> yoki <code>userId</code>! Masalan: <code>-1001234567890 123456789</code>",
          { parse_mode: "HTML" }
        );
      }

      if (state.step === "check_user") {
        adminStates.delete(ctx.from.id);
        const u = await User.findOne({ chatId, userId });
        if (!u) {
          return ctx.reply("Ushbu guruhda bunday foydalanuvchi topilmadi.", adminMainKeyboard());
        }
        const cardSummary = u.cards.length
          ? u.cards.map((c) => `• ${escapeHtml(c.cardName)} (<code>${escapeHtml(c.cardId)}</code>)`).join("\n")
          : "Kartalar yo‘q";

        return ctx.reply(
          `🔍 <b>Foydalanuvchi ma'lumoti</b>\n\n` +
            `👤 Ism: <b>${escapeHtml(u.fullName)}</b> (<code>${u.userId}</code>)\n` +
            `💬 Guruh: <code>${u.chatId}</code>\n` +
            `💰 Coinlar: <b>${u.coins}</b>\n` +
            `📊 Bugungi xabarlar: <b>${u.dailyMsgs}</b>\n` +
            `🃏 Kartalar (<b>${u.cards.length} ta</b>):\n${cardSummary}`,
          { parse_mode: "HTML", ...adminMainKeyboard() }
        );
      }

      if (state.step === "coin") {
        const amount = Number(parts[2]);
        if (!Number.isInteger(amount) || amount === 0) {
          return ctx.reply("Coin miqdori butun son (0 dan farqli) bo‘lishi kerak!", {
            parse_mode: "HTML",
          });
        }
        adminStates.delete(ctx.from.id);
        const u = await User.findOneAndUpdate(
          { chatId, userId },
          [
            {
              $set: {
                fullName: { $ifNull: ["$fullName", `Foydalanuvchi (${userId})`] },
                dailyMsgs: { $ifNull: ["$dailyMsgs", 0] },
                cards: { $ifNull: ["$cards", []] },
                coins: { $max: [0, { $add: [{ $ifNull: ["$coins", 0] }, amount] }] },
              },
            },
          ],
          { upsert: true, returnDocument: "after" }
        );
        return ctx.reply(
          `✅ Coin yangilandi! <b>${escapeHtml(u.fullName)}</b> balansi: <b>${u.coins} coin</b>`,
          { parse_mode: "HTML", ...adminMainKeyboard() }
        );
      }

      if (state.step === "give_card") {
        const cardId = (parts[2] || "").toLowerCase();
        const cardDoc = await getCardById(cardId);
        if (!cardDoc) {
          return ctx.reply(`Noto‘g‘ri karta ID: <code>${escapeHtml(cardId)}</code>`, { parse_mode: "HTML" });
        }
        adminStates.delete(ctx.from.id);
        const u = await User.findOneAndUpdate(
          { chatId, userId },
          {
            $setOnInsert: { fullName: `Foydalanuvchi (${userId})`, coins: 0, dailyMsgs: 0 },
            $push: {
              cards: {
                cardId: cardDoc.cardId,
                cardName: cardDoc.name,
                rarity: cardDoc.rarityLabel,
              },
            },
          },
          { upsert: true, returnDocument: "after" }
        );
        await checkAndGrantCollectionReward(u, chatId);
        return ctx.reply(
          `🎁 <b>${escapeHtml(u.fullName)}</b> ga <b>${escapeHtml(cardDoc.name)}</b> kartasi berildi!`,
          { parse_mode: "HTML", ...adminMainKeyboard() }
        );
      }

      if (state.step === "take_card") {
        const cardId = (parts[2] || "").toLowerCase();
        const cardDoc = await getCardById(cardId);
        if (!cardDoc) {
          return ctx.reply(`Noto‘g‘ri karta ID: <code>${escapeHtml(cardId)}</code>`, { parse_mode: "HTML" });
        }
        const u = await User.findOne({ chatId, userId });
        if (!u || !removeOneCard(u, cardId)) {
          return ctx.reply("Foydalanuvchida bu kartadan topilmadi.");
        }
        await u.save();
        adminStates.delete(ctx.from.id);
        return ctx.reply(
          `🗑 <b>${escapeHtml(u.fullName)}</b> dan <b>${escapeHtml(cardDoc.name)}</b> kartasi olib tashlandi.`,
          { parse_mode: "HTML", ...adminMainKeyboard() }
        );
      }
    } catch (err) {
      logError("adminStateHandler", err);
      return ctx.reply("Xatolik yuz berdi. Qaytadan urinib ko‘ring.");
    }
  }

  // Guruhdagi xabarlarni kuzatish
  if (!isGroupChat(ctx)) {
    return next();
  }
  if (!ctx.from || ctx.from.is_bot) {
    return next();
  }

  const chatId = ctx.chat.id;
  const chatTitle = ctx.chat.title || "Guruh";
  const userId = ctx.from.id;
  const fullName = getFullName(ctx.from);

  await User.findOneAndUpdate(
    { userId, chatId },
    {
      $setOnInsert: { coins: 0, cards: [] },
      $set: { fullName },
      $inc: { dailyMsgs: 1 },
    },
    { upsert: true }
  );

  const hasActiveSpawn = activeSpawns.has(chatId);

  let counter = await ChatCounter.findOneAndUpdate(
    { chatId },
    {
      $set: { title: chatTitle, botActive: true },
      $inc: {
        spawnCount: hasActiveSpawn ? 0 : 1,
        giftCount: 1,
      },
    },
    { upsert: true, returnDocument: "after" }
  );

  if (counter.paused) {
    // To‘xtatilgan guruhda hisoblagichlar yig‘ilib qolmasin —
    // aks holda qayta yoqilganda darhol spawn/sovg‘a boshlanadi.
    if (counter.spawnCount !== 0 || counter.giftCount !== 0) {
      await ChatCounter.updateOne({ chatId }, { $set: { spawnCount: 0, giftCount: 0 } });
    }
    return next();
  }

  const cfg = await getConfig();
  const effectiveSpawnEvery = getEffectiveSpawnEvery(cfg, counter);

  if (!hasActiveSpawn && counter.spawnCount >= effectiveSpawnEvery) {
    counter.spawnCount = 0;
    await counter.save();

    try {
      await triggerSpawnInChat(chatId);
    } catch (err) {
      logError("autoSpawn", err);
    }
  }

  if (counter.giftCount >= cfg.giftEvery) {
    counter.giftCount = 0;
    await counter.save();

    try {
      await triggerGiftInChat(chatId);
    } catch (err) {
      logError("autoGift", err);
    }
  }

  return next();
});

// --- SOAT 21:00 DA TOP-5 GA MUKOFOT BERISH + MUDDATI O'TGAN TRADE LARNI TOZALASH ---
let dailyRewardRun = null;

async function distributeDailyRewards() {
  if (dailyRewardRun) return dailyRewardRun;
  dailyRewardRun = distributeDailyRewardsOnce();
  try {
    return await dailyRewardRun;
  } finally {
    dailyRewardRun = null;
  }
}

async function distributeDailyRewardsOnce() {
  const cfg = await getConfig();
  const rewardDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tashkent",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const activeChatIds = await User.distinct("chatId", { dailyMsgs: { $gt: 0 } });

  for (const chatId of activeChatIds) {
    const g = await ChatCounter.findOne({ chatId });
    if (g?.paused || g?.botActive === false) continue;

    const top5 = await User.find({
      chatId,
      dailyMsgs: { $gt: 0 },
    })
      .sort({ dailyMsgs: -1 })
      .limit(5);

    if (top5.length === 0) continue;

    let text = "🕘 <b>Soat 21:00 bo‘ldi! Bugungi eng faol Top-5 g‘oliblar:</b>\n\n";
    let paidCount = 0;

    for (let i = 0; i < top5.length; i++) {
      const winner = top5[i];
      const paid = await User.findOneAndUpdate(
        { _id: winner._id, lastRewardDate: { $ne: rewardDate } },
        { $inc: { coins: cfg.dailyRewardCoins }, $set: { lastRewardDate: rewardDate } },
        { returnDocument: "after" }
      );
      if (!paid) continue;
      paidCount += 1;

      text += `${i + 1}. <a href="tg://user?id=${paid.userId}">${escapeHtml(paid.fullName)}</a> — ${winner.dailyMsgs} xabar (<b>+${cfg.dailyRewardCoins} coin</b> 💰)\n`;
    }

    if (paidCount === 0) continue;
    text += "\n🔄 Kunlik xabarlar hisoblagichi yangilandi. Ertaga yana bellashamiz!";

    try {
      await bot.telegram.sendMessage(chatId, text, { parse_mode: "HTML" });
    } catch (err) {
      logError(`distributeDailyRewards:${chatId}`, err);
    }
  }

  await User.updateMany({}, { $set: { dailyMsgs: 0 } });
  await Trade.updateMany(
    { status: "pending", expiresAt: { $lt: new Date() } },
    { $set: { status: "expired" } }
  );
}

cron.schedule(
  "0 21 * * *",
  async () => {
    console.log("Soat 21:00 — Top-5 coinlar hisoblanmoqda...");
    await distributeDailyRewards();
  },
  {
    timezone: "Asia/Tashkent",
  }
);

bot.catch((err, ctx) => {
  logError(`bot.catch:${ctx?.updateType || "unknown"}`, err);
});

async function registerBotCommands() {
  try {
    await bot.telegram.setMyCommands([
      { command: "christmas", description: "Rojdestvo profili va kartalar" },
      { command: "santa", description: "Paydo bo‘lgan kartani tutib olish (<ism>)" },
      { command: "cards", description: "Barcha kartalar katalogi" },
      { command: "daily", description: "Kunlik coin bonus" },
      { command: "shop", description: "Sandiqlar do‘koni" },
      { command: "market", description: "O‘yinchilar bozori" },
      { command: "sell", description: "Bitta kartani sotish" },
      { command: "sell_dupes", description: "Dublikat kartalarni sotish" },
      { command: "gift", description: "Reply orqali karta sovg‘a qilish" },
      { command: "trade", description: "Reply orqali karta almashtirish" },
      { command: "top", description: "Bugungi faollar reytingi" },
      { command: "rules", description: "O‘yin qoidalari" },
      { command: "setspawn", description: "Guruh spawn oralig‘i (admin)" },
    ]);
  } catch (err) {
    logError("registerBotCommands", err);
  }
}

async function startBot() {
  try {
    await mongoose.connect(MONGO_URL);
    await getConfig();
    await registerBotCommands();
    console.log("MongoDB bazasiga muvaffaqiyatli ulandi!");

    // Aktiv spawnlarni bot ishga tushishidan OLDIN tiklaymiz —
    // aks holda birinchi xabarlarda spawn ikki marta yaratilishi mumkin.
    await restoreActiveSpawns();
    await bot.launch();
    console.log("Christmas Games boti ishga tushdi!");
  } catch (err) {
    logError("startBot", err);
    process.exit(1);
  }
}

startBot();

function shutdown(signal) {
  bot.stop(signal);
  server.close(() => {
    process.exit(0);
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));