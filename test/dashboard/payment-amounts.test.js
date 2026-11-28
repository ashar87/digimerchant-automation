// The amount sent has to match what the lines say the invoices ask for. Made-up figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb, saveLedger } from '../../src/landing/store.js';
import { createDashboard } from '../../src/dashboard/server.js';
import { amountMismatch } from '../../src/dashboard/views/payments.js';

test('USD sent must equal the USD lines, within $1', () => {
  const rows = [{ type: 'order', usd: '600' }, { type: 'order', usd: '400' }];
  assert.equal(amountMismatch({ usd: '1000', allocations: rows }), null);
  assert.equal(amountMismatch({ usd: '1000.80', allocations: rows }), null);
  assert.match(amountMismatch({ usd: '900', allocations: rows }), /USD sent is \$900\.00 but .* add up to \$1,000\.00: \$100\.00 less/);
  // A credit row for the difference makes it add up.
  assert.equal(amountMismatch({ usd: '1050', allocations: [...rows, { type: 'credit', usd: '50' }] }), null);
  assert.equal(amountMismatch({ usd: '950', allocations: [...rows, { type: 'credit', usd: '-50' }] }), null);
});

test('RMB lines: matched to the RMB a Wise transfer delivered, else a sanity check on the rate', () => {
  const rows = [{ type: 'order', rmb: '7000' }];
  const wise = { target_currency: 'CNY', target_value: '7000' };
  assert.equal(amountMismatch({ gbp: '780', allocations: rows }, wise), null);
  assert.match(amountMismatch({ gbp: '780', allocations: rows }, { ...wise, target_value: '6500' }), /delivered 6,500 RMB but .* 7,000 RMB: 500 RMB less/);
  assert.equal(amountMismatch({ usd: '1000', allocations: rows }), null); // 7 RMB per $
  assert.match(amountMismatch({ usd: '100', allocations: rows }), /70 RMB per \$, outside the usual 5\.5–8\.5/);
  assert.match(amountMismatch({ usd: '3000', allocations: rows }), /2\.33 RMB per \$/); // the deposit's USD against the balance's RMB
  assert.equal(amountMismatch({ gbp: '780', allocations: rows }), null); // GBP only, no Wise transfer: nothing to compare
});

test('the form refuses a mismatch and keeps what was typed', async () => {
  const db = openLandingDb(':memory:');
  saveLedger(db, {
    products: [{ id: 'A-US', code: 'A', marketplace: 'US' }],
    orders: [{ po: 'PO-030', supplier: 'S', marketplace: 'US', invoices: [{ id: 'i30', kind: 'proforma', lines: [{ kind: 'goods', product: 'A-US', qty: 100, rmb: 10000 }] }] }],
  }, { actor: 'test' });
  const server = createDashboard({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (fields) => fetch(`${base}/payments`, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams(fields),
    headers: { Cookie: 'actor=Ashar', Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  const fields = { date: '2026-10-01', reference: 'PO-030 30%', usd: '402', alloc_type: 'order', alloc_target: 'PO-030', alloc_part: 'deposit', alloc_usd: '420', alloc_rmb: '3000' };
  try {
    const res = await post(fields);
    assert.equal(res.status, 400);
    const page = await res.text();
    assert.match(page, /Not saved\.<\/b> USD sent is \$402\.00 but the invoice amounts in the lines add up to \$420\.00: \$18\.00 less/);
    assert.match(page, /name="usd" inputmode="decimal" data-one-of="sent" value="402"/);
    assert.match(page, /data-alloc-total/);
    assert.equal((await post({ ...fields, usd: '420' })).status, 303);
  } finally {
    server.close();
  }
});
