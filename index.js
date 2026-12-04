import 'dotenv/config';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { Store } from './src/store.js';
import { createBot } from './src/bot.js';
import { assert, integer, redact } from './src/core.js';

let store, bot, server, timer, heartbeat, stopping = false, ready = false;
const instance = randomUUID();
async function stop(code = 0) {
  if (stopping) return; stopping = true; ready = false;
  clearInterval(timer); clearInterval(heartbeat);
  try { bot?.stop('shutdown'); } catch {}
  const deadline = setTimeout(() => process.exit(code), 10000); deadline.unref();
  if (server) await new Promise(resolve => server.close(resolve));
  if (store) {
    await store.meta.deleteOne({ _id: 'runtime', owner: instance }).catch(() => {});
    await store.close().catch(() => {});
  }
  process.exitCode = code;
}
process.once('SIGINT', () => stop());
process.once('SIGTERM', () => stop());
try {
  const token = process.env.BOT_TOKEN, url = process.env.MONGO_URL || process.env.MONGODB_URI;
  assert(token && url, '.env ichida BOT_TOKEN va MONGO_URL kerak.');
  const admins = (process.env.ADMIN_IDS || process.env.ADMIN_ID || '').split(',').filter(Boolean).map(v => integer(v.trim(), 1, Number.MAX_SAFE_INTEGER));
  assert(admins.length, 'ADMIN_IDS yoki ADMIN_ID kiriting.');
  store = await Store.connect(url, process.env.MONGO_DB, { spawnEvery: integer(process.env.SPAWN_EVERY || 80, 5, 500) });
  const migration = await store.meta.findOne({ _id: 'legacy-migration' });
  assert(migration?.status !== 'running', 'Migratsiya tugamagan: npm run migrate ni qayta bajaring.');
  if (!migration && (await store.db.collection('users').findOne({ userId: { $exists: true } }) || await store.db.collection('cards').findOne({ cardId: { $exists: true } }))) throw new Error('Eski ma’lumotlar bor. Avval eski botni to‘xtatib, npm run migrate ni bajaring.');
  try {
    await store.meta.findOneAndUpdate({ _id: 'runtime', expiresAt: { $lte: new Date() } }, { $set: { owner: instance, expiresAt: new Date(Date.now() + 60000) } }, { upsert: true });
  } catch (e) { if (e.code === 11000) throw new Error('Botning boshqa nusxasi ishlayapti yoki uning 60 soniyalik qulfi hali tugamagan.'); throw e; }
  const app = createBot(token, store, { admins }); bot = app.bot;
  // Check identity before accepting updates. Old file_ids only work with the same bot.
  const me = await bot.telegram.getMe(); bot.botInfo = me;
  let cleaning = false, beating = false;
  timer = setInterval(async () => {
    if (cleaning || stopping) return; cleaning = true;
    try { await app.cleanup(); } catch (e) { app.logger(e); } finally { cleaning = false; }
  }, 15000);
  heartbeat = setInterval(async () => {
    if (beating || stopping) return; beating = true;
    try {
      const r = await store.meta.updateOne({ _id: 'runtime', owner: instance, expiresAt: { $gt: new Date() } }, { $set: { expiresAt: new Date(Date.now() + 60000) } });
      if (!r.modifiedCount) { app.logger(new Error('Runtime lock lost')); await stop(1); }
    } catch (e) { app.logger(e); await stop(1); } finally { beating = false; }
  }, 15000);
  server = http.createServer(async (req, res) => {
    if (!['/', '/health'].includes(req.url)) { res.writeHead(404); return res.end(); }
    let healthy = ready;
    try { await store.db.command({ ping: 1 }, { timeoutMS: 2000 }); } catch { healthy = false; }
    res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: healthy ? 'ok' : 'starting' }));
  });
  server.on('error', async e => { app.logger(e); await stop(1); });
  server.listen(integer(process.env.PORT || 3000, 1, 65535), '0.0.0.0');
  await bot.telegram.setMyCommands([
    { command: 'christmas', description: 'Rasmli kolleksiya' }, { command: 'catch', description: 'Qahramonni tutish' },
    { command: 'profile', description: 'Profil va balans' }, { command: 'cards', description: 'Katalog' },
    { command: 'daily', description: 'Kunlik sovg‘a' }, { command: 'shop', description: 'Kartalar do‘koni' },
    { command: 'gift', description: 'Karta sovg‘a qilish' }, { command: 'trade', description: 'Karta almashtirish' },
    { command: 'top', description: 'Reyting' }, { command: 'help', description: 'Barcha buyruqlar' },
  ]);
  await bot.launch({ dropPendingUpdates: false }, () => { ready = true; console.log(`Christmas Games @${me.username} ishga tushdi.`); });
} catch (e) { console.error(redact(e?.message || e)); await stop(1); }
