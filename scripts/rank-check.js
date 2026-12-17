#!/usr/bin/env node
/**
 * Checks where each product comes in Amazon's search results for its keywords,
 * in a private browser window, and queues a WhatsApp message if anything moved
 * much. Keywords are set on the dashboard's Rankings page.
 *
 *   npm run rank:check                    # every marketplace
 *   npm run rank:check -- --market UK     # just one
 *   npm run rank:check -- --dry-run       # works on a copy; nothing saved or queued
 *   npm run rank:check -- --no-retry      # don't come back ~25 minutes later for searches that failed
 *
 * Runs each morning on the server (deploy/digimerchant-rankings.timer).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { config } from '../src/config.js';
import { openLandingDb } from '../src/landing/store.js';
import { openSearch, pruneShots, MARKETS } from '../src/ranking/amazon.js';
import { runRankChecks } from '../src/ranking/run.js';
import { listKeywords } from '../src/ranking/keywords.js';
import { unsent } from '../src/notify/outbox.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const noRetry = args.includes('--no-retry');
const at = args.indexOf('--market');
const market = at >= 0 ? String(args[at + 1]).toUpperCase() : null;
if (at >= 0 && !MARKETS[market]) {
  console.log(`--market needs one of ${Object.keys(MARKETS).join(', ')}`);
  process.exit(1);
}

let db = openLandingDb(config.landingDbPath);
let copy = null;
if (dryRun) {
  copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rank-dry-')), 'landing.db');
  await db.backup(copy);
  db = openLandingDb(copy);
}
process.on('exit', () => copy && fs.rmSync(path.dirname(copy), { recursive: true, force: true }));

const wanted = listKeywords(db).filter((k) => k.active && (!market || k.marketplace === market));
for (const id of new Set(wanted.filter((k) => !k.asin).map((k) => k.product))) console.log(`  ${id} has no ASIN, so it can't be looked for. Add it on the Products page.`);
if (!wanted.some((k) => k.asin)) {
  console.log('No keywords to check. Add some on the Rankings page.');
  process.exit(0);
}

// A browser of its own for each window, closed with it: nothing is left running
// while the check waits to try failed searches again.
const browsers = new Set();
async function open(m) {
  // The same switches the WhatsApp listener's browser needs on this server.
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  browsers.add(browser);
  const close = async () => {
    browsers.delete(browser);
    await browser.close().catch(() => {});
  };
  try {
    const window = await openSearch(browser, m, { shots: dryRun ? null : config.rankShotsDir });
    return {
      search: window.search,
      close: async () => {
        await window.close();
        await close();
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}
const closeAll = () => Promise.all([...browsers].map((b) => b.close().catch(() => {})));
// Stopped part-way (a reboot, a timeout): close the browsers rather than orphan them.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => closeAll().finally(() => process.exit(130)));

if (!dryRun) pruneShots(config.rankShotsDir);
let report;
try {
  report = await runRankChecks({
    db,
    open,
    ...(market ? { markets: [market] } : {}),
    ...(noRetry ? { retryAfterMs: 0 } : {}),
    link: config.dashboardUrl ? `${config.dashboardUrl.replace(/\/$/, '')}/rankings` : null,
    log: (line) => console.log(`  ${line}`),
  });
} finally {
  await closeAll();
}

console.log(`${dryRun ? 'Dry run, nothing saved. ' : ''}${Object.entries(report.markets).map(([m, t]) => `${m}: ${t.found} found, ${t.not_found} not in the results, ${t.failed} not checked`).join('; ')}. ${report.changes} significant change(s).`);
for (const e of report.errors) console.log(`  ✗ ${e}`);
const card = report.changes ? unsent(db, 50).filter((c) => c.kind === 'ranking').pop() : null;
if (card) console.log(`\n  ${dryRun ? 'Would queue' : 'Queued'} for WhatsApp:\n\n${card.text.replace(/^/gm, '    ')}\n`);
// A marketplace that couldn't be read is shown in the Inbox, not as a failed service.
process.exit(0);
