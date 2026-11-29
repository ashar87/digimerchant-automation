// A save on the dashboard that moves a cost already in Sellerboard: the message names the
// save, and Leave as is on the Sellerboard page closes it. Made-up figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb, saveLedger, loadLedger } from '../../src/landing/store.js';
import { createDashboard, whatWasSaved } from '../../src/dashboard/server.js';
import { unsent, getCard } from '../../src/notify/outbox.js';
import { versionOf } from '../../src/dashboard/versions.js';
import { sellerboardTask, markSellerboardDone, noticeChanges } from '../../src/sellerboard/tasks.js';

test('what a save says it was', () => {
  assert.equal(whatWasSaved('/payments/P7', 'Owner'), 'Payment P7 saved by Owner');
  assert.equal(whatWasSaved('/payments/P7/delete', 'Partner'), 'Payment P7 deleted by Partner');
  assert.equal(whatWasSaved('/orders/PO-3/invoices/i2', 'Owner'), 'Invoice on PO-3 saved by Owner');
  assert.equal(whatWasSaved('/bills/drafts/4/save', 'Owner'), 'Courier bill saved by Owner');
  assert.equal(whatWasSaved('/payments', 'Owner', 'Payment P8 (PO-3 balance) saved'), 'Payment P8 (PO-3 balance) saved by Owner');
});

test('changing a payment on a batch Amazon is receiving asks to change Sellerboard, naming the payment', async () => {
  const db = openLandingDb(':memory:');
  saveLedger(db, {
    products: [{ id: 'A-UK', code: 'A', marketplace: 'UK', sku: 'SKU-A' }],
    orders: [{ po: 'PO-1', supplier: 'S', marketplace: 'UK', invoices: [{ id: 'i1', kind: 'final', date: '2026-01-01', lines: [{ kind: 'goods', product: 'A-UK', qty: 100, rmb: 1000 }] }] }],
    payments: [
      { id: 'P1', date: '2026-01-01', reference: 'PO-1 balance', gbp: 100, allocations: [{ type: 'order', target: 'PO-1', part: 'full' }] },
      { id: 'P2', date: '2026-02-01', usd: 40, qbRate: '0.75', allocations: [{ type: 'bill', target: 'B1', usd: 40 }] },
    ],
    courierBills: [{ id: 'B1', lines: [{ kind: 'shipping', shipment: 'FBA1', rmb: 300 }] }],
    shipments: [{ id: 'FBA1', marketplace: 'UK', status: 'RECEIVING', createdAt: '2026-01-10', firstReceivedAt: '2026-01-12', items: [{ product: 'A-UK', po: 'PO-1', shipped: 100 }] }],
  }, { actor: 'test' });
  const server = createDashboard({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, fields) => fetch(base + p, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), headers: { Cookie: 'actor=Owner', Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' } });
  const page = async (p) => (await fetch(base + p, { headers: { Cookie: 'actor=Owner' } })).text();
  try {
    // The add card (and the cost recorded), then it's typed in.
    noticeChanges(db);
    markSellerboardDone(db, { shipment: 'FBA1', product: 'A-UK', actor: 'Owner' });
    const payment = loadLedger(db).payments[0];
    const res = await post('/payments/P1', { version: versionOf(payment), date: '2026-01-01', reference: 'PO-1 balance', gbp: '110', alloc_type: 'order', alloc_target: 'PO-1', alloc_part: 'full', alloc_rmb: '1000' });
    assert.equal(res.status, 303, (await res.clone().text()).match(/Not saved[^<]*<\/b>[^<]*/)?.[0]);
    const card = unsent(db).at(-1);
    assert.match(card.text, /^✏️ Update Sellerboard: Payment P1 \(PO-1 balance\) changed by Owner\n\nSKU-A · Amazon\.co\.uk · FBA1 \(Receiving\) · UK \+ DE account\nBatch date 12\/01\/2026\nCost £1\.30 → £1\.40\n\(Landing cost £1\.3000 → £1\.4000 \(\+7\.7%\)\)/);
    assert.ok(card.payload.wait);

    assert.match(await page('/sellerboard'), /Leave as is/);
    const keep = await post('/sellerboard/keep', { shipment: 'FBA1', product: 'A-UK' });
    assert.match(decodeURIComponent(keep.headers.get('location')), /Sellerboard left as it is \(£1\.30\)/);
    assert.equal(getCard(db, card.id).reply, 'N');
    assert.equal(sellerboardTask(db, 'FBA1', 'A-UK').state, 'done');
    assert.match(await page('/sellerboard'), /Sellerboard has £1\.30; you chose to leave it\./);
    assert.equal((await post('/sellerboard/keep', { shipment: 'FBA1', product: 'A-UK' })).status, 400);
  } finally {
    server.close();
  }
});
