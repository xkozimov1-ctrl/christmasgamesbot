import 'dotenv/config';
import { Store } from '../src/store.js';
import { migrate } from '../src/migrate.js';
import { assert, redact } from '../src/core.js';
let store;
try {
  assert(process.env.LEGACY_BOT_STOPPED === 'yes', 'Avval eski botni to‘xtating va bazaning backup nusxasini oling. Keyin .env ga LEGACY_BOT_STOPPED=yes qo‘shing.');
  store = await Store.connect(process.env.MONGO_URL || process.env.MONGODB_URI, process.env.MONGO_DB);
  console.log(await migrate(store));
} catch (e) { console.error(redact(e.message)); process.exitCode = 1; }
finally { await store?.close(); }
