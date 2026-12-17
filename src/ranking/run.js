/**
 * One round of ranking checks: each keyword searched once per marketplace in a
 * private window, the first few results pages read, every watched product found
 * in them recorded, and one WhatsApp message queued if anything moved much.
 *
 * Amazon's results vary a little from one window to the next, so a big move is
 * looked at again in a second private window before it's believed: the reading
 * nearer the last reported one is kept.
 *
 * Searches Amazon turned away or that didn't load are tried once more about 25
 * minutes after the first pass, in a new window. A robot check isn't: that
 * marketplace waits for tomorrow.
 */
import { enqueue } from '../notify/outbox.js';
import { listKeywords, getCheck, MARKET_ORDER } from './keywords.js';
import { isSignificant, move, changesCard } from './changes.js';
import { Refused, RobotCheck } from './amazon.js';

export const PAGES = 3;
export const PAUSE_MS = 8_000;
const GIVE_UP_AFTER = 3; // searches failing in a row
// Turned away or not loading: come back once, this long after the first pass, in a new window.
export const RETRY_AFTER_MS = 25 * 60_000;

/**
 * Where each ASIN comes for a keyword: Map(asin → reading). Stops as soon as all
 * are found. An ASIN that's in an earlier page counts even if a later page fails.
 */
async function readKeyword(search, keyword, asins, { pages, pause }) {
  const found = new Map();
  let before = 0;
  try {
    for (let n = 1; n <= pages; n++) {
      if (n > 1) await pause();
      const { items, next } = await search(keyword, n);
      const organic = items.filter((i) => !i.ad);
      organic.forEach((item, i) => {
        if (asins.has(item.asin) && !found.has(item.asin)) found.set(item.asin, { outcome: 'found', page: n, position: i + 1, rank: before + i + 1 });
      });
      before += organic.length;
      if (found.size === asins.size || !next) break;
    }
  } catch (err) {
    err.partial = found;
    throw err;
  }
  return new Map([...asins].map((a) => [a, { ...(found.get(a) || { outcome: 'not_found' }), searched: before }]));
}

/** Reads a set of searches in one private window. Returns { readings: Map(keyword → Map(asin → reading)), error, robot }. */
async function readMarket({ open, market, searches, pages, pause, log }) {
  const readings = new Map();
  let error = null;
  let robot = false;
  let stopped = null;
  let failing = 0;
  let session = null;
  let first = true;
  for (const [keyword, asins] of searches) {
    const failed = (note, partial = new Map(), shot = null) => readings.set(keyword, new Map([...asins].map((a) => [a, partial.get(a) || { outcome: 'failed', note, shot }])));
    if (stopped) {
      failed(stopped);
      continue;
    }
    try {
      if (!first) await pause();
      first = false;
      session ||= await open(market);
      readings.set(keyword, await readKeyword(session.search, keyword, asins, { pages, pause }));
      failing = 0;
      log(`${market} “${keyword}” ✓`);
    } catch (err) {
      error = err.message;
      robot ||= err instanceof RobotCheck;
      failed(err.message, err.partial, err.shot);
      log(`${market} “${keyword}” ✗ ${err.message}`);
      if (err instanceof Refused || ++failing >= GIVE_UP_AFTER) stopped = err.message;
    }
  }
  await session?.close();
  return { readings, error, robot };
}

/**
 * `open(market)` gives a private window: { search(keyword, page) → { items: [{asin, ad}], next }, close() }.
 * Returns a report, also kept in sync_runs (kind "ranking") for the page and the Inbox.
 */
export async function runRankChecks({
  db,
  open,
  markets = MARKET_ORDER,
  pages = PAGES,
  pauseMs = PAUSE_MS,
  retryAfterMs = RETRY_AFTER_MS,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  link = null,
  log = () => {},
  now = () => new Date(),
}) {
  const pause = () => wait(pauseMs);
  const keywords = listKeywords(db).filter((k) => k.active && k.asin);
  const report = { markets: {}, changes: 0, errors: [] };
  const changes = [];

  // First pass: every marketplace once.
  const passes = [];
  for (const market of markets) {
    const mine = keywords.filter((k) => k.marketplace === market);
    if (!mine.length) continue;
    const searches = new Map();
    for (const k of mine) searches.set(k.keyword, (searches.get(k.keyword) || new Set()).add(k.asin));
    passes.push({ market, mine, ...(await readMarket({ open, market, searches, pages, pause, log })) });
  }

  // Searches that failed are tried once more, later. A robot check is left for tomorrow.
  const failedIn = (readings) => new Map([...readings].filter(([, byAsin]) => [...byAsin.values()].some((r) => r.outcome === 'failed')).map(([keyword, byAsin]) => [keyword, new Set(byAsin.keys())]));
  const again = passes.filter((p) => !p.robot && failedIn(p.readings).size);
  if (again.length && retryAfterMs > 0) {
    log(`${again.map((p) => p.market).join(', ')}: trying again in ${Math.round(retryAfterMs / 60_000)} minutes`);
    await wait(retryAfterMs);
    for (const p of again) {
      const second = await readMarket({ open, market: p.market, searches: failedIn(p.readings), pages, pause, log });
      for (const [keyword, byAsin] of second.readings) {
        for (const [asin, r] of byAsin) if (p.readings.get(keyword).get(asin).outcome === 'failed') p.readings.get(keyword).set(asin, r);
      }
      p.error = failedIn(p.readings).size ? second.error || p.error : null;
    }
  }

  for (const { market, mine, readings, error } of passes) {

    // Anything that moved a lot is read again before it's believed.
    const toldOf = new Map(mine.map((k) => [k.id, getCheck(db, k.told)]));
    const readingOf = (map, k) => ({ asin: k.asin, ...map.get(k.keyword).get(k.asin) });
    const suspects = mine.filter((k) => isSignificant(toldOf.get(k.id), readingOf(readings, k)));
    const unsure = new Set();
    if (suspects.length) {
      const again = new Map();
      for (const k of suspects) again.set(k.keyword, (again.get(k.keyword) || new Set()).add(k.asin));
      log(`${market}: reading ${again.size} keyword(s) again to be sure`);
      await pause();
      const second = await readMarket({ open, market, searches: again, pages, pause, log });
      for (const k of suspects) {
        const told = toldOf.get(k.id);
        const b = readingOf(second.readings, k);
        // Not confirmed today: keep the reading but say nothing. Tomorrow's check will.
        if (b.outcome === 'failed') unsure.add(k.id);
        else if (Math.abs(move(told, b)) < Math.abs(move(told, readingOf(readings, k)))) readings.get(k.keyword).set(k.asin, second.readings.get(k.keyword).get(k.asin));
      }
    }

    const at = now().toISOString();
    const tally = { found: 0, not_found: 0, failed: 0 };
    db.transaction(() => {
      for (const k of mine) {
        const r = readingOf(readings, k);
        tally[r.outcome]++;
        const told = toldOf.get(k.id);
        const changed = !unsure.has(k.id) && isSignificant(told, r);
        // Paused or taken off the list while this ran.
        if (!db.prepare('SELECT 1 FROM rank_keywords WHERE id = ?').get(k.id)) continue;
        const id = Number(
          db
            .prepare('INSERT INTO rank_checks (keyword_id, at, asin, outcome, page, position, rank, searched, note, shot, changed_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(k.id, at, k.asin, r.outcome, r.page ?? null, r.position ?? null, r.rank ?? null, r.searched ?? null, r.note ?? null, r.shot ?? null, changed ? told.id : null).lastInsertRowid
        );
        if (r.outcome !== 'failed' && (changed || !told || told.asin !== k.asin)) db.prepare('UPDATE rank_keywords SET told = ? WHERE id = ?').run(id, k.id);
        if (changed) changes.push({ keyword: k, from: told, to: r });
      }
    })();
    report.markets[market] = { ...tally, error: tally.failed ? error : null };
    if (tally.failed) report.errors.push(`${market}: ${error}`);
  }

  if (!Object.keys(report.markets).length) return report; // nothing to check
  report.changes = changes.length;
  db.transaction(() => {
    db.prepare("INSERT INTO sync_runs (kind, at, ok, summary) VALUES ('ranking', ?, ?, ?)").run(now().toISOString(), report.errors.length ? 0 : 1, JSON.stringify(report));
    if (changes.length) enqueue(db, { kind: 'ranking', text: changesCard(changes, { link }) });
  })();
  return report;
}

const STALE_MS = 36 * 3600_000;
const SITE = { UK: 'amazon.co.uk', DE: 'amazon.de', US: 'amazon.com' };

/** Inbox lines: rankings not checked, or a marketplace that couldn't be read twice running. One bad day is left alone. */
export function rankingItems(db, { now = Date.now(), when = (iso) => iso } = {}) {
  const active = listKeywords(db).filter((k) => k.active && k.asin);
  if (!active.length) return [];
  const runs = db.prepare("SELECT at, summary FROM sync_runs WHERE kind = 'ranking' ORDER BY id DESC LIMIT 10").all().map((r) => ({ at: r.at, markets: JSON.parse(r.summary || '{}').markets || {} }));
  const since = runs[0]?.at || active.map((k) => k.created_at).sort()[0];
  if (now - Date.parse(since) > STALE_MS) return [{ tone: 'warning', title: runs.length ? `Amazon rankings haven’t been checked since ${when(since)}.` : 'Amazon rankings have never been checked: the daily check isn’t running.', href: '/rankings', count: true }];
  const items = [];
  for (const market of MARKET_ORDER) {
    const [last, before] = runs.filter((r) => r.markets[market]).map((r) => r.markets[market]);
    const none = (m) => m && m.failed && !m.found && !m.not_found;
    if (none(last) && none(before)) items.push({ tone: 'warning', title: `Rankings on ${SITE[market]} couldn’t be read two checks running: ${last.error}.`, href: '/rankings', count: true });
  }
  return items;
}
