/**
 * The keywords watched for each product, and their check history.
 * A keyword belongs to one product in one marketplace (EGLS10-UK · "edible gold
 * leaf"); two products on the same keyword share one search when checked.
 */
import { HttpError } from '../dashboard/errors.js';

export const MARKET_ORDER = ['UK', 'DE', 'US'];

/** As Amazon's search box treats it: case and extra spaces don't matter. */
export const cleanKeyword = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const audit = (db, actor, action, id, data) =>
  db.prepare('INSERT INTO audit_log (at, actor, action, entity, entity_id, data) VALUES (?, ?, ?, ?, ?, ?)').run(new Date().toISOString(), actor, action, 'keyword', id, data ? JSON.stringify(data) : null);

const SELECT = `SELECT k.id, k.product, k.keyword, k.active, k.told, k.created_at, k.created_by, p.code, p.marketplace, p.name, p.asin
  FROM rank_keywords k JOIN products p ON p.id = k.product`;
const tidy = (row) => row && { ...row, active: !!row.active, asin: row.asin ? row.asin.trim().toUpperCase() : null };

export function listKeywords(db) {
  return db
    .prepare(`${SELECT} ORDER BY p.code, k.id`)
    .all()
    .map(tidy)
    .sort((a, b) => MARKET_ORDER.indexOf(a.marketplace) - MARKET_ORDER.indexOf(b.marketplace));
}

export const getKeyword = (db, id) => tidy(db.prepare(`${SELECT} WHERE k.id = ?`).get(id)) || null;

/** Adds keywords to a product. Ones it already has are left alone, unpaused if they were paused. */
export function addKeywords(db, product, keywords, { actor }) {
  if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(product)) throw new HttpError(400, 'Choose a product');
  const wanted = [...new Set(keywords.map(cleanKeyword).filter(Boolean))];
  if (!wanted.length) throw new HttpError(400, 'Enter at least one keyword');
  const long = wanted.find((k) => k.length > 120);
  if (long) throw new HttpError(400, `That keyword is too long: “${long.slice(0, 60)}…”. Put each keyword on its own line.`);
  const added = [];
  db.transaction(() => {
    for (const k of wanted) {
      const res = db.prepare('INSERT INTO rank_keywords (product, keyword, created_at, created_by) VALUES (?, ?, ?, ?) ON CONFLICT(product, keyword) DO NOTHING').run(product, k, new Date().toISOString(), actor);
      if (res.changes) added.push(k);
      else db.prepare('UPDATE rank_keywords SET active = 1 WHERE product = ? AND keyword = ?').run(product, k);
    }
    if (added.length) audit(db, actor, 'add', product, { keywords: added });
  })();
  return added;
}

export function setActive(db, id, active, { actor }) {
  const k = getKeyword(db, id);
  if (!k) return false;
  db.transaction(() => {
    db.prepare('UPDATE rank_keywords SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    audit(db, actor, active ? 'resume' : 'pause', `${k.product} ${k.keyword}`);
  })();
  return true;
}

/** Takes the keyword off, with its history. */
export function removeKeyword(db, id, { actor }) {
  const k = getKeyword(db, id);
  if (!k) return false;
  db.transaction(() => {
    db.prepare('DELETE FROM rank_keywords WHERE id = ?').run(id);
    audit(db, actor, 'delete', `${k.product} ${k.keyword}`);
  })();
  return true;
}

export const getCheck = (db, id) => (id ? db.prepare('SELECT * FROM rank_checks WHERE id = ?').get(id) || null : null);

/** Every check since a date, oldest first, as Map(keyword id → checks). */
export function checksSince(db, iso) {
  const out = new Map();
  for (const c of db.prepare('SELECT * FROM rank_checks WHERE at >= ? ORDER BY id').all(iso)) {
    if (!out.has(c.keyword_id)) out.set(c.keyword_id, []);
    out.get(c.keyword_id).push(c);
  }
  return out;
}

export const checksFor = (db, keywordId, limit = 120) => db.prepare('SELECT * FROM rank_checks WHERE keyword_id = ? ORDER BY id DESC LIMIT ?').all(keywordId, limit).reverse();
