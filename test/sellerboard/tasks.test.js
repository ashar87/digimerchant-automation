// Made-up figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLandingCosts } from '../../src/landing/engine.js';
import { openLandingDb } from '../../src/landing/store.js';
import { refreshSellerboardTasks, noticeChanges, sellerboardTasks, sellerboardTask, markSellerboardDone, recordEntered, keptAsIs } from '../../src/sellerboard/tasks.js';
import { applyCardReply } from '../../src/amazon/links.js';
import { unsent, getCard, awaitingReply } from '../../src/notify/outbox.js';
import { deliverOutbox, withAnswerLine, parseCardAnswer } from '../../src/notify/deliver.js';

const ledger = () => ({
  products: [{ id: 'A-UK', code: 'A', marketplace: 'UK', sku: 'SKU-A' }],
  orders: [{ po: 'PO-1', supplier: 'S', marketplace: 'UK', invoices: [{ id: 'i1', kind: 'final', lines: [{ kind: 'goods', product: 'A-UK', qty: 100, rmb: 1000 }] }] }],
  payments: [
    { id: 'P1', date: '2026-01-01', gbp: 100, allocations: [{ type: 'order', target: 'PO-1', part: 'full' }] },
    { id: 'P2', date: '2026-02-01', usd: 40, qbRate: '0.75', allocations: [{ type: 'bill', target: 'B1', usd: 40 }] },
  ],
  courierBills: [{ id: 'B1', lines: [{ kind: 'shipping', shipment: 'FBA-1', rmb: 300 }] }],
  shipments: [
    { id: 'FBA-1', marketplace: 'UK', status: 'SHIPPED', createdAt: '2026-01-10', items: [{ product: 'A-UK', po: 'PO-1', shipped: 100 }] },
    { id: 'FBA-OLD', marketplace: 'UK', status: 'CLOSED', createdAt: '2025-12-01', firstReceivedAt: '2025-12-05', sellerboardManual: true, items: [{ product: 'A-UK', shipped: 1, received: 1 }] },
  ],
});

const refresh = (db, l) => refreshSellerboardTasks(db, { ledger: l, result: computeLandingCosts(l), link: 'https://dash.example' });
const lands = (l) => Object.assign(l.shipments[0], { status: 'RECEIVING', firstReceivedAt: '2026-01-20' });
const closes = (l, received) => {
  l.shipments[0].status = 'CLOSED';
  l.shipments[0].items[0].received = received;
};

test('nothing to do until Amazon starts receiving; then one card with the figures to type in', () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  assert.equal(refresh(db, l), 0);
  assert.equal(sellerboardTasks(db).length, 0); // hand-typed FBA-OLD stays out too

  lands(l);
  assert.equal(refresh(db, l), 1);
  const [t] = sellerboardTasks(db);
  assert.deepEqual({ state: t.state, sku: t.sku, marketplace: t.marketplace, target: t.target }, { state: 'add', sku: 'SKU-A', marketplace: 'Amazon.co.uk', target: { date: '20/01/2026', units: 100, cost: '1.30' } });
  const [card] = unsent(db);
  assert.equal(card.text, '📥 Add to Sellerboard (UK + DE account)\nSKU-A · Amazon.co.uk · FBA-1\nBatch date 20/01/2026 · 100 units · £1.30\nhttps://dash.example/sellerboard');
  assert.match(withAnswerLine(card), /Reply \*Y #\d+\* once it’s in Sellerboard/);
  assert.equal(refresh(db, l), 0, 'no second card for the same batch');

  // The cost moves before it's added: a fresh card replaces the first.
  l.payments[0].gbp = 110;
  assert.equal(refresh(db, l), 1);
  assert.equal(getCard(db, card.id).reply, 'superseded');
  assert.match(unsent(db).at(-1).text, /£1\.40/);
});

test('Y on WhatsApp marks it done; a change while receiving is asked about at once, W waits for the close', async () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  lands(l);
  refresh(db, l);
  const [card] = unsent(db);
  const out = await applyCardReply(db, card.id, 'Y', { actor: 'Ashar' });
  assert.match(out.message, /Marked as in Sellerboard/);
  assert.equal(sellerboardTask(db, 'FBA-1', 'A-UK').state, 'done');
  assert.equal(awaitingReply(db).length, 0);

  // Still receiving: a new figure is asked about straight away, with W to wait.
  l.payments[0].gbp = 110;
  assert.equal(refresh(db, l), 1);
  const ask = unsent(db).at(-1);
  assert.equal(ask.text, '✏️ Update Sellerboard\n\nSKU-A · Amazon.co.uk · FBA-1 (Receiving) · UK + DE account\nBatch date 20/01/2026\nCost £1.30 → £1.40\n\nhttps://dash.example/sellerboard');
  assert.match(withAnswerLine(ask), /Reply \*Y #\d+\* once it’s changed in Sellerboard, \*W #\d+\* to wait until Amazon closes the shipment, or \*N #\d+\* to leave Sellerboard as it is\.$/);
  assert.equal(refresh(db, l), 0, 'asked once');
  assert.match((await applyCardReply(db, ask.id, 'W', { actor: 'Ashar' })).message, /asked again when Amazon closes the shipment/);
  const t = sellerboardTask(db, 'FBA-1', 'A-UK');
  assert.deepEqual({ state: t.state, waiting: t.waiting, cost: t.target.cost, entered: t.entered.cost }, { state: 'update', waiting: true, cost: '1.40', entered: '1.30' });
  assert.equal(refresh(db, l), 0, 'waiting');

  // Closed 98 of 100: cost per unit and units both move. No W this time.
  closes(l, 98);
  assert.equal(refresh(db, l), 1);
  const upd = unsent(db).at(-1);
  assert.equal(sellerboardTask(db, 'FBA-1', 'A-UK').state, 'update');
  assert.match(upd.text, /^✏️ Update Sellerboard\n\nSKU-A · Amazon\.co\.uk · FBA-1 \(Closed\)/);
  assert.match(upd.text, /Cost £1\.30 → £1\.43/);
  assert.match(upd.text, /Units 100 → 98/);
  assert.doesNotMatch(withAnswerLine(upd), /W #/);
  assert.match((await applyCardReply(db, upd.id, 'W', { actor: 'Ashar' })).message, /reply Y or N/);

  // A later move (a courier bill) replaces the update card with a new one.
  l.payments[1].usd = 60;
  l.payments[1].allocations[0].usd = 60;
  assert.equal(refresh(db, l), 1);
  assert.equal(getCard(db, upd.id).reply, 'superseded');
  assert.match((await applyCardReply(db, upd.id, 'Y', { actor: 'Ashar' })).message, /out of date/);

  // Done on the dashboard records the current figures and closes the card.
  const latest = unsent(db).at(-1);
  markSellerboardDone(db, { shipment: 'FBA-1', product: 'A-UK', actor: 'Ashar' });
  const done = sellerboardTask(db, 'FBA-1', 'A-UK');
  assert.deepEqual({ state: done.state, entered: done.entered }, { state: 'done', entered: done.target });
  assert.equal(getCard(db, latest.id).reply, 'Y');
  assert.equal(refresh(db, l), 0);
});

test('N leaves it on the list; a batch that drops out before it is added comes off', async () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  lands(l);
  refresh(db, l);
  const [card] = unsent(db);
  assert.match((await applyCardReply(db, card.id, 'N', { actor: 'Ashar' })).message, /Still on the Sellerboard list/);
  assert.equal(sellerboardTask(db, 'FBA-1', 'A-UK').state, 'add');

  l.shipments[0].sellerboardManual = true;
  refresh(db, l);
  assert.equal(sellerboardTasks(db).length, 0);
});

test('a card answered on the dashboard before it went out is not sent', async () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  lands(l);
  refresh(db, l);
  markSellerboardDone(db, { shipment: 'FBA-1', product: 'A-UK', actor: 'Ashar' });
  assert.equal(await deliverOutbox(db, async () => assert.fail('nothing to send')), 0);
  assert.equal(unsent(db).length, 0);
});

test('a batch typed in before the list existed is recorded without a card; a difference is asked about once, and N leaves it', async () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  lands(l);
  const result = computeLandingCosts(l);
  const t = recordEntered(db, { shipment: 'FBA-1', product: 'SKU-A', cost: '1.29', actor: 'Ashar', ledger: l, result });
  assert.deepEqual(t.entered, { date: '20/01/2026', units: 100, cost: '1.29' });
  assert.equal(unsent(db).length, 0);
  assert.equal(refresh(db, l), 1);
  const card = unsent(db)[0];
  assert.match(card.text, /Cost £1\.29 → £1\.30/);
  assert.match((await applyCardReply(db, card.id, 'N', { actor: 'Ashar' })).message, /left as it is for FBA-1/);
  const kept = sellerboardTask(db, 'FBA-1', 'A-UK');
  assert.ok(keptAsIs(kept));
  assert.equal(kept.entered.cost, '1.29');
  // Closing with the same figures doesn't ask again; a new figure does.
  closes(l, 100);
  assert.equal(refresh(db, l), 0);
  l.payments[0].gbp = 110;
  assert.equal(refresh(db, l), 1);
  assert.match(unsent(db).at(-1).text, /Cost £1\.29 → £1\.40/);
});

test('one save that moves several batches sends one message: Sellerboard changes, then costs with nothing to change', async () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  l.products.push({ id: 'B-UK', code: 'B', marketplace: 'UK', sku: 'SKU-B' });
  l.orders[0].invoices[0].lines.push({ kind: 'goods', product: 'B-UK', qty: 100, rmb: 1000 });
  l.shipments[0].items.push({ product: 'B-UK', po: 'PO-1', shipped: 100 });
  l.shipments.push({ id: 'FBA-2', marketplace: 'UK', status: 'SHIPPED', createdAt: '2026-01-15', items: [{ product: 'A-UK', po: 'PO-1', shipped: 50 }] });
  l.orders[0].invoices[0].lines[0].qty = 150;
  lands(l);
  const notice = (reason) => noticeChanges(db, { ledger: l, result: computeLandingCosts(l), reason, link: null });
  notice(null); // first sighting: costs recorded, two add cards
  assert.equal(unsent(db).length, 2);
  for (const c of unsent(db)) await applyCardReply(db, c.id, 'Y', { actor: 'Ashar' });

  l.payments[0].gbp = 120;
  assert.equal(notice('Payment P1 changed by Ashar'), 1);
  const card = unsent(db).at(-1);
  assert.equal(card.kind, 'sellerboard');
  const blocks = card.text.split('\n\n');
  assert.equal(blocks[0], '✏️ Update Sellerboard: Payment P1 changed by Ashar');
  assert.match(blocks[1], /^SKU-A · Amazon\.co\.uk · FBA-1 \(Receiving\) · UK \+ DE account\nBatch date 20\/01\/2026\nCost £\d\.\d\d → £\d\.\d\d\n\(Landing cost £[\d.]+ → £[\d.]+ \(\+[\d.]+%\)\)$/);
  assert.match(blocks[2], /^SKU-B · Amazon\.co\.uk · FBA-1/);
  assert.match(blocks[3], /^A UK · FBA-2 \(Shipped\)\nLanding cost £[\d.]+ → £[\d.]+ \(\+[\d.]+%\)\nNot in Sellerboard yet\. Not received yet: added the day Amazon starts receiving it\.$/);
  assert.equal(card.payload.items.length, 2);

  // Done on the dashboard for one leaves the card open for the other; Y then does the rest.
  markSellerboardDone(db, { shipment: 'FBA-1', product: 'B-UK', actor: 'Ashar' });
  assert.equal(getCard(db, card.id).reply, null);
  assert.match((await applyCardReply(db, card.id, 'Y', { actor: 'Ashar' })).message, /Marked as in Sellerboard: FBA-1/);
  assert.deepEqual(sellerboardTasks(db).map((t) => t.state), ['done', 'done']);
});

test('a cost move with nothing to change in Sellerboard is a note, not a question', () => {
  const db = openLandingDb(':memory:');
  const l = ledger();
  const notice = () => noticeChanges(db, { ledger: l, result: computeLandingCosts(l), reason: 'Payment P1 changed by Ashar', link: null });
  assert.equal(notice(), 0); // first sighting
  l.payments[0].gbp = 110;
  assert.equal(notice(), 1);
  const [note] = unsent(db);
  assert.deepEqual({ kind: note.kind, needs: note.needs_reply }, { kind: 'cost_change', needs: false });
  assert.match(note.text, /^💷 Landing cost moved: Payment P1 changed by Ashar\n\nA UK · FBA-1 \(Shipped\)\nLanding cost £[\d.]+ → £[\d.]+ \(\+[\d.]+%\)\nNot in Sellerboard yet\. Not received yet: added the day Amazon starts receiving it\.$/);
  assert.equal(notice(), 0, 'nothing moved since');
});

test('W only counts on a Sellerboard change card', async () => {
  assert.deepEqual(parseCardAnswer('W #4'), { id: 4, verb: 'W' });
  assert.deepEqual(parseCardAnswer('#4 wait'), { id: 4, verb: 'W' });
  const db = openLandingDb(':memory:');
  const l = ledger();
  lands(l);
  refresh(db, l);
  const [add] = unsent(db);
  assert.match((await applyCardReply(db, add.id, 'W', { actor: 'Ashar' })).message, /reply Y or N/);
  assert.equal(getCard(db, add.id).reply, null);
});
