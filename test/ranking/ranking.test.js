// Amazon search rankings, with a pretend Amazon: no browser, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb, saveLedger } from '../../src/landing/store.js';
import { addKeywords, listKeywords, getKeyword, getCheck, setActive, checksFor } from '../../src/ranking/keywords.js';
import { isSignificant, changesCard } from '../../src/ranking/changes.js';
import { runRankChecks, rankingItems } from '../../src/ranking/run.js';
import { Refused, RobotCheck } from '../../src/ranking/amazon.js';
import { unsent } from '../../src/notify/outbox.js';
import { createDashboard } from '../../src/dashboard/server.js';
import { standing, byKeyword, bestPlace } from '../../src/dashboard/views/rankings.js';
import { lineOf } from '../../src/ranking/lines.js';

const at = (rank, page = Math.ceil(rank / 48)) => ({ outcome: 'found', rank, page, asin: 'A', searched: 144 });
const gone = (searched = 144) => ({ outcome: 'not_found', searched, asin: 'A' });

function setup() {
  const db = openLandingDb(':memory:');
  saveLedger(db, { products: [
    { id: 'GOLD-UK', code: 'GOLD', marketplace: 'UK', asin: 'B0GOLD' },
    { id: 'SILV-UK', code: 'SILV', marketplace: 'UK', asin: 'B0SILV' },
    { id: 'GOLD-US', code: 'GOLD', marketplace: 'US', asin: 'B0GOLD' },
    { id: 'NOID-UK', code: 'NOID', marketplace: 'UK' },
  ] }, { actor: 'test' });
  return db;
}

/** places: { 'UK|gold leaf': { B0GOLD: 3 } } (an array gives one answer per window opened). Ads fill the first 2 slots. */
function amazon(places, { pageSize = 10, lastPage = 3, fail = {} } = {}) {
  const log = { opened: [], searches: [], closed: 0 };
  const open = async (market) => {
    log.opened.push(market);
    const window = log.opened.filter((m) => m === market).length - 1;
    if (fail[market] === 'open') throw new Error('no browser');
    return {
      async search(keyword, page) {
        log.searches.push(`${market}|${keyword}|${page}`);
        const f = fail[`${market}|${keyword}|${page}`] || fail[market];
        if (f && !(typeof f === 'function' && !f(window))) throw typeof f === 'function' ? f(window) : f;
        let p = places[`${market}|${keyword}`] || {};
        if (Array.isArray(p)) p = p[Math.min(window, p.length - 1)];
        const start = (page - 1) * pageSize;
        const items = Array.from({ length: pageSize }, (_, i) => ({ asin: Object.keys(p).find((a) => p[a] === start + i + 1) || `X${start + i}`, ad: false }));
        return { items: [{ asin: 'B0GOLD', ad: true }, { asin: 'ADV', ad: true }, ...items], next: page < lastPage };
      },
      close: async () => void log.closed++,
    };
  };
  return { open, log };
}
const waited = [];
const run = (db, a, day = 1, extra = {}) => runRankChecks({ db, open: a.open, pauseMs: 0, wait: async (ms) => void (ms && waited.push(ms)), now: () => new Date(Date.UTC(2026, 11, day, 7, 15)), ...extra });
const latest = (db, product, keyword) => checksFor(db, listKeywords(db).find((k) => k.product === product && k.keyword === keyword).id).at(-1);

test('what counts as a significant change', () => {
  const yes = [[1, 4], [4, 1], [10, 15], [40, 60], [44, 54], [54, 44]];
  const no = [[1, 3], [8, 10], [40, 47], [46, 54], [60, 75], [5, 5]];
  for (const [a, b] of yes) assert.ok(isSignificant(at(a), at(b)), `${a} → ${b}`);
  for (const [a, b] of no) assert.ok(!isSignificant(at(a), at(b)), `${a} → ${b}`);
  assert.ok(isSignificant(at(20), gone()));
  assert.ok(isSignificant(gone(), at(20)));
  assert.ok(isSignificant(at(2), gone(0)), 'no results at all is not 1st place');
  assert.ok(!isSignificant(at(140), gone()), 'slipping off the last page read is a small move');
  assert.ok(!isSignificant(gone(), gone()));
  assert.ok(!isSignificant(at(1), { outcome: 'failed', asin: 'A' }));
  assert.ok(!isSignificant(null, at(1)));
  assert.ok(!isSignificant(at(1), { ...at(50), asin: 'B' }), 'a different listing starts again');
});

test('a keyword is searched once for every product on it, and only as far as needed; ads are not counted', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['Gold  Leaf ', 'gold leaf', 'gold foil'], { actor: 'Owner' });
  addKeywords(db, 'SILV-UK', ['gold leaf'], { actor: 'Owner' });
  addKeywords(db, 'NOID-UK', ['gold leaf'], { actor: 'Owner' });
  assert.equal(listKeywords(db).length, 4);
  const a = amazon({ 'UK|gold leaf': { B0GOLD: 3, B0SILV: 14 } });
  const r = await run(db, a);
  assert.deepEqual(a.log.searches, ['UK|gold leaf|1', 'UK|gold leaf|2', 'UK|gold foil|1', 'UK|gold foil|2', 'UK|gold foil|3']);
  assert.equal(a.log.closed, 1);
  const g = latest(db, 'GOLD-UK', 'gold leaf');
  assert.deepEqual([g.page, g.position, g.rank], [1, 3, 3]);
  const s = latest(db, 'SILV-UK', 'gold leaf');
  assert.deepEqual([s.page, s.position, s.rank], [2, 4, 14]);
  const f = latest(db, 'GOLD-UK', 'gold foil');
  assert.deepEqual([f.outcome, f.searched], ['not_found', 30]);
  assert.deepEqual(r.markets.UK, { found: 2, not_found: 1, failed: 0, error: null });
  assert.equal(unsent(db).length, 0, 'the first check is only a starting point');
});

test('a big move is read again in a second private window, then reported once', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 1 } }), 1);
  const a = amazon({ 'UK|gold leaf': { B0GOLD: 9 } });
  await run(db, a, 2);
  assert.deepEqual(a.log.opened, ['UK', 'UK']);
  assert.equal(a.log.closed, 2);
  assert.equal(unsent(db).length, 1);
  assert.match(unsent(db)[0].text, /1 down[\s\S]*▼ GOLD “gold leaf”: #1 → #9/);
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 9 } }), 3);
  assert.equal(unsent(db).length, 1, 'still 9th: nothing new');
});

test('one odd page of results is not believed', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 1 } }), 1);
  await run(db, amazon({ 'UK|gold leaf': [{ B0GOLD: 25 }, { B0GOLD: 2 }] }), 2);
  assert.equal(latest(db, 'GOLD-UK', 'gold leaf').rank, 2);
  assert.equal(unsent(db).length, 0);
});

test('a slow slide is reported once it adds up', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  for (const [i, rank] of [2, 3, 4, 5].entries()) await run(db, amazon({ 'UK|gold leaf': { B0GOLD: rank } }), i + 1);
  assert.equal(unsent(db).length, 1);
  assert.match(unsent(db)[0].text, /#2 → #5/);
});

test('a robot check ends that marketplace for the day, and is never a lost ranking', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  addKeywords(db, 'GOLD-US', ['gold leaf', 'gold foil'], { actor: 'Owner' });
  const ok = { 'UK|gold leaf': { B0GOLD: 1 }, 'US|gold leaf': { B0GOLD: 1 }, 'US|gold foil': { B0GOLD: 1 } };
  await run(db, amazon(ok), 1);
  const told = listKeywords(db).map((k) => k.told);
  const a = amazon(ok, { fail: { US: new RobotCheck('Amazon asked to check it wasn’t a robot') } });
  const r = await run(db, a, 2);
  assert.deepEqual(a.log.searches, ['UK|gold leaf|1', 'US|gold leaf|1'], 'asked once, then left alone');
  assert.equal(r.markets.US.failed, 2);
  assert.equal(latest(db, 'GOLD-US', 'gold foil').outcome, 'failed');
  assert.equal(unsent(db).length, 0);
  assert.deepEqual(listKeywords(db).map((k) => k.told), told);
  const now = Date.UTC(2026, 11, 2, 12);
  assert.equal(rankingItems(db, { now }).length, 0, 'one bad day is left alone');
  await run(db, amazon(ok, { fail: { US: new RobotCheck('Amazon asked to check it wasn’t a robot') } }), 3);
  assert.match(rankingItems(db, { now: now + 864e5 })[0].title, /amazon\.com couldn’t be read two checks running/);
  await run(db, amazon(ok), 4);
  assert.equal(rankingItems(db, { now: now + 2 * 864e5 }).length, 0);
});

test('a marketplace turned away is tried once more, 25 minutes later, in a new window', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  addKeywords(db, 'GOLD-US', ['gold leaf', 'gold foil'], { actor: 'Owner' });
  const ok = { 'UK|gold leaf': { B0GOLD: 1 }, 'US|gold leaf': { B0GOLD: 1 }, 'US|gold foil': { B0GOLD: 1 } };
  const refused = Object.assign(new Refused('Amazon turned the request away (503)'), { shot: '20261215T071824-US-1.jpg' });
  waited.length = 0;
  const a = amazon(ok, { fail: { US: (window) => (window === 0 ? refused : null) } });
  const r = await run(db, a);
  assert.deepEqual(waited, [25 * 60_000]);
  assert.deepEqual(a.log.opened, ['UK', 'US', 'US'], 'UK was fine, so only US goes again');
  assert.deepEqual([r.markets.US.found, r.markets.US.failed, r.errors], [2, 0, []]);
  assert.equal(latest(db, 'GOLD-US', 'gold foil').rank, 1);

  // Still failing the second time: recorded as not checked, with the latest picture.
  const later = Object.assign(new Refused('Amazon turned the request away (503)'), { shot: '20261215T074500-US-1.jpg' });
  const b = amazon(ok, { fail: { US: (window) => (window === 0 ? refused : later) } });
  const r2 = await run(db, b, 2);
  assert.equal(r2.markets.US.failed, 2);
  assert.deepEqual([latest(db, 'GOLD-US', 'gold leaf').outcome, latest(db, 'GOLD-US', 'gold leaf').shot], ['failed', '20261215T074500-US-1.jpg']);

  // Turned off (a manual run): no second go.
  const c = amazon(ok, { fail: { US: refused } });
  await run(db, c, 3, { retryAfterMs: 0 });
  assert.deepEqual(c.log.opened, ['UK', 'US']);
});

test('a robot check is not tried again later', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-US', ['gold leaf'], { actor: 'Owner' });
  waited.length = 0;
  const a = amazon({}, { fail: { US: new RobotCheck('Amazon asked to check it wasn’t a robot') } });
  await run(db, a);
  assert.deepEqual([a.log.opened, waited], [['US'], []]);
});

test('a later page failing: what was already found counts, the rest is unknown', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  addKeywords(db, 'SILV-UK', ['gold leaf'], { actor: 'Owner' });
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 3, B0SILV: 14 } }, { fail: { 'UK|gold leaf|2': new Error('timed out') } }));
  assert.equal(latest(db, 'GOLD-UK', 'gold leaf').rank, 3);
  assert.deepEqual([latest(db, 'SILV-UK', 'gold leaf').outcome, latest(db, 'SILV-UK', 'gold leaf').note], ['failed', 'timed out']);
});

test('a big move that can’t be confirmed waits for tomorrow', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 1 } }), 1);
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 9 } }, { fail: { UK: (window) => (window === 1 ? new Error('timed out') : null) } }), 2);
  assert.equal(latest(db, 'GOLD-UK', 'gold leaf').rank, 9);
  assert.equal(unsent(db).length, 0);
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 9 } }), 3);
  assert.match(unsent(db)[0].text, /#1 → #9/);
});

test('paused keywords and a changed ASIN', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  const id = listKeywords(db)[0].id;
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 1 } }), 1);
  setActive(db, id, false, { actor: 'Owner' });
  const a = amazon({});
  await run(db, a, 2);
  assert.equal(a.log.opened.length, 0);
  assert.equal(rankingItems(db, { now: Date.UTC(2027, 0, 1) }).length, 0);
  setActive(db, id, true, { actor: 'Owner' });
  saveLedger(db, { products: [{ id: 'GOLD-UK', code: 'GOLD', marketplace: 'UK', asin: 'B0NEW' }] }, { actor: 'test' });
  await run(db, amazon({ 'UK|gold leaf': { B0NEW: 20 } }), 3);
  assert.equal(unsent(db).length, 0);
  assert.equal(getCheck(db, getKeyword(db, id).told).asin, 'B0NEW');
});

test('the Inbox says when the daily check has stopped', async () => {
  const db = setup();
  addKeywords(db, 'GOLD-UK', ['gold leaf'], { actor: 'Owner' });
  assert.equal(rankingItems(db).length, 0);
  assert.match(rankingItems(db, { now: Date.now() + 2 * 864e5 })[0].title, /never been checked/);
  await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 1 } }), 1);
  assert.match(rankingItems(db, { now: Date.UTC(2026, 11, 4) })[0].title, /haven’t been checked since/);
});

test('the message groups by marketplace, worst drop first, and stops at 20 lines', () => {
  const c = (code, marketplace, from, to) => ({ keyword: { code, marketplace, keyword: 'k' }, from, to });
  const text = changesCard([c('A', 'US', at(9), at(2)), c('B', 'UK', at(1), at(5)), c('C', 'UK', at(3), gone())], { link: 'https://x/rankings' });
  assert.equal(text, '📉 Amazon rankings: 2 down, 1 up\n\n*🇬🇧 UK*\n▼ C “k”: #3 → not in the first 144\n▼ B “k”: #1 → #5\n\n*🇺🇸 US*\n▲ A “k”: #9 → #2\n\nhttps://x/rankings');
  const many = changesCard(Array.from({ length: 25 }, (_, i) => c(`P${i}`, 'UK', at(1), at(10))));
  assert.equal(many.match(/▼/g).length, 20);
  assert.match(many, /and 5 more/);
});

test('standing: latest, previous and a week ago, ignoring checks that failed', () => {
  const now = Date.UTC(2026, 11, 10);
  const c = (daysAgo, rank) => ({ at: new Date(now - daysAgo * 864e5).toISOString(), outcome: rank ? 'found' : 'failed', rank });
  const s = standing([c(9, 8), c(7, 7), c(3, 3), c(1, 2), c(0, null)], now);
  assert.deepEqual([s.latest.rank, s.previous.rank, s.weekAgo.rank, !!s.failed], [2, 3, 7, true]);
});

test('the table groups products under each keyword, best place first', () => {
  const r = (keyword, code, latest, active = true) => ({ k: { keyword, code, active }, s: { latest } });
  const found = (rank) => ({ outcome: 'found', rank });
  const groups = byKeyword([
    r('gold leaf', 'PAUSED', found(1), false),
    r('gold leaf', 'NEW', null),
    r('gold leaf', 'OUT', { outcome: 'not_found', rank: null }),
    r('gold leaf', 'B', found(12)),
    r('edible gold', 'A', found(3)),
    r('gold leaf', 'A', found(5)),
  ]);
  assert.deepEqual(groups.map((g) => [g.keyword, g.rows.map((x) => x.k.code)]), [['edible gold', ['A']], ['gold leaf', ['A', 'B', 'OUT', 'NEW', 'PAUSED']]]);
});

test('products sort into product lines by code; anything else is Other', () => {
  assert.deepEqual(['EGLS10', 'ESLS30', 'EGF37', 'GLS100', 'SLS100', 'RGLS100', 'NFW400', 'SCG6FT', 'GOLD'].map((c) => lineOf(c).id), ['edible', 'edible', 'edible', 'leaf', 'leaf', 'leaf', 'nail', 'garland', 'other']);
});

test('the overview shows a product’s best place over its live keywords', () => {
  const r = (keyword, latest, active = true) => ({ k: { keyword, active }, s: { latest } });
  const found = (rank) => ({ outcome: 'found', rank });
  assert.equal(bestPlace([r('a', found(9)), r('b', found(3)), r('c', found(1), false), r('d', null)]).k.keyword, 'b');
  assert.equal(bestPlace([r('a', null), r('b', { outcome: 'not_found' })]).k.keyword, 'b', 'not in the results beats not checked yet');
  assert.equal(bestPlace([r('a', found(1), false)]).k.keyword, 'a', 'all paused: still shown');
});

test('the page: add, look, pause and remove', async () => {
  const db = setup();
  const server = createDashboard({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: 'actor=Owner' };
  const get = async (p) => (await fetch(base + p, { headers })).text();
  const post = (p, body) => fetch(base + p, { method: 'POST', headers, body: new URLSearchParams(body), redirect: 'manual' });
  try {
    assert.match(await get('/rankings'), /No keywords yet/);
    assert.equal((await post('/rankings', { product: 'GOLD-UK', keywords: 'gold leaf\n\n<b>foil</b>' })).status, 303);
    assert.equal((await post('/rankings', { product: 'GOLD-UK', keywords: ' ' })).status, 400);
    assert.equal((await post('/rankings', { product: 'nope', keywords: 'x' })).status, 400);
    await post('/rankings', { product: 'NOID-UK', keywords: 'gold leaf' });
    await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 1 } }), 1);
    await run(db, amazon({ 'UK|gold leaf': { B0GOLD: 12 } }), 2);
    const overview = await get('/rankings');
    assert.match(overview, /<nav class="tabs"[^>]*><a href="\/rankings" class="on"[^>]*>Overview<\/a><a href="\/rankings\?line=other">Other/);
    assert.match(overview, /Best place for each product/);
    assert.match(overview, /GOLD UK<\/a><\/td><td class="n"><b>#12<\/b>/, 'one line per product, its best place');
    assert.equal(overview.match(/<tr class="group">/g).length, 1, 'one product line');
    const page = await get('/rankings?line=other');
    assert.match(page, /#12/);
    assert.equal(page.match(/<tr class="group">/g).length, 2, 'two products on “gold leaf” share one heading');
    assert.match(page, /Page 2, place 2/);
    assert.match(page, /▼ 11/);
    assert.match(page, /No ASIN/);
    assert.match(page, /&lt;b&gt;foil/);
    assert.ok(!page.includes('<b>foil'));
    await post('/rankings', { product: 'GOLD-US', keywords: 'gold leaf' });
    assert.match(await get('/rankings?line=other&mkt=US'), /class="chip on"[^>]*>US/);
    assert.doesNotMatch(await get('/rankings?line=other&mkt=US'), /Page 2, place 2/, 'the UK table is filtered out');
    assert.doesNotMatch(await get('/rankings'), /class="chips"/, 'no marketplace filter on the overview');
    const id = listKeywords(db).find((k) => k.keyword === 'gold leaf').id;
    assert.match(await get(`/rankings/${id}`), /<svg[\s\S]*Big change/);
    // A failed search links to its picture while it's kept; odd names are never read from disk.
    const shot = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-UK-1.jpg`;
    await run(db, amazon({}, { fail: { UK: Object.assign(new Refused('Amazon turned the request away (503)'), { shot }) } }), 3, { retryAfterMs: 0, now: () => new Date() });
    assert.match(await get(`/rankings/${id}`), new RegExp(`href="/rankings/shots/${shot}"[^>]*>See what Amazon showed`));
    assert.match(await get('/rankings?line=other'), /Not checked[^<]*<\/span> <a class="small" href="\/rankings\/shots\//);
    assert.equal((await fetch(`${base}/rankings/shots/..%2F..%2F.env`, { headers })).status, 404);
    assert.equal((await fetch(`${base}/rankings/shots/20990101T000000-UK-1.jpg`, { headers })).status, 404);
    await post(`/rankings/${id}/active`, { active: '0' });
    assert.match(await get(`/rankings/${id}`), /Paused/);
    await post(`/rankings/${id}/delete`, {});
    assert.equal((await fetch(`${base}/rankings/${id}`, { headers })).status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM rank_checks WHERE keyword_id = ?').get(id).n, 0);
  } finally {
    server.close();
  }
});
