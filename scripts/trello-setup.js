#!/usr/bin/env node
/**
 * Checks the Trello key, token and board, sets up the lists (New, In progress,
 * Done) and labels, and with --sync copies the task board across once.
 *
 *   npm run trello:setup
 *   npm run trello:setup -- --sync
 *
 * The dashboard does the copying every minute by itself once it's restarted.
 */
import { config } from '../src/config.js';
import { openLandingDb } from '../src/landing/store.js';
import { createTrello, trelloConfigured } from '../src/trello/client.js';
import { ensureBoard, runTrelloSync, lastTrelloSync } from '../src/trello/sync.js';

if (!trelloConfigured(config.trello)) {
  console.log('Trello not set up yet: add TRELLO_API_KEY, TRELLO_TOKEN and TRELLO_BOARD_ID to .env.');
  process.exit(1);
}
const db = openLandingDb(config.landingDbPath);
const trello = createTrello(config.trello);
try {
  const setup = await ensureBoard(db, trello);
  console.log(`Board ${setup.boardUrl}: lists and labels ready.`);
} catch (err) {
  console.error(`Couldn't set up the board: ${err.message}`);
  process.exit(1);
}
if (process.argv.includes('--sync')) {
  const counts = await runTrelloSync(db, trello);
  if (!counts) {
    console.error(`Copy failed: ${lastTrelloSync(db).error}`);
    process.exit(1);
  }
  console.log(`Copied: ${counts.created} card(s) made, ${counts.updated} updated, ${counts.archived} archived; ${counts.added} new task(s), ${counts.fromTrello} change(s) and ${counts.comments} comment(s) from Trello.`);
}
