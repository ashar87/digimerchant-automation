// Every Save button goes back to the page the form was opened from. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb, saveLedger } from '../../src/landing/store.js';
import { createDashboard } from '../../src/dashboard/server.js';
import { saveTask } from '../../src/tasks/board.js';

function setup() {
  const db = openLandingDb(':memory:');
  saveLedger(db, {
    products: [{ id: 'A-US', code: 'A', marketplace: 'US', sku: 'SKU-A' }],
    orders: [{ po: 'PO-024', supplier: 'S', marketplace: 'US', invoices: [] }],
    payments: [{ id: 'P-1', date: '2026-01-15', reference: 'PO-024', usd: '100', allocations: [{ type: 'order', target: 'PO-024', part: 'full', usd: '100', rmb: '700' }] }],
  }, { actor: 'test' });
  saveTask(db, { ref: 'A1', title: 'Chase the label photos', assignee: 'Ashar', status: 'new', source: 'manual' }, { actor: 'test' });
  return db;
}

async function withDashboard(db, fn) {
  const server = createDashboard({ db });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: 'actor=Ashar' };
  try {
    return await fn({
      base,
      page: async (p, from) => (await fetch(base + p, { headers: { ...headers, ...(from ? { Referer: base + from } : {}) } })).text(),
      post: (p, fields) => fetch(base + p, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), headers: { ...headers, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' } }),
    });
  } finally {
    server.close();
  }
}

/** The hidden fields of the form posting to `action`. */
function hidden(page, action) {
  const form = page.split(`action="${action}"`)[1].split('</form>')[0];
  return Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));
}
const location = (res) => decodeURIComponent(res.headers.get('location'));

test('task, product, payment, PO details and settings: Save goes back to the page they were opened from', async () => {
  const db = setup();
  await withDashboard(db, async ({ page, post }) => {
    const cases = [
      ['/tasks/A1', '/tasks/A1', '/tasks?assignee=Ashar', { title: 'Chase the label photos', assignee: 'Ashar', status: 'in_progress' }, /^\/tasks\?assignee=Ashar&ok=A1 saved\.$/],
      ['/products/A-US', '/products/A-US', '/shipments/FBA1', { code: 'A', name: 'Gold leaf' }, /^\/shipments\/FBA1\?ok=A-US saved\.$/],
      ['/payments/P-1', '/payments/P-1', '/', { date: '2026-01-15', reference: 'PO-024', usd: '100', alloc_type: 'order', alloc_target: 'PO-024', alloc_part: 'full', alloc_usd: '100', alloc_rmb: '700' }, /^\/\?ok=Payment P-1 saved\.$/],
      ['/orders/PO-024', '/orders/PO-024/edit', '/orders', { supplier: 'S', marketplace: 'US', notes: 'n' }, /^\/orders\?ok=PO-024 saved\.$/],
      ['/settings', '/settings/suppliers', '/tasks', { suppliers: 'S\nT' }, /^\/tasks\?ok=Suppliers saved\.$/],
    ];
    for (const [url, action, from, fields, expected] of cases) {
      const form = hidden(await page(url, from), action);
      assert.equal(form.back, from, url);
      const res = await post(action, { ...form, ...fields });
      assert.equal(res.status, 303, `${action}: ${res.status}`);
      assert.match(location(res), expected);
    }
  });
});

test('opened with no earlier page, each Save goes where it always did', async () => {
  const db = setup();
  await withDashboard(db, async ({ page, post }) => {
    const task = hidden(await page('/tasks/A1'), '/tasks/A1');
    assert.equal(task.back, '');
    assert.match(location(await post('/tasks/A1', { ...task, title: 'x', assignee: 'Ashar', status: 'new' })), /^\/tasks\?ok=A1 saved\.$/);
    const settings = hidden(await page('/settings'), '/settings/suppliers');
    assert.match(location(await post('/settings/suppliers', { ...settings, suppliers: 'S' })), /^\/settings\?ok=Suppliers saved\.#suppliers$/);
    const order = hidden(await page('/orders/PO-024', '/orders/PO-024?ok=Old'), '/orders/PO-024/edit');
    assert.equal(order.back, '', 'the page itself is not somewhere to go back to');
    assert.match(location(await post('/orders/PO-024/edit', { ...order, supplier: 'S', marketplace: 'US' })), /^\/orders\/PO-024\?ok=PO-024 saved\.$/);
  });
});

test('a refused payment save keeps where to go back to', async () => {
  const db = setup();
  await withDashboard(db, async ({ page, post }) => {
    const form = hidden(await page('/payments/P-1', '/'), '/payments/P-1');
    const refused = await post('/payments/P-1', { ...form, date: '2026-01-15', reference: 'PO-024', usd: 'abc', alloc_type: 'order', alloc_target: 'PO-024', alloc_part: 'full', alloc_usd: '100' });
    assert.equal(refused.status, 400);
    const again = hidden(await refused.text(), '/payments/P-1');
    assert.equal(again.back, '/');
  });
});
