// The status and marketplace filter on the Shipments page. Made-up shipments only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb, saveLedger } from '../../src/landing/store.js';
import { createDashboard } from '../../src/dashboard/server.js';
import { filterShipments } from '../../src/dashboard/views/shipments.js';

const SHIPMENTS = [
  { id: 'FBA1', marketplace: 'UK', status: 'CLOSED' },
  { id: 'FBA2', marketplace: 'UK', status: 'CLOSED' },
  { id: 'FBA3', marketplace: 'US', status: 'CLOSED' },
  { id: 'FBA4', marketplace: 'UK', status: 'SHIPPED' },
  { id: 'FBA5', marketplace: 'UK', status: 'RECEIVING' },
  { id: 'FBA6', marketplace: 'US', status: 'RECEIVING' },
  { id: 'FBA7', marketplace: 'US', status: 'READY_TO_SHIP' },
  { id: 'FBA8', marketplace: 'DE', status: 'CANCELLED' },
  { id: 'FBA9', marketplace: 'DE' },
];
const ids = (f) => f.shown.map((s) => s.id).join(' ');
const q = (s) => new URLSearchParams(s);

test('opening the page shows open shipments: not closed, cancelled or deleted', () => {
  const f = filterShipments(SHIPMENTS, q(''));
  assert.equal(ids(f), 'FBA4 FBA5 FBA6 FBA7 FBA9'); // no status counts as open (Unknown)
  assert.ok(f.isOpenView);
  assert.deepEqual(f.statusChips.map((c) => `${c.value}${c.on ? '+' : ''} ${c.count}`), ['READY_TO_SHIP+ 1', 'SHIPPED+ 1', 'RECEIVING+ 2', 'CLOSED 3', 'CANCELLED 1', 'UNKNOWN+ 1']);
});

test('several statuses at once, all, and none', () => {
  assert.equal(ids(filterShipments(SHIPMENTS, q('status=SHIPPED&status=RECEIVING'))), 'FBA4 FBA5 FBA6');
  assert.equal(ids(filterShipments(SHIPMENTS, q('status=closed,cancelled'))), 'FBA1 FBA2 FBA3 FBA8');
  const all = filterShipments(SHIPMENTS, q('status=all'));
  assert.equal(all.shown.length, 9);
  assert.ok(all.isAllView);
  assert.equal(filterShipments(SHIPMENTS, q('status=none')).shown.length, 0);
});

test('status and marketplace together; each one’s counts are within the other', () => {
  const f = filterShipments(SHIPMENTS, q('status=RECEIVING&status=CLOSED&mkt=UK'));
  assert.equal(ids(f), 'FBA1 FBA2 FBA5');
  // Status counts are UK only; marketplace counts are Receiving + Closed only.
  assert.deepEqual(Object.fromEntries(f.statusChips.map((c) => [c.value, c.count])), { SHIPPED: 1, RECEIVING: 1, CLOSED: 2, READY_TO_SHIP: 0, CANCELLED: 0, UNKNOWN: 0 });
  assert.deepEqual(f.mktChips.map((c) => `${c.value}${c.on ? '+' : ''} ${c.count}`), ['UK+ 3', 'US 2', 'DE 0']);
  assert.equal(filterShipments(SHIPMENTS, q('status=all&mkt=none')).shown.length, 0);
});

test('the page: chips toggle through the address, and an empty view says how to get back', async () => {
  const db = openLandingDb(':memory:');
  saveLedger(db, { shipments: SHIPMENTS.map((s) => ({ ...s, items: [] })) }, { actor: 'test' });
  const server = createDashboard({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = async (p) => (await fetch(base + p, { headers: { Cookie: 'actor=Ashar' } })).text();
  try {
    let html = await page('/shipments');
    assert.match(html, /Showing 5 of 9 shipments/);
    assert.match(html, /href="\/shipments\/FBA4"/);
    assert.doesNotMatch(html, /href="\/shipments\/FBA1"/);
    // Tapping Closed adds it to what's on; tapping Shipped takes it off.
    assert.match(html, /<a class="chip" href="\/shipments\?status=READY_TO_SHIP&amp;status=SHIPPED&amp;status=RECEIVING&amp;status=CLOSED&amp;status=UNKNOWN" aria-pressed="false" role="button">Closed <span class="chip-n">3<\/span><\/a>/);
    assert.match(html, /<a class="chip on" href="\/shipments\?status=READY_TO_SHIP&amp;status=RECEIVING&amp;status=UNKNOWN" aria-pressed="true" role="button">✓ Shipped/);
    // A marketplace tap keeps the default (open) view.
    assert.match(html, /<a class="chip on" href="\/shipments\?mkt=US&amp;mkt=DE" aria-pressed="true" role="button">✓ UK <span class="chip-n">2<\/span>/);

    html = await page('/shipments?status=CLOSED&mkt=US');
    assert.match(html, /Showing 1 of 9 shipments/);
    assert.match(html, /href="\/shipments\/FBA3"/);

    html = await page('/shipments?status=none');
    assert.match(html, /Showing 0 of 9 shipments/);
    assert.match(html, /No shipments match these filters\. Show <a href="\/shipments">open shipments<\/a> or <a href="\/shipments\?status=all">all of them<\/a>/);
  } finally {
    server.close();
  }
});
