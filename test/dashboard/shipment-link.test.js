// Linking a shipment on its own page instead of from the Inbox. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb, saveLedger, loadLedger } from '../../src/landing/store.js';
import { createDashboard } from '../../src/dashboard/server.js';
import { enqueue, getCard, awaitingReply } from '../../src/notify/outbox.js';
import { backTo, withOk } from '../../src/dashboard/back.js';

function setup() {
  const db = openLandingDb(':memory:');
  saveLedger(db, {
    products: [{ id: 'A-US', code: 'A', marketplace: 'US', sku: 'SKU-A' }],
    orders: [{ po: 'PO-024', supplier: 'S', marketplace: 'US', invoices: [] }],
    shipments: [{ id: 'FBA-NEW', marketplace: 'US', status: 'SHIPPED', items: [{ product: 'A-US', shipped: 1200 }] }],
  }, { actor: 'test' });
  const card = enqueue(db, { kind: 'link_request', dedupeKey: 'link:FBA-NEW', text: '🔗 New shipment FBA-NEW (US)\n1200 × A\nMatches PO-024\nReply Y', payload: { action: 'link', shipment: 'FBA-NEW', marketplace: 'US', po: 'PO-024', products: ['A-US'] }, needsReply: true });
  return { db, card };
}

async function withDashboard(db, fn) {
  const server = createDashboard({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: 'actor=Ashar' };
  try {
    return await fn({
      base,
      page: async (p, extra = {}) => (await fetch(base + p, { headers: { ...headers, ...extra } })).text(),
      post: (p, fields) => fetch(base + p, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), headers: { ...headers, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' } }),
    });
  } finally {
    server.close();
  }
}

const formFields = (html) => Object.fromEntries([...html.matchAll(/<input type="hidden" name="(version|back)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));
const save = (fields) => ({ ...fields, marketplace: 'US', status: 'SHIPPED', item_product: 'A-US', item_po: 'PO-024', item_shipped: '1200' });

test('opened from the Inbox and linked by hand: Save goes back to the Inbox, and the link question is gone', async () => {
  const { db, card } = setup();
  await withDashboard(db, async ({ base, page, post }) => {
    assert.match(await page('/'), /FBA-NEW/);
    const form = await page('/shipments/FBA-NEW', { Referer: `${base}/` });
    const fields = formFields(form);
    assert.equal(fields.back, '/');
    const res = await post('/shipments/FBA-NEW', save(fields));
    assert.equal(res.status, 303);
    assert.match(decodeURIComponent(res.headers.get('location')), /^\/\?ok=FBA-NEW saved\./);
    assert.doesNotMatch(await page('/'), /New shipment FBA-NEW/);
  });
  assert.equal(loadLedger(db).shipments[0].items[0].po, 'PO-024');
  assert.equal(getCard(db, card).reply, 'already linked');
  assert.equal(awaitingReply(db).length, 0);
});

test('opened from a filtered Shipments list, Save goes back to that list; saving without a PO keeps the question', async () => {
  const { db, card } = setup();
  await withDashboard(db, async ({ base, page, post }) => {
    const fields = formFields(await page('/shipments/FBA-NEW', { Referer: `${base}/shipments?status=SHIPPED&mkt=US&ok=Old+message` }));
    assert.equal(fields.back, '/shipments?status=SHIPPED&mkt=US');
    const res = await post('/shipments/FBA-NEW', { ...save(fields), item_po: '' });
    assert.match(decodeURIComponent(res.headers.get('location')), /^\/shipments\?status=SHIPPED&mkt=US&ok=FBA-NEW saved\./);
  });
  assert.equal(getCard(db, card).reply, null);
});

test('Save never goes back to another site, the form itself, or a "new" form', () => {
  const where = { self: '/shipments/FBA1', fallback: '/shipments' };
  assert.equal(backTo('/', where), '/');
  assert.equal(backTo('/orders/PO-024', where), '/orders/PO-024');
  assert.equal(backTo('//evil.example/x', where), '/shipments');
  assert.equal(backTo('/\\evil.example', where), '/shipments');
  assert.equal(backTo('https://evil.example/', where), '/shipments');
  assert.equal(backTo('/shipments/FBA1?ok=x', where), '/shipments');
  assert.equal(backTo('/bills/new', where), '/shipments');
  assert.equal(backTo('/who?next=%2F', where), '/shipments');
  assert.equal(backTo(null, where), '/shipments');
  assert.equal(backTo('', where), '/shipments');
});

test('the "saved" message goes before any #anchor', () => {
  assert.equal(withOk('/settings#suppliers', 'Suppliers saved.'), '/settings?ok=Suppliers%20saved.#suppliers');
  assert.equal(withOk('/shipments?mkt=US', 'x'), '/shipments?mkt=US&ok=x');
});
