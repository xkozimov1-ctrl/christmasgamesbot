import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesName, normalize, integer, cardInput, pickCard, inventoryView, html, FloodGuard, redact } from '../src/core.js';
test('name matching supports aliases, reordered names, apostrophes; rejects partial guessing', () => {
  const c = { name: 'Santa Claus', aliases: ['Qorbobo', 'Qo‘ng‘iroq'] };
  for (const n of ['Santa', ' CLAUS Santa ', 'qorbobo', "Qo'ng'iroq"]) assert.equal(matchesName(c, n), true);
  for (const n of ['', 'sa', 'sant', 'Santa Wrong']) assert.equal(matchesName(c, n), false);
  assert.equal(normalize('ＡＢＣ'), 'abc');
});
test('numeric and card input validation prevents malformed commands', () => {
  for (const n of ['1e3', '-1', '1.2', '', 'Infinity', '999999999999999999999']) assert.throws(() => integer(n));
  assert.equal(integer('80', 5, 500), 80);
  assert.throws(() => cardInput('id | Santa | __proto__', 'photo'));
  assert.throws(() => cardInput('id | Santa | rare', null));
  assert.equal(cardInput('santa | Santa | rare | Winter | qorbobo', 'photo').aliases[0], 'qorbobo');
});
test('weighted spawn excludes missing photos and archived cards', () => {
  const valid = { cardId: 'a', rarityKey: 'rare', active: true, photoFileId: 'photo' };
  assert.equal(pickCard([{ ...valid, photoFileId: null }]), null);
  assert.equal(pickCard([{ ...valid, active: false }]), null);
  assert.equal(pickCard([valid], () => 0).cardId, 'a');
});
test('collection keeps counts, filters and clamps stale pages', () => {
  const rows = [{ cardId: 'a', count: 3 }, { cardId: 'b', count: 0 }, { cardId: 'c', count: 2 }];
  const cards = [{ cardId: 'a', name: 'A', rarityKey: 'rare' }, { cardId: 'c', name: 'C', rarityKey: 'common' }];
  const view = inventoryView(rows, cards, 'rare', 100);
  assert.equal(view.page, 0); assert.equal(view.total, 3); assert.equal(view.unique, 1);
  assert.equal(inventoryView(rows, cards, 'all', 0, 'c').entries[0].cardId, 'c');
});
test('spam guard ignores rapid and repeated content without blocking other chats', () => {
  const g = new FloodGuard();
  assert.equal(g.allow(1, 1, 'hello', 0), true);
  assert.equal(g.allow(1, 1, 'different', 1000), false);
  assert.equal(g.allow(1, 1, 'hello', 3000), false);
  assert.equal(g.allow(2, 1, 'hello', 3000), true);
  assert.equal(g.allow(1, 1, 'different', 3000), true);
});
test('user markup and credentials are escaped/redacted', () => {
  assert.equal(html('<b>&'), '&lt;b&gt;&amp;');
  assert.equal(redact('mongodb+srv://user:secret@host/db'), '[MONGO_URL]');
  assert.equal(redact('123456:abcdefghijklmnopqrstuvwxyz123456'), '[BOT_TOKEN]');
});
