export const rarities = {
  common: { label: 'Oddiy', weight: 40, bonus: 5 },
  uncommon: { label: 'Noyob', weight: 25, bonus: 10 },
  rare: { label: 'Nodir', weight: 18, bonus: 20 },
  legendary: { label: 'Afsonaviy', weight: 9, bonus: 50 },
  limited: { label: 'Cheklangan', weight: 5, bonus: 75 },
  mythic: { label: 'Mifik', weight: 3, bonus: 120 },
};
export class GameError extends Error {}
export const assert = (condition, message) => { if (!condition) throw new GameError(message); };
export const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase('en').replace(/[‘’ʻʼ`]/g, "'").replace(/[_-]/g, ' ').replace(/\s+/g, ' ').trim();
export function matchesName(card, guess) {
  const input = normalize(guess);
  if (!input) return false;
  return [card.name, card.grabName, ...(card.aliases ?? [])].filter(Boolean).some(name => {
    const words = normalize(name).split(' ');
    return input === normalize(name) || (input.length >= 3 && words.includes(input)) ||
      input.split(' ').sort().join(' ') === words.sort().join(' ');
  });
}
export function integer(value, min = 1, max = 1000000) {
  assert(/^\d+$/.test(String(value ?? '')), 'Butun musbat son kiriting.');
  const result = Number(value);
  assert(Number.isSafeInteger(result) && result >= min && result <= max, `${min}–${max} oralig‘idagi son kerak.`);
  return result;
}
export function cardInput(text, photoFileId) {
  const [id, name, rarity, series = 'Christmas', alias = ''] = text.split('|').map(x => x.trim());
  assert(/^[a-z0-9_]{1,32}$/.test(id ?? ''), 'ID: 1–32 ta kichik lotin harfi, raqam yoki _.');
  assert(name?.length > 0 && name.length <= 60, 'Ism 1–60 belgi bo‘lsin.');
  assert(Object.hasOwn(rarities, rarity), 'Rarity: ' + Object.keys(rarities).join(', '));
  assert(series.length > 0 && series.length <= 60 && alias.length <= 200, 'Seriya yoki taxalluslar juda uzun.');
  assert(photoFileId, 'Karta rasmini yuboring.');
  return { cardId: id, name, rarityKey: rarity, series, aliases: alias.split(',').map(normalize).filter(Boolean), photoFileId, active: true };
}
export function pickCard(cards, random = Math.random) {
  const pools = Object.entries(rarities).map(([key, r]) => ({ ...r, cards: cards.filter(c => c.rarityKey === key && c.active !== false && c.photoFileId) })).filter(p => p.cards.length);
  if (!pools.length) return null;
  let n = random() * pools.reduce((s, p) => s + p.weight, 0);
  for (const pool of pools) {
    n -= pool.weight;
    if (n < 0) return pool.cards[Math.min(pool.cards.length - 1, Math.floor(random() * pool.cards.length))];
  }
  return pools.at(-1).cards[0];
}
export function inventoryView(rows, cards, filter = 'all', page = 0, favorite = null) {
  const catalog = new Map(cards.map(c => [c.cardId, c]));
  const entries = rows.filter(r => r.count > 0).map(r => ({ ...r, card: catalog.get(r.cardId) ?? { cardId: r.cardId, name: r.cardId, rarityKey: 'common' } }))
    .filter(r => filter === 'all' || r.card.rarityKey === filter)
    .sort((a, b) => Number(b.cardId === favorite) - Number(a.cardId === favorite) || a.card.name.localeCompare(b.card.name));
  const pages = Math.max(1, Math.ceil(entries.length / 4));
  page = Math.max(0, Math.min(Number.isSafeInteger(page) ? page : 0, pages - 1));
  return { entries: entries.slice(page * 4, page * 4 + 4), page, pages, unique: entries.length, total: entries.reduce((n, r) => n + r.count, 0) };
}
export class FloodGuard {
  constructor() { this.entries = new Map(); }
  allow(chat, user, text, now = Date.now()) {
    const key = `${chat}:${user}`, old = this.entries.get(key), normalized = normalize(text);
    if (old && (now - old.at < 2500 || (normalized && old.text === normalized && now - old.at < 30000))) return false;
    this.entries.set(key, { at: now, text: normalized });
    if (this.entries.size > 10000) for (const [k, v] of this.entries) if (now - v.at > 30000) this.entries.delete(k);
    return true;
  }
}
export function redact(value) {
  return String(value).replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, '[BOT_TOKEN]').replace(/mongodb(?:\+srv)?:\/\/[^\s]+/g, '[MONGO_URL]');
}
