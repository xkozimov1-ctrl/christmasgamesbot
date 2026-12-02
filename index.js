import "dotenv/config";
import http from "node:http";
import { createHash } from "node:crypto";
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

let ready = false;
const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(ready && mongoose.connection.readyState === 1 ? 200 : 503, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ status: ready && mongoose.connection.readyState === 1 ? "ok" : "starting", service: "christmas-games-bot" }));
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
    collection: { type: String, enum: ["anime", "christmas"] },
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
    lastLeaderboardPeriod: String,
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
  reservationId: String,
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
const messageStreaks = new Map();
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

// Kartalar va coinlar bir tranzaksiyada saqlanadi.
async function runInTransaction(work) {
  return mongoose.connection.transaction(work);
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
  if (text.length <= TG_MESSAGE_LIMIT) return ctx.reply(text, extra);
  const { parse_mode, ...options } = extra;
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"' };
  const plain = parse_mode === "HTML"
    ? text.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot);/g, (_, key) => entities[key])
    : text;
  for (const part of splitMessage(plain)) await ctx.reply(part, options);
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

function cardKey(id) {
  return createHash("sha256").update(id).digest("hex").slice(0, 24);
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

  const rewards = [
    ["rarePlusRewardClaimed", allCards.filter((c) => RARE_PLUS_TIERS.has(c.rarityKey)), RARE_PLUS_REWARD_COINS, "Nodir+ kolleksiya"],
    ["collectionRewardClaimed", allCards, FULL_COLLECTION_REWARD_COINS, "To‘liq kolleksiya"],
  ];
  for (const [flag, cards, coins, name] of rewards) {
    if (!cards.length) continue;
    const paid = await User.findOneAndUpdate(
      { _id: userDoc._id, [flag]: { $ne: true }, "cards.cardId": { $all: cards.map((c) => c.cardId) } },
      { $set: { [flag]: true }, $inc: { coins } },
      { returnDocument: "after" }
    );
    if (paid) {
      try {
        await bot.telegram.sendMessage(chatId, `🏆 ${escapeHtml(paid.fullName)} — ${name}, +${coins} coin!`, { parse_mode: "HTML" });
      } catch (err) { logError("collectionRewardNotify", err); }
    }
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
  clearTimeout(activeSpawns.get(chatId)?.timer);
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
  const pending = await ActiveSpawn.find({ expiresAt: { $gt: now }, messageId: { $gt: 0 } }).lean();
  for (const spawn of pending) scheduleSpawnExpiry(spawn.chatId, spawn);
}

// Guruhga karta spawn qilish (ism ko'rsatilmaydi)
async function triggerSpawnInChat(chatId, customCard = null) {
  const cards = await getAllCards();
  const cardObj = customCard || randomItem(cards);
  if (!cardObj) return null;

  const card = cardObj.toObject ? cardObj.toObject() : cardObj;

  const now = new Date();
  const reservationId = new mongoose.Types.ObjectId().toHexString();
  try {
    await ActiveSpawn.findOneAndUpdate(
      { chatId, expiresAt: { $lte: now } },
      { $set: { card, messageId: 0, expiresAt: new Date(+now + SPAWN_TIMEOUT_MS), reservationId } },
      { upsert: true }
    );
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }

  const caption =
    (HIGH_RARITY_ANNOUNCE.has(card.rarityKey) ? "🚨 <b>Yuqori darajali karta paydo bo‘ldi!</b>\n\n" : "❄️ <b>Yovvoyi Rojdestvo kartasi paydo bo‘ldi!</b>\n\n") +
    `✨ Turi: <b>${escapeHtml(card.rarityLabel)}</b>\n` +
    `⏳ Vaqt: <b>7 daqiqa</b>\n\n` +
    `Karta ismini topib tutib olish uchun yozing:\n` +
    `<code>/catch &lt;ism&gt;</code>`;

  try {
    const sent = card.photoFileId
      ? await bot.telegram.sendPhoto(chatId, card.photoFileId, { caption, parse_mode: "HTML" })
      : await bot.telegram.sendMessage(chatId, caption, { parse_mode: "HTML" });
    const spawn = await ActiveSpawn.findOneAndUpdate(
      { chatId, reservationId },
      { $set: { messageId: sent.message_id, expiresAt: new Date(Date.now() + SPAWN_TIMEOUT_MS) } },
      { returnDocument: "after" }
    );
    if (!spawn) return null;
    scheduleSpawnExpiry(chatId, spawn);
  } catch (err) {
    await ActiveSpawn.deleteOne({ chatId, reservationId, messageId: 0 });
    throw err;
  }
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
    await ChatCounter.updateOne({ chatId: ctx.chat.id }, { $set: { customSpawnEvery: null, spawnCount: 0 } });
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
bot.command(["santa", "catch", "guess"], async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Bu buyruq guruh ichida ishlaydi!");
  }
  if (!ctx.from || ctx.from.is_bot) return;

  const chatId = ctx.chat.id;
  const active = await ActiveSpawn.findOne({ chatId, messageId: { $gt: 0 }, expiresAt: { $gt: new Date() } }).lean();

  if (!active) {
    return ctx.reply("Hozir guruhda tutib olinadigan karta yo‘q.");
  }

  const spawnedCard = active.card;
  const parts = ctx.message.text.trim().split(/\s+/);
  const typedName = parts.slice(1).join(" ").trim().replace(/\s+/g, " ").toLowerCase();

  if (!typedName) {
    return ctx.reply("Karta ismini yozing! Masalan: <code>/santa &lt;ism&gt;</code>", { parse_mode: "HTML" });
  }

  const expectedGrabName = String(spawnedCard.grabName || "").trim().replace(/\s+/g, " ").toLowerCase();
  const expectedHeroName = String(spawnedCard.name || "").trim().replace(/\s+/g, " ").toLowerCase();

  if (typedName !== expectedGrabName && typedName !== expectedHeroName) {
    return ctx.reply("❌ Noto‘g‘ri ism! Qayta urinib ko‘ring.", { parse_mode: "HTML" });
  }


  const fullName = getFullName(ctx.from);
  const catchBonus = getCardCatchBonus(spawnedCard);
  const updatedUser = await runInTransaction(async (session) => {
    const deleteQuery = ActiveSpawn.findOneAndDelete({
      chatId,
      messageId: active.messageId,
      expiresAt: { $gt: new Date() },
    });
    if (session) deleteQuery.session(session);
    const claimedSpawn = await deleteQuery;
    if (!claimedSpawn) return;


    const counterUpdate = ChatCounter.findOneAndUpdate({ chatId }, { $set: { spawnCount: 0 } });
    if (session) counterUpdate.session(session);
    await counterUpdate;

    await featureEvent(chatId, ctx.from.id, "Tutildi", spawnedCard.cardId, session);
    return User.findOneAndUpdate(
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

  const local = activeSpawns.get(chatId);
  if (local?.messageId === active.messageId) {
    clearTimeout(local.timer);
    activeSpawns.delete(chatId);
  }
  if (!updatedUser) return ctx.reply("Bu karta allaqachon tutib olindi yoki vaqti tugadi.");

  const elapsed = Math.max(0, Math.floor((Date.now() - (+active.expiresAt - SPAWN_TIMEOUT_MS)) / 1000));
  await ctx.reply(
    `🎉 Tabriklaymiz! <b>${escapeHtml(fullName)}</b> kartani birinchi bo‘lib tutib oldi va profiliga qo‘shildi!\n\n` +
      `🃏 Qahramon: <b>${escapeHtml(spawnedCard.name)}</b>\n` +
      `✨ Turi: <b>${escapeHtml(spawnedCard.rarityLabel)}</b>\n` +
      `💰 Tutish bonusi: <b>+${catchBonus} coin</b> (Balans: <b>${updatedUser.coins}</b>)\n` +
      `⏱ Tutish vaqti: <b>${elapsed} soniya</b>\n` +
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
  const receiverName = getFullName(replyUser);
  const receiverDoc = await runInTransaction(async (session) => {
    const sender = await User.findOne({ userId: ctx.from.id, chatId }).session(session);
    if (!sender || !removeOneCard(sender, cardId)) return null;
    await sender.save({ session });
    await featureEvent(chatId, ctx.from.id, "Sovg‘a yuborildi", cardDoc.name, session);
    await featureEvent(chatId, replyUser.id, "Sovg‘a olindi", cardDoc.name, session);
    return User.findOneAndUpdate(
      { userId: replyUser.id, chatId },
      { $set: { fullName: receiverName }, $push: { cards: {
        cardId, cardName: cardDoc.name, rarity: cardDoc.rarityLabel,
      } } },
      { upsert: true, returnDocument: "after", session }
    );
  });
  if (!receiverDoc) return ctx.reply("Sizda bu karta yo‘q.");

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

    await notifyWishlist(chatId, cardId, ctx.from.id);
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
      await featureEvent(chatId, ctx.from.id, "Bozor xaridi", `${listing.cardName} · −${listing.price} coin`, session);
      await featureEvent(chatId, listing.sellerId, "Bozor savdosi", `${listing.cardName} · +${listing.price} coin`, session);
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

  const updated = await User.findOneAndUpdate(
    { _id: userDoc._id, $expr: { $eq: ["$cards._id", { $literal: userDoc.cards.map((card) => card._id) }] } },
    { $set: { cards: keptCards }, $inc: { coins: earnedCoins, __v: 1 } },
    { returnDocument: "after" }
  );
  if (!updated) return ctx.reply("Kartalar ro‘yxati o‘zgardi. Qayta urinib ko‘ring.");

  await ctx.reply(
    `♻️ <b>Dublikat kartalar sotildi!</b>\n\n` +
      `• Sotilgan ortiqcha kartalar: <b>${soldCount} ta</b>\n` +
      `• Qo‘shilgan coin: <b>+${earnedCoins} coin</b>\n` +
      `💰 Joriy balans: <b>${updated.coins} coin</b>`,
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

const PROFILE_PAGE_SIZE = 6;

async function loadChristmasProfile(ctx, ownerId, requestedPage, selectedCard, filter = "all") {
  const user = await User.findOne({ userId: ownerId, chatId: ctx.chat.id }).lean();
  const grouped = new Map();
  for (const owned of user?.cards ?? []) {
    const item = grouped.get(owned.cardId) ?? {
      id: owned.cardId,
      name: owned.cardName || owned.cardId,
      rarity: owned.rarity,
      count: 0,
    };
    item.count += 1;
    grouped.set(item.id, item);
  }

  const [favorite, collection] = await Promise.all([
    Feature.findOne(playerKey(ctx.chat.id, ownerId, "favorite", "cover")).lean(),
    grouped.size ? CardModel.find().select("collection cardId name rarityKey photoFileId").lean() : [],
  ]);
  const catalog = new Map(collection.map((card) => [card.cardId, card]));
  const cards = [...grouped.values()].filter((item) => {
    if (filter === "all") return true;
    const card = catalog.get(item.id);
    return card ? card.rarityKey === filter : item.rarity === RARITIES[filter].label;
  });
  const favoriteId = favorite?.data?.cardId;
  cards.sort((a, b) => Number(b.id === favoriteId) - Number(a.id === favoriteId));
  const pages = Math.max(1, Math.ceil(cards.length / PROFILE_PAGE_SIZE));
  const page = Math.min(requestedPage, pages - 1);
  const first = page * PROFILE_PAGE_SIZE;
  const visible = cards.slice(first, first + PROFILE_PAGE_SIZE);
  const images = new Map(visible.map((item) => [item.id, catalog.get(item.id)?.photoFileId]).filter(([, image]) => image));
  const chosen = visible[selectedCard];
  const cover = chosen && images.has(chosen.id) ? chosen : visible.find((item) => images.has(item.id));

  const completed = ["anime", "christmas"].some((name) => {
    const set = collection.filter((card) => collectionOf(card) === name);
    return set.length > 0 && set.every((card) => grouped.has(card.cardId));
  });
  const title = escapeHtml(String(user?.fullName || getFullName(ctx.from)).slice(0, 60));
  const lines = [
    `${completed ? "🏅 ❄️" : "🎄"} <b>${title} · Rojdestvo profili</b>`,
    `💰 ${user?.coins ?? 0} coin · 💬 ${user?.dailyMsgs ?? 0} xabar · 🃏 ${cards.length} xil karta`,
    "",
    ...visible.map((item, i) => {
      const name = escapeHtml(String(item.name).slice(0, 65));
      const rarity = item.rarity ? ` · ${escapeHtml(String(item.rarity).slice(0, 34))}` : "";
      return `${cover?.id === item.id ? "❄️" : "•"} ${first + i + 1}. <b>${name}</b> ×${item.count}${rarity}`;
    }),
  ];
  if (!visible.length) lines.push(filter === "all" ? "Hali kartalaringiz yo‘q." : "Bu toifada kartangiz yo‘q.");
  else if (!cover) lines.push("Bu sahifadagi kartalarning rasmi mavjud emas.");

  const prefix = "cgco:" + ownerId + ":" + filter + ":";
  const noop = prefix + "page";
  const nav = [
    Markup.button.callback("⬅️", page > 0 ? prefix + (page - 1) : noop),
    Markup.button.callback((page + 1) + "/" + pages, noop),
    Markup.button.callback("➡️", page + 1 < pages ? prefix + (page + 1) : noop),
  ];
  const cardButtons = visible.flatMap((item, i) => images.has(item.id)
    ? [Markup.button.callback((cover?.id === item.id ? "❄️ " : "") + (first + i + 1), prefix + page + ":" + i)]
    : []);
  const rows = [];
  if (cardButtons.length > 1) rows.push(cardButtons);
  if (pages > 1) rows.push(nav);
  rows.push([Markup.button.callback("🔎 " + (RARITIES[filter]?.label ?? "Barcha kartalar"), prefix + "filters")]);
  return {
    photo: cover && images.get(cover.id),
    caption: lines.join("\n"),
    options: { parse_mode: "HTML", ...Markup.inlineKeyboard(rows) },
  };
}

async function sendChristmasProfile(ctx, profile) {
  if (profile.photo) {
    try {
      return await ctx.replyWithPhoto(profile.photo, { ...profile.options, caption: profile.caption });
    } catch (err) {
      if ((err.response?.error_code ?? err.code) !== 400) throw err;
      logError("christmas:profilePhoto", err);
    }
  }
  return ctx.reply(profile.caption, profile.options);
}

bot.command("christmas", async (ctx) => {
  if (!isGroupChat(ctx)) {
    return ctx.reply("Bu buyruqni o‘yin o‘ynalayotgan guruh ichida yozing!");
  }
  if (!ctx.from || ctx.from.is_bot) return;
  const profile = await loadChristmasProfile(ctx, ctx.from.id, 0);
  await sendChristmasProfile(ctx, profile);
});

bot.action(/^cgco:(\d+):(all|common|uncommon|rare|legendary|limited|mythic):(page|filters|\d+)(?::([0-5]))?$/, async (ctx) => {
  const ownerId = Number(ctx.match[1]);
  if (ctx.from?.id !== ownerId) {
    return ctx.answerCbQuery("O‘z profilingizni /christmas orqali oching.");
  }

  await ctx.answerCbQuery();
  const [, , filter, target, selected] = ctx.match;
  if (target === "page" || !isGroupChat(ctx)) return;
  if (target === "filters") {
    const choices = [["all", "Hammasi"], ...Object.entries(RARITIES).map(([key, rarity]) => [key, rarity.label])];
    const buttons = choices.map(([key, label]) => Markup.button.callback(label, "cgco:" + ownerId + ":" + key + ":0"));
    await ctx.editMessageReplyMarkup(Markup.inlineKeyboard([
      buttons.slice(0, 2), buttons.slice(2, 4), buttons.slice(4, 6), buttons.slice(6),
      [Markup.button.callback("↩️ Profilga", "cgco:" + ownerId + ":" + filter + ":0")],
    ]).reply_markup);
    return;
  }
  const profile = await loadChristmasProfile(ctx, ownerId, Number(target), Number(selected), filter);
  const message = ctx.callbackQuery.message;
  const hadPhoto = Boolean(message?.photo?.length);
  try {
    if (hadPhoto && profile.photo) {
      await ctx.editMessageMedia(
        { type: "photo", media: profile.photo, caption: profile.caption, parse_mode: "HTML" },
        { reply_markup: profile.options.reply_markup }
      );
      return;
    }
    if (!hadPhoto && !profile.photo) {
      await ctx.editMessageText(profile.caption, profile.options);
      return;
    }
  } catch (err) {
    if (/message is not modified/i.test(err.description || err.message)) return;
    if ((err.response?.error_code ?? err.code) !== 400) throw err;
    logError("christmas:editProfile", err);
  }

  // Telegram requires a replacement message when switching between text and photo.
  await sendChristmasProfile(ctx, profile);
  try {
    await ctx.deleteMessage();
  } catch (err) {
    logError("christmas:deletePreviousPage", err);
  }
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

  const user = await User.findOneAndUpdate(
    { userId: clickerId, chatId, coins: { $gte: chest.price } },
    { $inc: { coins: -chest.price }, $push: { cards: {
      cardId: wonCard.cardId, cardName: wonCard.name, rarity: wonCard.rarityLabel,
    } } },
    { returnDocument: "after" }
  );
  if (!user) return ctx.answerCbQuery("Coinlaringiz yetarli emas.", { show_alert: true });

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
      `sell_card:${cardKey(item.id)}:${ctx.from.id}`
    ),
  ]);

  for (let i = 0; i < buttons.length; i += 25) await ctx.reply(
    `💰 <b>Kartalarni sotish bo‘limi</b>\nSotmoqchi bo‘lgan kartangizni tanlang (1 dona sotiladi):`,
    {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard(buttons.slice(i, i + 25)),
    }
  );
});

bot.action(/^sell_card:([a-z0-9_]+):(\d+)$/, async (ctx) => {
  if (!ctx.chat?.id || !ctx.from) {
    return ctx.answerCbQuery("Kontekst topilmadi.", { show_alert: true });
  }

  const key = ctx.match[1];
  const ownerId = Number(ctx.match[2]);

  if (ctx.from.id !== ownerId) {
    return ctx.answerCbQuery("Bu menyu boshqa o‘yinchi uchun! O‘zingiz /sell yozing.", {
      show_alert: true,
    });
  }

  const chatId = ctx.chat.id;
  const user = await User.findOne({ userId: ownerId, chatId });
  const owned = user?.cards.find((card) => cardKey(card.cardId) === key || card.cardId === key);
  const cardId = owned?.cardId;
  if (!owned) return ctx.answerCbQuery("Sizda bu kartadan qolmagan!", { show_alert: true });
  const cardDoc = await getCardById(cardId);
  const sellPrice = cardDoc ? getCardSellPrice(cardDoc) : 20;


  const paid = await User.findOneAndUpdate(
    { _id: user._id, "cards._id": owned._id },
    { $pull: { cards: { _id: owned._id } }, $inc: { coins: sellPrice, __v: 1 } },
    { returnDocument: "after" }
  );
  if (!paid) return ctx.answerCbQuery("Bu karta allaqachon sotilgan.");

  await ctx.answerCbQuery(`+${sellPrice} coin qo‘shildi!`);
  await ctx.editMessageText(
    `💸 <b>${escapeHtml(user.fullName)}</b> <b>${escapeHtml(cardDoc ? cardDoc.name : cardId)}</b> kartasini sotdi!\n\n` +
      `➕ Olindi: <b>+${sellPrice} coin</b>\n` +
      `💰 Joriy balans: <b>${paid.coins} coin</b>`,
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

  const result = await runInTransaction(async (session) => {
    const pending = await Trade.findOne({
      _id: tradeId, status: "pending", expiresAt: { $gt: new Date() },
    }).session(session);
    if (!pending) return null;
    const senderDoc = await User.findOne({ userId: pending.fromUserId, chatId: pending.chatId }).session(session);
    const targetDoc = await User.findOne({ userId: pending.toUserId, chatId: pending.chatId }).session(session);
    const fromCard = await CardModel.findOne({ cardId: pending.fromCardId }).session(session);
    const toCard = await CardModel.findOne({ cardId: pending.toCardId }).session(session);
    if (!fromCard || !toCard || !hasCard(senderDoc, pending.fromCardId) || !hasCard(targetDoc, pending.toCardId)) {
      pending.status = "declined";
      await pending.save({ session });
      return null;
    }
    removeOneCard(senderDoc, fromCard.cardId);
    removeOneCard(targetDoc, toCard.cardId);
    senderDoc.cards.push({ cardId: toCard.cardId, cardName: toCard.name, rarity: toCard.rarityLabel });
    targetDoc.cards.push({ cardId: fromCard.cardId, cardName: fromCard.name, rarity: fromCard.rarityLabel });
    await senderDoc.save({ session });
    await targetDoc.save({ session });
    await featureEvent(pending.chatId, pending.fromUserId, "Almashildi", toCard.cardId, session);
    await featureEvent(pending.chatId, pending.toUserId, "Almashildi", fromCard.cardId, session);
    pending.status = "accepted";
    await pending.save({ session });
    return { senderDoc, targetDoc, fromCard, toCard };
  });
  if (!result) return ctx.answerCbQuery("Taklif yakunlangan yoki kerakli karta mavjud emas.", { show_alert: true });
  const { senderDoc, targetDoc, fromCard, toCard } = result;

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

  const declined = await Trade.updateOne({ _id: tradeId, status: "pending", expiresAt: { $gt: new Date() } }, { $set: { status: "declined" } });
  if (!declined.modifiedCount) return ctx.answerCbQuery("Taklif yakunlangan.");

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

bot.action(/^adm:cards(?::(\d+))?$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const pageSize = 6;
  const total = await CardModel.countDocuments();
  const page = Math.min(Number(ctx.match[1] || 0), Math.max(0, Math.ceil(total / pageSize) - 1));
  const cards = await CardModel.find().sort({ createdAt: 1, _id: 1 }).skip(page * pageSize).limit(pageSize);

  if (cards.length === 0) {
    return ctx.editMessageText("Kartalar topilmadi.", {
      ...Markup.inlineKeyboard([[Markup.button.callback("⬅️ Ortga", "adm:home")]]),
    });
  }

  let text = "🃏 <b>Bazadagi kartalar (tahrirlash yoki o‘chirish):</b>\n\n";
  const rows = [];
  // Telegram cheklovlari: matn 4096 belgi, inline klaviatura 100 tugma.
  const visibleCards = cards;

  for (const c of visibleCards) {
    text +=
      `• <b>${escapeHtml(c.name.slice(0, 100))}</b> (<code>${escapeHtml(c.cardId.slice(0, 48))}</code>)\n` +
      `└ Turi: <code>${escapeHtml(c.rarityKey)}</code> | Ism: <code>/santa ${escapeHtml(c.grabName.slice(0, 80))}</code> | Rasm: ${c.photoFileId ? "✅" : "❌"}\n\n`;

    rows.push([
      Markup.button.callback(`✏️ ${c.cardId}`, `adm:editcard:${cardKey(c.cardId)}`),
      Markup.button.callback(`🗑 O‘chirish`, `adm:delcard:${cardKey(c.cardId)}`),
    ]);
  }

  if (cards.length > visibleCards.length) {
    text += `… yana <b>${cards.length - visibleCards.length}</b> ta karta ko‘rsatilmadi.\n`;
  }

  const nav = [];
  if (page > 0) nav.push(Markup.button.callback("⬅️ Oldingi", `adm:cards:${page - 1}`));
  if ((page + 1) * pageSize < total) nav.push(Markup.button.callback("Keyingi ➡️", `adm:cards:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback("⬅️ Ortga", "adm:home")]);

  await ctx.editMessageText(text, {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard(rows),
  });
});

bot.action(/^adm:editcard:([a-z0-9_]+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const key = ctx.match[1];
  const cardId = (await getAllCards()).find((card) => cardKey(card.cardId) === key || card.cardId === key)?.cardId;
  if (!cardId) return ctx.answerCbQuery("Karta topilmadi.", { show_alert: true });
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
      `• <code>grabName rudolf_pro</code>\n` +
      `• <code>collection anime</code> yoki <code>collection christmas</code>\n\n` +
      `Yoki yangi rasm yuborsangiz, karta rasmi yangilanadi (bekor qilish: <code>/cancel</code>).`,
    { parse_mode: "HTML" }
  );
});

bot.action(/^adm:delcard:([a-z0-9_]+)$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const key = ctx.match[1];
  const cardId = (await getAllCards()).find((card) => cardKey(card.cardId) === key || card.cardId === key)?.cardId;
  if (!cardId) return ctx.answerCbQuery("Karta topilmadi.", { show_alert: true });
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

bot.action(/^adm:groups(?::(\d+))?$/, async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery("Ruxsat yo‘q.", { show_alert: true });
  const cfg = await getConfig();
  const pageSize = 6;
  const total = await ChatCounter.countDocuments();
  const page = Math.min(Number(ctx.match[1] || 0), Math.max(0, Math.ceil(total / pageSize) - 1));
  const groups = await ChatCounter.find().sort({ _id: 1,  }).skip(page * pageSize).limit(pageSize);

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

  const nav = [];
  if (page > 0) nav.push(Markup.button.callback("⬅️ Oldingi", `adm:groups:${page - 1}`));
  if ((page + 1) * pageSize < total) nav.push(Markup.button.callback("Keyingi ➡️", `adm:groups:${page + 1}`));
  if (nav.length) rows.push(nav);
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
    await ctx.answerCbQuery(card ? "Karta chiqarildi." : "Faol karta bor yoki katalog bo‘sh.");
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
    if (!res) return ctx.answerCbQuery("Guruhda o‘yinchi yoki katalogda karta topilmadi.", { show_alert: true });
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
              `${i + 1}. [${escapeHtml(e.time)}] <b>${escapeHtml(e.context)}</b>: <code>${escapeHtml(e.message.slice(0, 240))}</code>`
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
          fullName: { $literal: target.fullName },
          dailyMsgs: { $ifNull: ["$dailyMsgs", 0] },
          cards: { $ifNull: ["$cards", []] },
          coins: { $max: [0, { $add: [{ $ifNull: ["$coins", 0] }, amount] }] },
        },
      },
    ],
    { upsert: true, returnDocument: "after", updatePipeline: true }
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
      $push: { cards: {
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

        const prop = text.slice(0, firstSpace).trim().replace(/\s+/g, " ").toLowerCase();
        const val = text.slice(firstSpace + 1).trim();

        if (!val || val.length > 100 || (prop === "grabname" && val.length > 64)) {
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
        } else if (prop === "collection" && ["anime", "christmas"].includes(val.toLowerCase())) {
          cardDoc.collection = val.toLowerCase();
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
        if (!text || text.length > 100) return ctx.reply("Qahramon nomini 1–100 belgida yozing.");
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
        if (!grabName || grabName.length > 64) {
          return ctx.reply("Tutib olish uchun ism kiriting (masalan: <code>rudolf</code>):", { parse_mode: "HTML" });
        }

        const baseId = slugifyId(grabName).slice(0, 30);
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
            for (const part of splitMessage(`📢 Christmas Games e’loni\n\n${text}`)) {
              await bot.telegram.sendMessage(g.chatId, part);
            }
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

        return replyLong(ctx,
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
          { upsert: true, returnDocument: "after", updatePipeline: true }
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
            $push: { cards: {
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
        const owned = u?.cards.find((card) => card.cardId === cardId);
        if (!owned) {
          return ctx.reply("Foydalanuvchida bu kartadan topilmadi.");
        }
        const removed = await User.updateOne({ _id: u._id, "cards._id": owned._id }, { $pull: { cards: { _id: owned._id } }, $inc: { __v: 1 } });
        if (!removed.modifiedCount) return ctx.reply("Karta allaqachon olib tashlangan.");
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

  // Faqat o‘yin guruhidagi oddiy xabarlarni sanaymiz.
  if (!isGroupChat(ctx) || !ctx.from || ctx.from.is_bot) return next();
  if ((ctx.message.entities || ctx.message.caption_entities || []).some(
    (entity) => entity.type === "bot_command" && entity.offset === 0
  )) return next();

  const chatId = ctx.chat.id;
  const chatTitle = ctx.chat.title || "Guruh";
  const userId = ctx.from.id;
  const fullName = getFullName(ctx.from);
  const now = Date.now();
  const last = messageStreaks.get(chatId);
  const streak = last?.userId === userId && now - last.at < 30000 ? last.count + 1 : 1;
  messageStreaks.set(chatId, { userId, at: now, count: streak });
  if (streak >= 10) return next();

  await User.findOneAndUpdate(
    { userId, chatId },
    {
      $setOnInsert: { coins: 0, cards: [] },
      $set: { fullName },
      $inc: { dailyMsgs: 1 },
    },
    { upsert: true }
  );

  const hasActiveSpawn = Boolean(await ActiveSpawn.exists({ chatId, expiresAt: { $gt: new Date() } }));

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
    await ChatCounter.updateOne({ chatId, paused: true }, { $set: { spawnCount: 0, giftCount: 0 } });
    return next();
  }

  const cfg = await getConfig();
  const snowstorm = !hasActiveSpawn && await Feature.exists({
    ...groupKey(chatId, "snowstorm", "event"), endsAt: { $gt: new Date() },
  });
  const interval = getEffectiveSpawnEvery(cfg, counter);
  const effectiveSpawnEvery = snowstorm ? Math.max(1, Math.ceil(interval / 2)) : interval;

  if (!hasActiveSpawn && counter.spawnCount >= effectiveSpawnEvery) {
    const claimed = await ChatCounter.updateOne(
      { chatId, paused: false, botActive: true, spawnCount: { $gte: effectiveSpawnEvery } },
      { $inc: { spawnCount: -effectiveSpawnEvery } }
    );
    if (claimed.modifiedCount) {
      try {
        const seasonal = snowstorm && Math.random() < 0.25
          ? randomItem((await getAllCards()).filter((card) => collectionOf(card) === "christmas" && card.rarityKey === "limited"))
          : null;
        await triggerSpawnInChat(chatId, seasonal || null);
      } catch (err) {
        logError("autoSpawn", err);
      }
    }
  }

  if (counter.giftCount >= cfg.giftEvery) {
    const claimed = await ChatCounter.updateOne(
      { chatId, paused: false, giftCount: { $gte: cfg.giftEvery } },
      { $inc: { giftCount: -cfg.giftEvery } }
    );

    try {
      if (claimed.modifiedCount) await triggerGiftInChat(chatId);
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
    try {
      const top5 = await runInTransaction(async (session) => {
        const group = await ChatCounter.findOneAndUpdate(
          { chatId, paused: { $ne: true }, botActive: { $ne: false }, lastLeaderboardPeriod: { $ne: rewardDate } },
          { $set: { lastLeaderboardPeriod: rewardDate } },
          { session }
        );
        if (!group) return [];
        const winners = await User.find({ chatId, dailyMsgs: { $gt: 0 } })
          .sort({ dailyMsgs: -1, userId: 1 }).limit(5).session(session).lean();
        await User.updateMany(
          { _id: { $in: winners.map((winner) => winner._id) }, lastRewardDate: { $ne: rewardDate } },
          { $inc: { coins: cfg.dailyRewardCoins }, $set: { lastRewardDate: rewardDate } },
          { session }
        );
        await User.updateMany(
          { chatId, dailyMsgs: { $gt: 0 } },
          { $set: { dailyMsgs: 0 } },
          { session }
        );
        return winners.filter((winner) => winner.lastRewardDate !== rewardDate);
      });
      if (!top5.length) continue;
      const lines = top5.map((winner, i) =>
        `${i + 1}. ${escapeHtml(winner.fullName)} — ${winner.dailyMsgs} xabar (+${cfg.dailyRewardCoins} coin)`
      );
      await bot.telegram.sendMessage(chatId, ["🏆 Kunlik Top-5", ...lines].join("\n"), { parse_mode: "HTML" });
    } catch (err) {
      logError(`distributeDailyRewards:${chatId}`, err);
    }
  }

  await Trade.updateMany(
    { status: "pending", expiresAt: { $lt: new Date() } },
    { $set: { status: "expired" } }
  );
}

cron.schedule(
  "0 21 * * *",
  async () => {
    console.log("Soat 21:00 — Top-5 coinlar hisoblanmoqda...");
    try { await distributeDailyRewards(); } catch (err) { logError("dailyCron", err); }
  },
  {
    timezone: "Asia/Tashkent",
  }
);

bot.catch((err, ctx) => {
  logError(`bot.catch:${ctx?.updateType || "unknown"}`, err);
  const message = "Amalni yakunlab bo‘lmadi. Holatini tekshirib, qayta urinib ko‘ring.";
  return (ctx.callbackQuery ? ctx.answerCbQuery(message, { show_alert: true }) : ctx.reply(message))
    .catch((replyError) => logError("errorReply", replyError));
});

async function registerBotCommands() {
  try {
    await bot.telegram.setMyCommands([
      { command: "favorite", description: "Profil muqovasini tanlash" },
      { command: "findcard", description: "Katalogdan karta qidirish" },
      { command: "spawnstatus", description: "Keyingi karta holati" },
      { command: "gamehelp", description: "Barcha o‘yin buyruqlari" },
      { command: "album", description: "Kolleksiya albomi" },
      { command: "quests", description: "Haftalik topshiriqlar" },
      { command: "auction", description: "Karta auksionlari" },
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

const featureSchema = new mongoose.Schema({
  chatId: Number,
  userId: Number,
  kind: String,
  key: String,
  data: mongoose.Schema.Types.Mixed,
  endsAt: Date,
}, { timestamps: true });
featureSchema.index({ chatId: 1, userId: 1, kind: 1, key: 1 }, { unique: true });
featureSchema.index({ kind: 1, endsAt: 1 });
const Feature = mongoose.model("ChristmasFeature", featureSchema);
const groupKey = (chatId, kind, key) => ({ chatId, userId: 0, kind, key });
const playerKey = (chatId, userId, kind, key) => ({ chatId, userId, kind, key });
const weekKey = () => String(Math.floor((Date.now() + 5 * 3600000 + 3 * 86400000) / 604800000));
const safeText = (value, max = 65) => escapeHtml(String(value ?? "").slice(0, max));
const inventoryCard = (card) => ({ cardId: card.cardId, cardName: card.name, rarity: card.rarityLabel });
const featureReply = (ctx, text) => replyLong(ctx, text, { parse_mode: "HTML" });
const argsOf = (ctx) => ctx.message.text.trim().split(/\s+/).slice(1);
const player = (ctx) => ({ chatId: ctx.chat.id, userId: ctx.from.id });
const normalizeAnswer = (v) => String(v ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const num = (v, max = 100000) => /^\d+$/.test(v ?? "") && Number.isSafeInteger(Number(v)) && Number(v) > 0 && Number(v) <= max ? Number(v) : 0;

function inGame(command, handler) {
  bot.command(command, async (ctx) => {
    if (!isGroupChat(ctx) || !ctx.from || ctx.from.is_bot) return ctx.reply("Bu buyruq o‘yin guruhida ishlaydi.");
    return handler(ctx, argsOf(ctx), player(ctx));
  });
}

function collectionOf(card) {
  if (card.collection) return card.collection;
  return /(?:alya|alisa|makima|hinata|miku|nezuko|sailor.?moon|usagi)/i.test(`${card.cardId} ${card.name}`)
    ? "anime" : "christmas";
}

async function featureEvent(chatId, userId, action, detail, session) {
  await new Feature({
    chatId, userId, kind: "history", key: new mongoose.Types.ObjectId().toHexString(),
    data: { action, detail, week: weekKey() },
  }).save({ session });
}

async function notifyWishlist(chatId, cardId, sellerId) {
  try {
    const wishes = await Feature.find({ chatId, kind: "wishlist", "data.ids": cardId, userId: { $ne: sellerId } }).limit(20).lean();
    if (!wishes.length) return;
    const mentions = wishes.map(({ userId }) => `<a href="tg://user?id=${userId}">⭐</a>`).join(" ");
    await bot.telegram.sendMessage(chatId, `${mentions} Istaklar ro‘yxatidagi <b>${safeText(cardId)}</b> bozorga qo‘yildi. /market`, { parse_mode: "HTML" });
  } catch (err) { logError("wishlist", err); }
}

inGame("wishlist", async (ctx, [action, id], { chatId, userId }) => {
  const key = playerKey(chatId, userId, "wishlist", "cards");
  if (action === "add" || action === "remove") {
    if (!id) return ctx.reply("/wishlist add karta_id yoki /wishlist remove karta_id");
    const cardId = id.toLowerCase();
    if (action === "remove") {
      await Feature.updateOne(key, { $pull: { "data.ids": cardId } });
      return ctx.reply("Istak ro‘yxatidan olib tashlandi.");
    }
    if (!await getCardById(cardId)) return ctx.reply("Karta topilmadi. /cards");
    try {
      await Feature.updateOne(key, { $setOnInsert: { data: { ids: [] } } }, { upsert: true });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
    const result = await Feature.updateOne(
      { ...key, $or: [{ "data.ids.2": { $exists: false } }, { "data.ids": cardId }] },
      { $addToSet: { "data.ids": cardId } }
    );
    return ctx.reply(result.matchedCount ? "Istak ro‘yxatiga qo‘shildi." : "Istak ro‘yxatida 3 ta karta bor.");
  }
  const ids = (await Feature.findOne(key).lean())?.data?.ids ?? [];
  await featureReply(ctx, ["⭐ Istaklar", ...ids.map((id) => safeText(id)), "", "/wishlist add karta_id", "/wishlist remove karta_id"].join("\n"));

});

async function sendCollectionPhotos(ctx, cards) {
  const photos = cards.filter((card) => card.photoFileId).map((card) => ({
    type: "photo", media: card.photoFileId, caption: String(card.name).slice(0, 100),
  }));
  if (!photos.length) return;
  if (photos.length > 1) {
    try { await ctx.replyWithMediaGroup(photos); return; }
    catch (err) {
      logError("collectionAlbum", err);
      if ((err.response?.error_code ?? err.code) !== 400) throw err;
    }
  }
  for (const photo of photos) {
    try { await ctx.replyWithPhoto(photo.media, { caption: photo.caption }); }
    catch (err) { logError("collectionPhoto", err); }
  }

}

inGame("album", async (ctx, [filter = "all", rawPage], { chatId, userId }) => {
  const allowed = ["all", "anime", "christmas", ...Object.keys(RARITIES)];
  if (!allowed.includes(filter)) return ctx.reply(`/album ${allowed.join(" | ")} [sahifa]`);
  const [catalog, user] = await Promise.all([getAllCards(), User.findOne({ chatId, userId }).lean()]);
  const owned = new Set((user?.cards ?? []).map((item) => item.cardId));
  const filtered = catalog.filter((card) => filter === "all" || filter === collectionOf(card) || filter === card.rarityKey);
  const total = Math.max(1, Math.ceil(filtered.length / 6));
  const page = Math.min(num(rawPage) || 1, total);
  const cards = filtered.slice((page - 1) * 6, page * 6);
  const sets = ["anime", "christmas"].map((name) => {
    const list = catalog.filter((card) => collectionOf(card) === name);
    const collected = list.filter((card) => owned.has(card.cardId)).length;
    return `${list.length && collected === list.length ? "🏅" : "▫️"} ${name === "anime" ? "Anime Christmas" : "Christmas"}: ${collected}/${list.length}`;
  });
  await featureReply(ctx, [`📖 Albom • ${page}/${total}`, ...sets, "",
    ...cards.map((card) => owned.has(card.cardId)
      ? `✅ <b>${safeText(card.name)}</b> · ${safeText(card.rarityLabel)}`
      : `👤 Topilmagan karta · ${safeText(card.rarityLabel)}`),
    "", `/album ${filter} ${page < total ? page + 1 : 1}`].join("\n"));
  await sendCollectionPhotos(ctx, cards.filter((card) => owned.has(card.cardId)));
});

inGame("showcase", async (ctx, args, { chatId, userId }) => {
  const key = playerKey(chatId, userId, "showcase", "cards");
  const user = await User.findOne({ chatId, userId }).lean();
  const owned = new Set((user?.cards ?? []).map((item) => item.cardId));
  if (args.length) {
    const ids = [...new Set(args.map((arg) => arg.toLowerCase()))];
    if (ids.length > 3 || ids.some((id) => !owned.has(id))) return ctx.reply("O‘zingdagi 3 tagacha kartani yoz: /showcase karta_id ...");
    await Feature.updateOne(key, { $set: { data: ids } }, { upsert: true });
  }
  const saved = await Feature.findOne(key).lean();
  const ids = (saved?.data ?? []).filter((id) => owned.has(id));
  if (!ids.length) return ctx.reply("Sevimli kartalaringni belgilash: /showcase karta_id karta_id");
  const cards = await CardModel.find({ cardId: { $in: ids } }).lean();
  await featureReply(ctx, `🖼 <b>Sevimli kartalar</b>\n${cards.map((card) => safeText(card.name)).join("\n")}`);
  await sendCollectionPhotos(ctx, cards);
});

inGame("history", async (ctx, _, { chatId, userId }) => {
  const rows = await Feature.find({ chatId, userId, kind: "history" }).sort({ createdAt: -1 }).limit(12).lean();
  await featureReply(ctx, ["📜 <b>Oxirgi amallar</b>", ...(rows.length ? rows.map((r) =>
    `• ${safeText(r.data.action)} — ${safeText(r.data.detail, 140)}`) : ["Hali amal qayd etilmagan."])].join("\n"));
});

inGame("collectors", async (ctx, _, { chatId }) => {
  const [users, catalog] = await Promise.all([
    User.find({ chatId, "cards.0": { $exists: true } }).select("fullName userId cards.cardId").lean(),
    getAllCards(),
  ]);
  const sets = ["anime", "christmas"].map((name) => catalog.filter((c) => collectionOf(c) === name));
  const rows = users.map((user) => {
    const owned = new Set(user.cards.map((c) => c.cardId));
    return { user, count: owned.size, sets: sets.filter((cards) => cards.length && cards.every((c) => owned.has(c.cardId))).length };
  }).sort((a, b) => b.count - a.count || b.sets - a.sets || a.user.userId - b.user.userId);
  await featureReply(ctx, ["🏆 <b>Kolleksionerlar</b>", ...(rows.length ? rows.slice(0, 10).map((r, i) =>
    `${i + 1}. ${safeText(r.user.fullName)} — ${r.count} xil karta, ${r.sets} to‘plam`) : ["Hali kolleksiya yo‘q."])].join("\n"));
});

inGame("quests", async (ctx, [mode], { chatId, userId }) => {
  const week = weekKey();
  const events = await Feature.find({ chatId, userId, kind: "history", "data.week": week, "data.action": { $in: ["Tutildi", "Almashildi"] } }).lean();
  const catches = new Set(events.filter((e) => e.data.action === "Tutildi").map((e) => e.data.detail));
  const catalog = await getAllCards();
  const quests = [
    { id: "catch", name: "3 xil karta tut", progress: catches.size, goal: 3, coins: 120 },
    { id: "trade", name: "Bitta karta almash", progress: events.filter((e) => e.data.action === "Almashildi").length, goal: 1, coins: 80 },
    { id: "winter", name: "2 xil Christmas kartasini tut", progress: catalog.filter((c) => collectionOf(c) === "christmas" && catches.has(c.cardId)).length, goal: 2, coins: 100 },
  ];
  if (mode === "claim") {
    const total = await runInTransaction(async (session) => {
      let coins = 0;
      for (const quest of quests) {
        if (quest.progress < quest.goal) continue;
        const result = await Feature.updateOne(playerKey(chatId, userId, "quest", `${week}:${quest.id}`), { $setOnInsert: { data: {} } }, { upsert: true, session });
        if (result.upsertedCount) coins += quest.coins;
      }
      if (coins) await User.updateOne({ chatId, userId }, { $inc: { coins } }, { session });
      return coins;
    });
    return ctx.reply(total ? `🎁 +${total} coin` : "Hozir olinadigan yangi mukofot yo‘q.");
  }
  await ctx.reply(["🎯 Haftalik topshiriqlar", ...quests.map((q) => `• ${q.name} (${Math.min(q.goal, q.progress)}/${q.goal}) · ${q.coins} coin`), "/quests claim"].join("\n"));
});

inGame("craft", async (ctx, [mode, id, rawCount], { chatId, userId }) => {
  const key = playerKey(chatId, userId, "craft", "shards");
  if (!["salvage", "make"].includes(mode)) {
    const shards = (await Feature.findOne(key).lean())?.data?.shards ?? 0;
    return ctx.reply(`🧩 Parchalar: ${shards}\n/craft salvage karta_id [son] (+5 parcha, bitta karta qoladi)\n/craft make karta_id (15–60 parcha)`);
  }
  const card = await getCardById((id || "").toLowerCase());
  if (!card) return ctx.reply("Karta topilmadi. /cards");
  const count = rawCount === undefined ? 1 : num(rawCount, 100);
  if (mode === "salvage" && !count) return ctx.reply("Karta sonini 1–100 oralig‘ida yozing.");
  const price = { common: 15, uncommon: 20, rare: 30, legendary: 45, limited: 60, mythic: 60 }[card.rarityKey] || 30;
  const result = await runInTransaction(async (session) => {
    const user = await User.findOne({ chatId, userId }).session(session);
    if (!user) return null;
    if (mode === "salvage") {
      if (user.cards.filter((item) => item.cardId === card.cardId).length <= count) return null;
      for (let i = 0; i < count; i++) removeOneCard(user, card.cardId);
      await Feature.updateOne(key, { $inc: { "data.shards": count * 5 } }, { upsert: true, session });
    } else {
      const spent = await Feature.updateOne({ ...key, "data.shards": { $gte: price } }, { $inc: { "data.shards": -price } }, { session });
      if (!spent.modifiedCount) return null;
      user.cards.push(inventoryCard(card));
    }
    await user.save({ session });
    await featureEvent(chatId, userId, mode === "make" ? "Yasaldi" : "Parchalandi", card.cardId, session);
    return user;
  });
  if (!result) return ctx.reply(mode === "make" ? `Bu karta uchun ${price} parcha kerak.` : "Yetarli dublikat yo‘q. Bitta nusxa qolishi kerak.");
  if (mode === "make") await checkAndGrantCollectionReward(result, chatId);
  return ctx.reply(mode === "make" ? `🃏 ${card.name} yasaldi.` : `🧩 +${count * 5} parcha.`);
});

inGame("auction", async (ctx, [mode, id, rawPrice, rawMinutes], { chatId, userId }) => {
  if (mode === "sell") {
    const price = num(rawPrice);
    const minutes = rawMinutes === undefined ? 15 : num(rawMinutes, 1440);
    const card = await getCardById((id || "").toLowerCase());
    if (!price || !minutes || !card) return ctx.reply("/auction sell karta_id narx [daqiqa]");
    const auction = await runInTransaction(async (session) => {
      const seller = await User.findOne({ chatId, userId }).session(session);
      if (!seller || !removeOneCard(seller, card.cardId)) return null;
      await seller.save({ session });
      return new Feature({
        ...groupKey(chatId, "auction", new mongoose.Types.ObjectId().toHexString()),
        endsAt: new Date(Date.now() + minutes * 60000),
        data: { status: "open", seller: userId, card: inventoryCard(card), price },
      }).save({ session });
    });
    if (!auction) return ctx.reply("Bu karta senda yo‘q.");
    await notifyWishlist(chatId, card.cardId, userId);
    return ctx.reply(`🔨 Auksion ochildi\nID: ${auction.key}\n/auction bid ${auction.key} ${price}`);
  }
  if (mode === "bid") {
    const price = num(rawPrice);
    if (!price || !/^[a-f0-9]{24}$/.test(id ?? "")) return ctx.reply("/auction bid lot_id coin");
    const result = await runInTransaction(async (session) => {
      const auction = await Feature.findOne({ ...groupKey(chatId, "auction", id), "data.status": "open", endsAt: { $gt: new Date() } }).session(session);
      if (!auction || auction.data.seller === userId) return "Faol lot topilmadi yoki lot o‘zingniki.";
      const previous = auction.data.bidder;
      const minimum = auction.data.price + (previous ? 1 : 0);
      if (price < minimum) return `Eng kam taklif ${minimum} coin.`;
      const cost = previous === userId ? price - auction.data.price : price;
      const held = await User.updateOne({ chatId, userId, coins: { $gte: cost } }, { $inc: { coins: -cost } }, { session });
      if (!held.modifiedCount) return "Coin yetarli emas.";
      if (previous && previous !== userId) {
        const refund = await User.updateOne({ chatId, userId: previous }, { $inc: { coins: auction.data.price } }, { session });
        if (!refund.matchedCount) throw new Error("Oldingi taklif egasi topilmadi.");
      }
      auction.data = { ...auction.data, bidder: userId, price };
      await auction.save({ session });
      return `✅ ${price} coinlik taklif qabul qilindi.`;
    });
    return ctx.reply(result);
  }
  const rows = await Feature.find({ chatId, kind: "auction", "data.status": "open", endsAt: { $gt: new Date() } }).sort({ endsAt: 1 }).limit(10).lean();
  await featureReply(ctx, ["🔨 <b>Auksion</b>", ...rows.map((r) =>
    `• ${safeText(r.data.card.cardName)} · ${r.data.price} coin\n<code>/auction bid ${r.key} ${r.data.price + (r.data.bidder ? 1 : 0)}</code>`),
    "/auction sell karta_id narx [daqiqa]"].join("\n"));
});

async function finishAuctions() {
  const due = await Feature.find({ kind: "auction", "data.status": "open", endsAt: { $lte: new Date() } }).sort({ endsAt: 1 }).limit(50).lean();
  for (const item of due) {
    try {
      const result = await runInTransaction(async (session) => {
        const lot = await Feature.findOneAndUpdate(
          { _id: item._id, "data.status": "open", endsAt: { $lte: new Date() } },
          { $set: { "data.status": "closed" } }, { session, returnDocument: "after" }
        );
        if (!lot) return null;
        const { seller, bidder, card, price } = lot.data;
        const recipient = await User.findOneAndUpdate({ chatId: lot.chatId, userId: bidder ?? seller },
          { $push: { cards: card } }, { session, returnDocument: "after" });
        if (!recipient) throw new Error("Auksion oluvchisi topilmadi.");
        if (bidder) {
          const paid = await User.updateOne({ chatId: lot.chatId, userId: seller }, { $inc: { coins: price } }, { session });
          if (!paid.matchedCount) throw new Error("Auksion sotuvchisi topilmadi.");
          await featureEvent(lot.chatId, bidder, "Auksion xaridi", `${card.cardName} · −${price} coin`, session);
          await featureEvent(lot.chatId, seller, "Auksion savdosi", `${card.cardName} · +${price} coin`, session);
        }
        return { recipient, card, bidder };
      });
      if (!result) continue;
      await checkAndGrantCollectionReward(result.recipient, item.chatId);
      await bot.telegram.sendMessage(item.chatId, `🔨 Auksion tugadi. ${result.card.cardName}: ${result.bidder ? result.recipient.fullName + " yutdi." : "karta egasiga qaytdi."}`);
    } catch (err) { logError("auction:finish", err); }
  }
}

inGame("secretsanta", async (ctx, [mode, id], { chatId, userId }) => {
  const key = groupKey(chatId, "secretSanta", "event");
  if (["open", "draw", "reveal"].includes(mode) && !await isGroupAdmin(ctx)) return ctx.reply("Bu amal guruh admini uchun.");
  if (mode === "open") {
    try {
      await Feature.create({ ...key, data: { status: "joining", players: [], pairs: [], gifts: [] } });
      return ctx.reply("🎅 Secret Santa ochildi! /secretsanta join");
    } catch (err) {
      if (err.code !== 11000) throw err;
      const reset = await Feature.updateOne({ ...key, "data.status": "revealed" }, { $set: { data: { status: "joining", players: [], pairs: [], gifts: [] } } });
      return ctx.reply(reset.modifiedCount ? "Yangi Secret Santa ochildi! /secretsanta join" : "Tadbir allaqachon ochiq.");
    }
  }
  if (mode === "join") {
    const result = await Feature.updateOne({ ...key, "data.status": "joining", "data.players.49": { $exists: false } }, { $addToSet: { "data.players": userId } });
    return ctx.reply(result.matchedCount ? "Ro‘yxatga qo‘shilding. Natijani shaxsiy chatda /secretwho orqali ko‘rasan." : "Ro‘yxat yopiq yoki 50 o‘yinchi yig‘ilgan.");
  }
  if (mode === "draw") {
    const event = await Feature.findOne({ ...key, "data.status": "joining" }).lean();
    if (!event || event.data.players.length < 3) return ctx.reply("Kamida 3 kishi qo‘shilishi kerak.");
    const ids = [...event.data.players];
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    const pairs = ids.map((giver, i) => ({ giver, receiver: ids[(i + 1) % ids.length] }));
    const draw = await Feature.updateOne({ _id: event._id, "data.status": "joining", "data.players": event.data.players }, { $set: { "data.status": "drawn", "data.pairs": pairs } });
    return ctx.reply(draw.modifiedCount ? "🎁 Juftliklar tayyor. Botga shaxsiy chatda /secretwho yozing." : "Ro‘yxat o‘zgardi. Qaytadan /secretsanta draw yozing.");
  }
  if (mode === "gift") {
    const card = await getCardById((id || "").toLowerCase());
    if (!card) return ctx.reply("/secretsanta gift karta_id");
    const gifted = await runInTransaction(async (session) => {
      const event = await Feature.findOne({ ...key, "data.status": "drawn", "data.gifts.giver": { $ne: userId } }).session(session);
      const pair = event?.data?.pairs.find((p) => p.giver === userId);
      if (!pair) return null;
      const sender = await User.findOne({ chatId, userId }).session(session);
      if (!sender || !removeOneCard(sender, card.cardId)) return null;
      await sender.save({ session });
      await User.updateOne({ chatId, userId: pair.receiver },
        { $setOnInsert: { fullName: `O‘yinchi ${pair.receiver}` }, $push: { cards: inventoryCard(card) } }, { session, upsert: true });
      event.data = { ...event.data, gifts: [...event.data.gifts, { giver: userId, receiver: pair.receiver, card: card.name }] };
      await event.save({ session });
      await featureEvent(chatId, userId, "Secret Santa", card.name, session);
      return pair.receiver;
    });
    if (!gifted) return ctx.reply("Sovg‘a berib bo‘lmadi. Kartani va tadbir holatini tekshir.");
    try { await bot.telegram.sendMessage(gifted, `🎁 Secret Santa senga ${card.name} kartasini berdi!`); }
    catch (err) { logError("secretSanta:notice", err); }
    return ctx.reply("🎁 Yashirin sovg‘a topshirildi.");
  }
  if (mode === "reveal") {
    const event = await Feature.findOneAndUpdate({ ...key, "data.status": "drawn" }, { $set: { "data.status": "revealed" } });
    if (!event) return ctx.reply("Ochiladigan tadbir yo‘q.");
    const users = await User.find({ chatId, userId: { $in: event.data.players } }).lean();
    const names = new Map(users.map((u) => [u.userId, u.fullName]));
    return featureReply(ctx, ["🎄 <b>Secret Santa sovg‘alari</b>", ...event.data.gifts.map((gift) =>
      `• ${safeText(names.get(gift.giver) || gift.giver)} → ${safeText(names.get(gift.receiver) || gift.receiver)} · ${safeText(gift.card)}`),
      ...(!event.data.gifts.length ? ["Bu tadbirda sovg‘a berilmadi."] : [])].join("\n"));
  }
  return ctx.reply("🎅 /secretsanta join\n/secretsanta gift karta_id\nAdmin: /secretsanta open · draw · reveal");
});

bot.command("secretwho", async (ctx) => {
  if (ctx.chat?.type !== "private") return ctx.reply("Juftlikni ko‘rish uchun botga shaxsiy chatda /secretwho yoz.");
  const events = await Feature.find({ kind: "secretSanta", "data.status": "drawn", "data.pairs.giver": ctx.from.id }).lean();
  if (!events.length) return ctx.reply("Faol juftliging yo‘q.");
  for (const event of events) {
    const pair = event.data.pairs.find((p) => p.giver === ctx.from.id);
    const [member, group] = await Promise.all([
      User.findOne({ chatId: event.chatId, userId: pair.receiver }).lean(),
      ChatCounter.findOne({ chatId: event.chatId }).lean(),
    ]);
    let name = member?.fullName;
    if (!name) {
      try { name = getFullName((await ctx.telegram.getChatMember(event.chatId, pair.receiver)).user); }
      catch (err) { logError("secretSanta:member", err); }
    }
    await ctx.reply(`🎁 ${group?.title ?? event.chatId}\nSovg‘a oluvchi: ${name ?? pair.receiver}\nGuruhda /secretsanta gift karta_id yoz.`);
  }
});

inGame("snowstorm", async (ctx, [mode], { chatId }) => {
  const key = groupKey(chatId, "snowstorm", "event");
  if (mode === "start") {
    if (!await isGroupAdmin(ctx)) return ctx.reply("Tadbirni guruh admini boshlaydi.");
    try {
      await Feature.updateOne({ ...key, endsAt: { $lte: new Date() } },
        { $set: { endsAt: new Date(Date.now() + 600000) } }, { upsert: true });
      return ctx.reply("❄️ Qor bo‘roni boshlandi! 10 daqiqa davomida kartalar tezroq chiqadi.");
    } catch (err) {
      if (err.code === 11000) return ctx.reply("Qor bo‘roni allaqachon davom etyapti.");
      throw err;
    }
  }
  const current = await Feature.findOne({ ...key, endsAt: { $gt: new Date() } }).lean();
  return ctx.reply(current ? `❄️ Qor bo‘roniga ${Math.ceil((+current.endsAt - Date.now()) / 60000)} daqiqa qoldi.` : "Qor bo‘roni faol emas. Admin: /snowstorm start");
});

inGame("quiz", async (ctx, [mode, ...args], { chatId, userId }) => {
  const key = groupKey(chatId, "quiz", "event");
  if (mode === "start") {
    if (!await isGroupAdmin(ctx)) return ctx.reply("Viktorinani guruh admini boshlaydi.");
    const catalog = await getAllCards();
    const card = randomItem(catalog.filter((c) => collectionOf(c) === "anime"));
    if (!card) return ctx.reply("Anime kartasi topilmadi.");
    const letters = [...String(card.name)];
    const masked = letters.map((ch, i) => i === 0 || !/\p{L}/u.test(ch) ? ch : "＿").join("");
    try {
      await Feature.updateOne({ ...key, endsAt: { $lte: new Date() } },
        { $set: { data: { cardId: card.cardId, answers: [card.name, card.grabName].map(normalizeAnswer) }, endsAt: new Date(Date.now() + 120000) } },
        { upsert: true });
    } catch (err) {
      if (err.code === 11000) return ctx.reply("Viktorina davom etyapti.");
      throw err;
    }
    return ctx.reply(`🧩 Bu kim? ${masked}\nTuri: ${card.rarityLabel}\n/quiz guess ism`);
  }
  if (mode !== "guess" || !args.length) return ctx.reply("/quiz guess ism · Admin: /quiz start");
  const won = await runInTransaction(async (session) => {
    const quiz = await Feature.findOneAndUpdate({ ...key, endsAt: { $gt: new Date() }, "data.answers": normalizeAnswer(args.join(" ")) },
      { $set: { endsAt: new Date(0) } }, { session });
    if (!quiz) return null;
    await User.updateOne({ chatId, userId }, { $set: { fullName: getFullName(ctx.from) }, $inc: { coins: 50 } }, { upsert: true, session });
    await featureEvent(chatId, userId, "Viktorina", "+50 coin", session);
    return quiz.data.cardId;
  });
  if (!won) return ctx.reply("Javob noto‘g‘ri yoki viktorina tugagan.");
  const card = await getCardById(won);
  await ctx.reply(`✅ To‘g‘ri! ${card?.name ?? won}. +50 coin.`);
  if (card) await sendCollectionPhotos(ctx, [card]);
});

const grinchRiddles = [
  { question: "Osmondan tushaman, kaftda suvga aylanaman. Men nimaman?", answers: ["qor", "qor parchasi"] },
  { question: "Qishda ham yashilman, bayramda chiroqlar bilan bezatilaman. Men nimaman?", answers: ["archa", "yangi yil archasi"] },
  { question: "Meni qutiga solib, lenta bilan bog‘lashadi. Bayramda meni berishadi. Men nimaman?", answers: ["sovg‘a", "sovg'a", "sovga"] },
];
inGame("grinch", async (ctx, [mode, ...args], { chatId, userId }) => {
  const key = groupKey(chatId, "grinch", "event");
  if (mode === "start") {
    if (!await isGroupAdmin(ctx)) return ctx.reply("Tadbirni guruh admini boshlaydi.");
    const reward = await getCardById((args[0] || "").toLowerCase());
    if (!reward) return ctx.reply("/grinch start mukofot_karta_id");
    try {
      await Feature.updateOne({ ...key, endsAt: { $lte: new Date() } },
        { $set: { data: { step: 0, solvers: [], reward: inventoryCard(reward) }, endsAt: new Date(Date.now() + 600000) } }, { upsert: true });
    } catch (err) {
      if (err.code === 11000) return ctx.reply("Tadbir allaqachon faol.");
      throw err;
    }
    return ctx.reply(`🎄 Grinch sovg‘alarni yashirdi!\n1/3 · ${grinchRiddles[0].question}\n/grinch answer javob`);
  }
  if (mode !== "answer" || !args.length) return ctx.reply("/grinch answer javob · Admin: /grinch start karta_id");
  const result = await runInTransaction(async (session) => {
    const event = await Feature.findOne({ ...key, endsAt: { $gt: new Date() } }).session(session);
    const riddle = grinchRiddles[event?.data.step];
    if (!riddle?.answers.includes(normalizeAnswer(args.join(" ")))) return null;
    const solvers = [...new Set([...event.data.solvers, userId])];
    const step = event.data.step + 1;
    event.data = { ...event.data, step, solvers };
    await User.updateOne({ chatId, userId }, { $set: { fullName: getFullName(ctx.from) } }, { upsert: true, session });
    if (step === grinchRiddles.length) {
      event.endsAt = new Date(0);
      await User.updateMany({ chatId, userId: { $in: solvers } }, { $push: { cards: event.data.reward } }, { session });
    }
    await event.save({ session });
    return event.data;
  });
  if (!result) return ctx.reply("Javob noto‘g‘ri yoki tadbir tugagan.");
  const next = grinchRiddles[result.step];
  if (next) return ctx.reply(`✅ ${result.step + 1}/3 · ${next.question}\n/grinch answer javob`);
  return ctx.reply(`🎁 Sandıq ochildi! Topishmoq yechgan ${result.solvers.length} o‘yinchi ${result.reward.cardName} kartasini oldi.`);
});

inGame("spawnstatus", async (ctx, _, { chatId }) => {
  const now = new Date();
  const [active, counter, cfg, storm] = await Promise.all([
    ActiveSpawn.findOne({ chatId, expiresAt: { $gt: now } }).lean(),
    ChatCounter.findOne({ chatId }).lean(),
    getConfig(),
    Feature.exists({ ...groupKey(chatId, "snowstorm", "event"), endsAt: { $gt: now } }),
  ]);
  if (active) {
    if (!active.messageId) return ctx.reply("❄️ Karta yuborilmoqda.");
    const seconds = Math.max(0, Math.ceil((+active.expiresAt - Date.now()) / 1000));
    return ctx.reply("❄️ Faol kartaga " + seconds + " soniya qoldi. /catch ism");
  }
  if (counter?.paused) return ctx.reply("Guruhda avtomatik spawn pauzada.");
  const interval = getEffectiveSpawnEvery(cfg, counter);
  const goal = storm ? Math.max(1, Math.ceil(interval / 2)) : interval;
  const remaining = Math.max(0, goal - (counter?.spawnCount ?? 0));
  return ctx.reply(remaining
    ? "❄️ Keyingi kartagacha " + remaining + " ta oddiy xabar qoldi."
    : "❄️ Spawn chegarasiga yetildi. Keyingi oddiy xabarda bot kartani chiqarishga urinadi.");
});

inGame("favorite", async (ctx, [id], { chatId, userId }) => {
  const key = playerKey(chatId, userId, "favorite", "cover");
  if (id === "clear") {
    await Feature.deleteOne(key);
    return ctx.reply("Sevimli karta olib tashlandi.");
  }
  if (!id) return ctx.reply("Profil muqovasini tanlash: /favorite karta_id\nBekor qilish: /favorite clear");
  const cardId = id.toLowerCase();
  const owned = await User.exists({ chatId, userId, "cards.cardId": cardId });
  const card = owned && await getCardById(cardId);
  if (!card?.photoFileId) return ctx.reply("O‘zingizdagi rasmi bor kartaning ID sini yozing. /cards");
  await Feature.updateOne(key, { $set: { data: { cardId } } }, { upsert: true });
  return ctx.reply("⭐ " + card.name + " profil muqovasi bo‘ldi. /christmas");
});

inGame("findcard", async (ctx, args, { chatId, userId }) => {
  const query = normalizeAnswer(args.join(" "));
  if (!query) return ctx.reply("Karta izlash: /findcard ism");
  const [catalog, user] = await Promise.all([getAllCards(), User.findOne({ chatId, userId }).select("cards.cardId").lean()]);
  const owned = new Set((user?.cards || []).map((item) => item.cardId));
  const found = catalog.filter((card) => [card.name, card.cardId, card.grabName].some((value) => normalizeAnswer(value).includes(query)));
  if (!found.length) return ctx.reply("Mos karta topilmadi.");
  const lines = found.slice(0, 10).map((card) => (owned.has(card.cardId) ? "✅ " : "▫️ ") +
    safeText(card.name) + " · <code>" + safeText(card.cardId) + "</code> · " + safeText(card.rarityLabel));
  return featureReply(ctx, ["🔎 Topilgan kartalar: " + found.length, ...lines].join("\n"));
});

bot.command("gamehelp", (ctx) => ctx.reply([
  "🎄 Christmas Games",
  "/christmas · Rasmli profil", "/favorite · Profil muqovasi", "/findcard · Karta qidirish", "/catch · Kartani tutish", "/spawnstatus · Keyingi karta", "/album all · Kolleksiya", "/quests · Haftalik topshiriqlar",
  "/collectors · Kolleksionerlar", "/craft · Dublikatlarni ishlatish",
  "/wishlist · Istaklar", "/showcase · Sevimli kartalar", "/history · Amallar",
  "/auction · Auksion", "/secretsanta · Yashirin sovg‘a", "/quiz · Bu kim?",
  "/snowstorm · Qor bo‘roni", "/grinch · Uch topishmoq", "/rules · Asosiy qoidalar",
].join("\n")));

async function startBot() {
  try {
    await mongoose.connect(MONGO_URL);
    await Promise.all([ActiveSpawn.createIndexes(), User.createIndexes(), ChatCounter.createIndexes(), GameConfig.init(), Feature.createIndexes()]);
    await getConfig();
    await registerBotCommands();
    console.log("MongoDB bazasiga muvaffaqiyatli ulandi!");

    // Aktiv spawnlarni bot ishga tushishidan OLDIN tiklaymiz —
    // aks holda birinchi xabarlarda spawn ikki marta yaratilishi mumkin.
    await restoreActiveSpawns();
    cron.schedule("* * * * *", async () => {
      try { await finishAuctions(); } catch (err) { logError("auction:cron", err); }
    });
    await bot.launch({}, () => {
      ready = true;
      console.log("Christmas Games boti Telegramga ulandi.");
    });
  } catch (err) {
    logError("startBot", err);
    process.exit(1);
  }
}

startBot();

function shutdown(signal) {
  ready = false;
  try { bot.stop(signal); } catch (err) { logError("shutdown", err); }
  server.close(() => {
    process.exit(0);
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));