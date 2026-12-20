/**
 * Landing-cost records in SQLite.
 *
 * Only source records are stored: invoices, payments, courier bills,
 * shipments. Costs are never stored; the engine recomputes them on demand.
 * Amounts are TEXT so they stay exact (REAL would bring floating point back).
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { toText } from './money.js';
import { team } from '../team.js';

const sqlText = (s) => `'${String(s).replace(/'/g, "''")}'`;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,           -- e.g. EGLS10-UK
  code        TEXT NOT NULL,              -- internal code, e.g. EGLS10
  marketplace TEXT NOT NULL CHECK (marketplace IN ('UK','DE','US')),
  name        TEXT,
  sku         TEXT,
  asin        TEXT,
  fnsku       TEXT,
  aliases     TEXT                        -- JSON array: names suppliers and old tabs use
);

CREATE TABLE IF NOT EXISTS orders (
  po          TEXT PRIMARY KEY,           -- e.g. PO-041; mandatory, written into Wise refs and shipment names
  supplier    TEXT NOT NULL,
  marketplace TEXT NOT NULL CHECK (marketplace IN ('UK','DE','US')),
  notes       TEXT
);

CREATE TABLE IF NOT EXISTS invoices (
  id               TEXT PRIMARY KEY,
  po               TEXT NOT NULL REFERENCES orders(po),
  kind             TEXT NOT NULL CHECK (kind IN ('proforma','final')),
  date             TEXT,                  -- ISO yyyy-mm-dd
  supplier_ref     TEXT,
  stated_total_rmb TEXT,
  file_path        TEXT
);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id          INTEGER PRIMARY KEY,
  invoice_id  TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('goods','labour','fee','adjustment','expense')),
  product     TEXT REFERENCES products(id),
  qty         TEXT,
  rmb         TEXT,
  description TEXT,
  category    TEXT                        -- for expenses: Advertising, R&D, ...
);

CREATE TABLE IF NOT EXISTS write_offs (
  id      INTEGER PRIMARY KEY,
  po      TEXT NOT NULL REFERENCES orders(po),
  product TEXT NOT NULL REFERENCES products(id),
  qty     TEXT NOT NULL,
  reason  TEXT,
  date    TEXT
);

CREATE TABLE IF NOT EXISTS payments (
  id        TEXT PRIMARY KEY,
  date      TEXT NOT NULL,
  reference TEXT,                         -- the Wise reference, e.g. "PO-041 30%"
  usd       TEXT,                         -- USD sent to the supplier
  gbp       TEXT,                         -- GBP actually paid, when funded in GBP
  eur       TEXT,
  qb_rate   TEXT,                         -- GBP per USD (or per EUR) on the payment date
  fee       TEXT,                         -- Wise fee: an expense, never landing cost
  funding   TEXT,
  notes     TEXT
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id          INTEGER PRIMARY KEY,
  payment_id  TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('order','bill','expense','credit','other')),
  target      TEXT,                       -- PO, bill id, expense category, agent
  part        TEXT CHECK (part IN ('deposit','balance','full') OR part IS NULL),
  usd         TEXT,                       -- the USD this invoice states
  rmb         TEXT,
  description TEXT
);

CREATE TABLE IF NOT EXISTS courier_bills (
  id               TEXT PRIMARY KEY,
  agent            TEXT,
  date             TEXT,
  stated_total_rmb TEXT,
  rmb_per_usd      TEXT,
  file_path        TEXT
);

CREATE TABLE IF NOT EXISTS courier_bill_lines (
  id          INTEGER PRIMARY KEY,
  bill_id     TEXT NOT NULL REFERENCES courier_bills(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('shipping','domestic','fee','adjustment','expense','onward')),
  shipment    TEXT,                       -- FBA ID as printed on the bill
  rmb         TEXT,                       -- may be blank only on a one-line bill that states USD alone
  description TEXT,
  category    TEXT
);

CREATE TABLE IF NOT EXISTS shipments (
  id                TEXT PRIMARY KEY,     -- FBA shipment ID
  marketplace       TEXT NOT NULL CHECK (marketplace IN ('UK','DE','US')),
  name              TEXT,
  status            TEXT,                 -- SP-API ShipmentStatus
  created_at        TEXT,
  first_received_at TEXT,                 -- Sellerboard batch date
  synced_at         TEXT
);

CREATE TABLE IF NOT EXISTS shipment_items (
  id          INTEGER PRIMARY KEY,
  shipment_id TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  product     TEXT NOT NULL REFERENCES products(id),
  po          TEXT REFERENCES orders(po),
  shipped     TEXT NOT NULL,
  received    TEXT
);

-- Messages for the WhatsApp self-chat. The listener owns the WhatsApp session,
-- so everything else queues here and the listener sends.
CREATE TABLE IF NOT EXISTS outbox (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL,            -- shipment_closed, link_request, shortfall, cost_change, ...
  dedupe_key    TEXT UNIQUE,              -- the same event never queues twice
  text          TEXT NOT NULL,
  payload       TEXT,                     -- JSON: what a Y reply does
  needs_reply   INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  sent_at       TEXT,
  wa_message_id TEXT,
  reply         TEXT,
  replied_by    TEXT,
  replied_at    TEXT
);

-- Lines Amazon reports whose SKU isn't in the product list yet.
CREATE TABLE IF NOT EXISTS amazon_unmapped (
  shipment_id TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  sku         TEXT NOT NULL,
  fnsku       TEXT,
  shipped     TEXT,
  received    TEXT,
  seen_at     TEXT NOT NULL,
  PRIMARY KEY (shipment_id, sku)
);

-- The last landing cost each batch was reported at, so changes can be told apart from noise.
CREATE TABLE IF NOT EXISTS batch_snapshots (
  shipment TEXT NOT NULL,
  product  TEXT NOT NULL,
  landing  TEXT,
  status   TEXT,
  at       TEXT NOT NULL,
  PRIMARY KEY (shipment, product)
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id      INTEGER PRIMARY KEY,
  kind    TEXT NOT NULL,                  -- amazon, sellerboard, ...
  at      TEXT NOT NULL,
  ok      INTEGER NOT NULL,
  summary TEXT
);

-- Invoices uploaded or forwarded, read but not yet checked by a person.
-- Courier bills uploaded and read, waiting to be checked: like invoice_drafts.
CREATE TABLE IF NOT EXISTS bill_drafts (
  id         INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  source     TEXT NOT NULL,             -- upload
  file_path  TEXT NOT NULL,             -- under data/invoices
  filename   TEXT,
  mime       TEXT,
  reading    TEXT,                      -- JSON: what was read, how, and the checks
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','saved','discarded')),
  saved_as   TEXT                       -- courier bill id once saved
);

CREATE TABLE IF NOT EXISTS sellerboard_catalogs (
  account     TEXT PRIMARY KEY,           -- uk-de | us: one Sellerboard account each
  uploaded_at TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  filename    TEXT,
  rows        TEXT NOT NULL               -- JSON: Sellerboard's product export, a row per SKU per marketplace
);

CREATE TABLE IF NOT EXISTS sellerboard_batches (
  shipment      TEXT NOT NULL,
  product       TEXT NOT NULL,
  account       TEXT NOT NULL,            -- uk-de | us
  marketplace   TEXT NOT NULL,            -- Amazon.co.uk, Amazon.de, Amazon.com
  sku           TEXT NOT NULL,
  batch_date    TEXT NOT NULL,            -- dd/mm/yyyy, as Sellerboard shows it
  units         INTEGER NOT NULL,
  cost          TEXT NOT NULL,            -- what Sellerboard should have, 2 decimals
  state         TEXT NOT NULL CHECK (state IN ('add','update','done')),
  entered_date  TEXT,                     -- what the owner entered, when they said it was done
  entered_units INTEGER,
  entered_cost  TEXT,
  done_at       TEXT,
  done_by       TEXT,
  card_id       INTEGER,                  -- the WhatsApp card still waiting for a Y
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (shipment, product)
);

CREATE TABLE IF NOT EXISTS invoice_drafts (
  id         INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  source     TEXT NOT NULL,             -- upload | whatsapp
  file_path  TEXT NOT NULL,             -- under data/invoices
  filename   TEXT,
  mime       TEXT,
  po         TEXT,                      -- from the WhatsApp caption or the upload form
  reading    TEXT,                      -- JSON: what was read, how, and the checks
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','saved','discarded')),
  saved_as   TEXT                       -- invoice id once saved
);

-- In the supplier group: which message each reply answers (a corrected invoice is a
-- reply to the first, or to the feedback on it), and the amounts the partner asks to be sent.
CREATE TABLE IF NOT EXISTS group_replies (
  id     TEXT PRIMARY KEY,               -- WhatsApp message id
  quoted TEXT NOT NULL,                  -- the message it replies to
  at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pay_requests (
  id        TEXT PRIMARY KEY,            -- WhatsApp message id of "1250$ send krny supplier ko"
  chat      TEXT NOT NULL,
  author    TEXT,
  at        TEXT NOT NULL,
  currency  TEXT NOT NULL,               -- USD or CNY
  amount    TEXT NOT NULL,
  paid      TEXT NOT NULL DEFAULT '0',   -- sent so far, from the Wise messages
  closed_at TEXT
);

-- Transfers read from Wise, waiting to be recorded as payments.
CREATE TABLE IF NOT EXISTS wise_transfers (
  id              TEXT PRIMARY KEY,
  created         TEXT NOT NULL,
  reference       TEXT,
  status          TEXT,
  source_currency TEXT,
  source_value    TEXT,
  target_currency TEXT,
  target_value    TEXT,
  rate            TEXT,
  payment_id      TEXT,                 -- set once recorded as a payment
  ignored         INTEGER,
  raw             TEXT
);

-- QuickBooks exchange-rate lookups: a rate is only used for the exact day it's for.
CREATE TABLE IF NOT EXISTS qb_rate_lookups (
  payment_id TEXT PRIMARY KEY,
  currency   TEXT NOT NULL,
  date       TEXT NOT NULL,
  status     TEXT NOT NULL,             -- found | pending | failed
  rate       TEXT,
  message    TEXT,
  checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- The task board (src/tasks/board.js). Refs share the WhatsApp A-series.
CREATE TABLE IF NOT EXISTS tasks (
  ref          TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('new','in_progress','done')),
  assignee     TEXT CHECK (assignee IN (${sqlText(team.owner)},${sqlText(team.partner)}) OR assignee IS NULL),
  due          TEXT,
  priority     TEXT CHECK (priority IN ('high','medium','low') OR priority IS NULL),
  po           TEXT,
  notes        TEXT,
  source       TEXT NOT NULL DEFAULT 'manual',
  source_chat  TEXT,
  source_quote TEXT,
  created_at   TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  done_at      TEXT
);

-- Tasks copied to Trello for the partner (src/trello/sync.js): which card is which task,
-- and what was last written to it, so a change made on Trello can be told apart
-- from one made here.
CREATE TABLE IF NOT EXISTS trello_cards (
  ref       TEXT PRIMARY KEY,
  card_id   TEXT NOT NULL UNIQUE,
  url       TEXT,
  pushed    TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

-- Documents attached to records (src/files/attachments.js); files under data/files.
CREATE TABLE IF NOT EXISTS attachments (
  id          INTEGER PRIMARY KEY,
  entity      TEXT NOT NULL CHECK (entity IN ('order','invoice','payment','courier_bill')),
  entity_id   TEXT NOT NULL,
  file        TEXT NOT NULL,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  note        TEXT,
  uploaded_at TEXT NOT NULL,
  uploaded_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity, entity_id);

-- Amazon search rankings (src/ranking): the keywords watched for each product, and
-- one row per keyword per check. "told" is the check the owner was last told about
-- (the first one, until something moves), which later checks are compared with.
CREATE TABLE IF NOT EXISTS rank_keywords (
  id         INTEGER PRIMARY KEY,
  product    TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  keyword    TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  told       INTEGER,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE (product, keyword)
);
CREATE TABLE IF NOT EXISTS rank_checks (
  id           INTEGER PRIMARY KEY,
  keyword_id   INTEGER NOT NULL REFERENCES rank_keywords(id) ON DELETE CASCADE,
  at           TEXT NOT NULL,
  asin         TEXT NOT NULL,
  outcome      TEXT NOT NULL CHECK (outcome IN ('found','not_found','failed')),
  page         INTEGER,                  -- results page it was on, from 1
  position     INTEGER,                  -- place on that page, ads not counted
  rank         INTEGER,                  -- place overall, ads not counted
  searched     INTEGER,                  -- results looked through
  note         TEXT,                     -- why it failed
  changed_from INTEGER                   -- set when this was a significant change: the check it moved from
);
CREATE INDEX IF NOT EXISTS idx_rank_checks ON rank_checks(keyword_id, id);

-- One row per Gemini call (src/ai/usage.js): tokens and what it cost, in USD.
CREATE TABLE IF NOT EXISTS ai_usage (
  id              INTEGER PRIMARY KEY,
  at              TEXT NOT NULL,
  job             TEXT NOT NULL,
  detail          TEXT,
  model           TEXT NOT NULL,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  audio_tokens    INTEGER NOT NULL DEFAULT 0,
  cost_usd        TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_at ON ai_usage(at);

-- Both owners edit; every change records who and when.
CREATE TABLE IF NOT EXISTS audit_log (
  id        INTEGER PRIMARY KEY,
  at        TEXT NOT NULL,
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL,
  entity    TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  data      TEXT
);
`;

export function openLandingDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Columns added after the first schema; guarded so existing databases upgrade in place.
function migrate(db) {
  const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  const add = (table, column, type) => {
    if (!has(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  add('orders', 'review', "TEXT CHECK (review IN ('needs_review','reviewed') OR review IS NULL)"); // imported orders start as needs_review
  add('orders', 'source', 'TEXT'); // e.g. the sheet tab an imported order came from
  add('orders', 'import_notes', 'TEXT'); // JSON array shown when reviewing
  add('shipments', 'sellerboard_manual', 'INTEGER'); // 1 = costs typed into Sellerboard by hand; the feed leaves it alone
  add('invoices', 'series', 'TEXT'); // versions of one supplier invoice share a series; a PO can hold several
  add('invoice_drafts', 'replaced_by', 'INTEGER'); // a corrected version sent later set this one aside
  add('bill_drafts', 'replaced_by', 'INTEGER');
  add('invoices', 'supplier', 'TEXT'); // when an invoice on the PO is from a different supplier
  add('rank_checks', 'shot', 'TEXT'); // a failed search: the picture of what Amazon showed, in data/rank-shots
  add('invoice_drafts', 'message_id', 'TEXT'); // the WhatsApp message it came in, so a reply to it is known as a corrected version
  add('bill_drafts', 'message_id', 'TEXT');
  // Sellerboard: the figures the owner was last asked to change it to (date|units|cost),
  // so he's asked once per change; and 1 = he said wait until Amazon closes it.
  if (!has('sellerboard_batches', 'asked_key')) {
    add('sellerboard_batches', 'asked_key', 'TEXT');
    db.exec("UPDATE sellerboard_batches SET asked_key = batch_date || '|' || units || '|' || cost WHERE state = 'update'");
  }
  add('sellerboard_batches', 'wait_close', 'INTEGER');

  // Courier bill lines gained the 'onward' kind (goods sent to a 3PL or home, FBA
  // shipment later). SQLite can't alter a CHECK, so the table is rebuilt once.
  const lines = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'courier_bill_lines'").get()?.sql || '';
  if (!lines.includes("'onward'")) {
    db.transaction(() => {
      db.exec(`CREATE TABLE courier_bill_lines_new (
  id          INTEGER PRIMARY KEY,
  bill_id     TEXT NOT NULL REFERENCES courier_bills(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('shipping','domestic','fee','adjustment','expense','onward')),
  shipment    TEXT,
  rmb         TEXT,
  description TEXT,
  category    TEXT
);
INSERT INTO courier_bill_lines_new SELECT id, bill_id, seq, kind, shipment, rmb, description, category FROM courier_bill_lines;
DROP TABLE courier_bill_lines;
ALTER TABLE courier_bill_lines_new RENAME TO courier_bill_lines;`);
    })();
  }
}

const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const t = (v) => (v === undefined ? null : toText(v));
const s = (v) => (v === undefined || v === null ? null : String(v));

/**
 * Writes a whole ledger (as the engine reads it) in one transaction. Each
 * record replaces any existing one with the same id, so re-importing is safe.
 */
export function saveLedger(db, ledger, { actor = 'import' } = {}) {
  const at = new Date().toISOString();
  const audit = db.prepare('INSERT INTO audit_log (at, actor, action, entity, entity_id, data) VALUES (?, ?, ?, ?, ?, ?)');
  const log = (entity, id, data) => audit.run(at, actor, 'upsert', entity, id, json(data));

  const run = db.transaction(() => {
    const product = db.prepare(`INSERT INTO products (id, code, marketplace, name, sku, asin, fnsku, aliases) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET code = excluded.code, marketplace = excluded.marketplace, name = excluded.name, sku = excluded.sku, asin = excluded.asin, fnsku = excluded.fnsku, aliases = excluded.aliases`);
    for (const p of ledger.products || []) {
      product.run(p.id, p.code, p.marketplace, s(p.name), s(p.sku), s(p.asin), s(p.fnsku), json(p.aliases));
      log('product', p.id, p);
    }

    const order = db.prepare(`INSERT INTO orders (po, supplier, marketplace, notes, review, source, import_notes) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(po) DO UPDATE SET supplier = excluded.supplier, marketplace = excluded.marketplace, notes = excluded.notes, review = excluded.review, source = excluded.source, import_notes = excluded.import_notes`);
    const clearInvoices = db.prepare('DELETE FROM invoices WHERE po = ?');
    const invoice = db.prepare('INSERT INTO invoices (id, po, kind, date, supplier_ref, stated_total_rmb, file_path, series, supplier) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const line = db.prepare('INSERT INTO invoice_lines (invoice_id, seq, kind, product, qty, rmb, description, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const clearWriteOffs = db.prepare('DELETE FROM write_offs WHERE po = ?');
    const writeOff = db.prepare('INSERT INTO write_offs (po, product, qty, reason, date) VALUES (?, ?, ?, ?, ?)');
    for (const o of ledger.orders || []) {
      order.run(o.po, o.supplier, o.marketplace, s(o.notes), s(o.review), s(o.source), json(o.importNotes));
      clearInvoices.run(o.po);
      for (const inv of o.invoices || []) {
        invoice.run(inv.id, o.po, inv.kind, s(inv.date), s(inv.supplierRef), t(inv.statedTotalRmb), s(inv.filePath), s(inv.series), s(inv.supplier));
        (inv.lines || []).forEach((l, i) => line.run(inv.id, i, l.kind, s(l.product), t(l.qty), t(l.rmb), s(l.description), s(l.category)));
      }
      clearWriteOffs.run(o.po);
      for (const w of o.writeOffs || []) writeOff.run(o.po, w.product, t(w.qty), s(w.reason), s(w.date));
      log('order', o.po, o);
    }

    const bill = db.prepare(`INSERT INTO courier_bills (id, agent, date, stated_total_rmb, rmb_per_usd, file_path) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET agent = excluded.agent, date = excluded.date, stated_total_rmb = excluded.stated_total_rmb, rmb_per_usd = excluded.rmb_per_usd, file_path = excluded.file_path`);
    const clearBillLines = db.prepare('DELETE FROM courier_bill_lines WHERE bill_id = ?');
    const billLine = db.prepare('INSERT INTO courier_bill_lines (bill_id, seq, kind, shipment, rmb, description, category) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const b of ledger.courierBills || []) {
      bill.run(b.id, s(b.agent), s(b.date), t(b.statedTotalRmb), t(b.rmbPerUsd), s(b.filePath));
      clearBillLines.run(b.id);
      (b.lines || []).forEach((l, i) => billLine.run(b.id, i, l.kind, s(l.shipment), t(l.rmb), s(l.description), s(l.category)));
      log('courier_bill', b.id, b);
    }

    const shipment = db.prepare(`INSERT INTO shipments (id, marketplace, name, status, created_at, first_received_at, synced_at, sellerboard_manual) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET marketplace = excluded.marketplace, name = excluded.name, status = excluded.status, created_at = excluded.created_at, first_received_at = excluded.first_received_at, synced_at = excluded.synced_at, sellerboard_manual = excluded.sellerboard_manual`);
    const clearItems = db.prepare('DELETE FROM shipment_items WHERE shipment_id = ?');
    const item = db.prepare('INSERT INTO shipment_items (shipment_id, product, po, shipped, received) VALUES (?, ?, ?, ?, ?)');
    for (const sh of ledger.shipments || []) {
      shipment.run(sh.id, sh.marketplace, s(sh.name), s(sh.status), s(sh.createdAt), s(sh.firstReceivedAt), s(sh.syncedAt), sh.sellerboardManual ? 1 : null);
      clearItems.run(sh.id);
      for (const it of sh.items || []) item.run(sh.id, it.product, s(it.po), t(it.shipped), t(it.received));
      log('shipment', sh.id, sh);
    }

    // Payments last: their allocations point at orders and bills.
    const payment = db.prepare(`INSERT INTO payments (id, date, reference, usd, gbp, eur, qb_rate, fee, funding, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET date = excluded.date, reference = excluded.reference, usd = excluded.usd, gbp = excluded.gbp, eur = excluded.eur, qb_rate = excluded.qb_rate, fee = excluded.fee, funding = excluded.funding, notes = excluded.notes`);
    const clearAllocations = db.prepare('DELETE FROM payment_allocations WHERE payment_id = ?');
    const allocation = db.prepare('INSERT INTO payment_allocations (payment_id, seq, type, target, part, usd, rmb, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const p of ledger.payments || []) {
      payment.run(p.id, p.date, s(p.reference), t(p.usd), t(p.gbp), t(p.eur), t(p.qbRate), t(p.fee), s(p.funding), s(p.notes));
      clearAllocations.run(p.id);
      (p.allocations || []).forEach((a, i) => allocation.run(p.id, i, a.type, s(a.target), s(a.part), t(a.usd), t(a.rmb), s(a.description)));
      log('payment', p.id, p);
    }
  });
  run();
}

/** Reads everything back in the shape computeLandingCosts expects. */
export function loadLedger(db) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

  const products = all('SELECT * FROM products ORDER BY id').map((p) => strip({ ...p, aliases: p.aliases ? JSON.parse(p.aliases) : null }));

  const linesByInvoice = groupBy(all('SELECT * FROM invoice_lines ORDER BY invoice_id, seq'), 'invoice_id');
  const invoicesByPo = groupBy(all('SELECT * FROM invoices ORDER BY date, id'), 'po');
  const writeOffsByPo = groupBy(all('SELECT * FROM write_offs ORDER BY id'), 'po');
  const orders = all('SELECT * FROM orders ORDER BY po').map((o) =>
    strip({
      po: o.po,
      supplier: o.supplier,
      marketplace: o.marketplace,
      notes: o.notes,
      review: o.review,
      source: o.source,
      importNotes: o.import_notes ? JSON.parse(o.import_notes) : null,
      invoices: (invoicesByPo.get(o.po) || []).map((i) =>
        strip({
          id: i.id,
          kind: i.kind,
          date: i.date,
          supplierRef: i.supplier_ref,
          statedTotalRmb: i.stated_total_rmb,
          filePath: i.file_path,
          series: i.series,
          supplier: i.supplier,
          lines: (linesByInvoice.get(i.id) || []).map((l) => strip({ kind: l.kind, product: l.product, qty: l.qty, rmb: l.rmb, description: l.description, category: l.category })),
        })
      ),
      writeOffs: (writeOffsByPo.get(o.po) || []).map((w) => strip({ product: w.product, qty: w.qty, reason: w.reason, date: w.date })),
    })
  );

  const allocationsByPayment = groupBy(all('SELECT * FROM payment_allocations ORDER BY payment_id, seq'), 'payment_id');
  const payments = all('SELECT * FROM payments ORDER BY date, id').map((p) =>
    strip({
      id: p.id,
      date: p.date,
      reference: p.reference,
      usd: p.usd,
      gbp: p.gbp,
      eur: p.eur,
      qbRate: p.qb_rate,
      fee: p.fee,
      funding: p.funding,
      notes: p.notes,
      allocations: (allocationsByPayment.get(p.id) || []).map((a) => strip({ type: a.type, target: a.target, part: a.part, usd: a.usd, rmb: a.rmb, description: a.description })),
    })
  );

  const billLines = groupBy(all('SELECT * FROM courier_bill_lines ORDER BY bill_id, seq'), 'bill_id');
  const courierBills = all('SELECT * FROM courier_bills ORDER BY date, id').map((b) =>
    strip({
      id: b.id,
      agent: b.agent,
      date: b.date,
      statedTotalRmb: b.stated_total_rmb,
      rmbPerUsd: b.rmb_per_usd,
      filePath: b.file_path,
      lines: (billLines.get(b.id) || []).map((l) => strip({ kind: l.kind, shipment: l.shipment, rmb: l.rmb, description: l.description, category: l.category })),
    })
  );

  const itemsByShipment = groupBy(all('SELECT * FROM shipment_items ORDER BY shipment_id, id'), 'shipment_id');
  const shipments = all('SELECT * FROM shipments ORDER BY created_at, id').map((sh) =>
    strip({
      id: sh.id,
      marketplace: sh.marketplace,
      name: sh.name,
      status: sh.status,
      createdAt: sh.created_at,
      firstReceivedAt: sh.first_received_at,
      syncedAt: sh.synced_at,
      sellerboardManual: sh.sellerboard_manual ? true : null,
      items: (itemsByShipment.get(sh.id) || []).map((i) => strip({ product: i.product, po: i.po, shipped: i.shipped, received: i.received })),
    })
  );

  return { products, orders, payments, courierBills, shipments };
}

const DELETABLE = {
  // An order goes with its invoices (their lines cascade) and write-offs. Callers
  // refuse first while payments or shipments still point at it.
  order: ['DELETE FROM write_offs WHERE po = ?', 'DELETE FROM invoices WHERE po = ?', 'DELETE FROM orders WHERE po = ?'],
  payment: 'DELETE FROM payments WHERE id = ?',
  courier_bill: 'DELETE FROM courier_bills WHERE id = ?',
  shipment: 'DELETE FROM shipments WHERE id = ?',
  product: 'DELETE FROM products WHERE id = ?',
};

/** Removes one record (children cascade), logging what it was. */
export function deleteRecord(db, entity, id, { actor }) {
  const sql = DELETABLE[entity];
  if (!sql) throw new Error(`Can't delete a ${entity}`);
  const before = findRecord(loadLedger(db), entity, id);
  if (!before) return false;
  db.transaction(() => {
    for (const statement of [].concat(sql)) db.prepare(statement).run(id);
    db.prepare('INSERT INTO audit_log (at, actor, action, entity, entity_id, data) VALUES (?, ?, ?, ?, ?, ?)').run(new Date().toISOString(), actor, 'delete', entity, id, json(before));
  })();
  return true;
}

function findRecord(ledger, entity, id) {
  if (entity === 'order') return ledger.orders.find((o) => o.po === id) || null;
  const list = { payment: ledger.payments, courier_bill: ledger.courierBills, shipment: ledger.shipments, product: ledger.products }[entity];
  return list.find((r) => r.id === id) || null;
}

export function getSetting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}

export function setSetting(db, key, value, { actor }) {
  db.transaction(() => {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value === '' ? null : value);
    db.prepare('INSERT INTO audit_log (at, actor, action, entity, entity_id, data) VALUES (?, ?, ?, ?, ?, ?)').run(new Date().toISOString(), actor, 'set', 'setting', key, json(value));
  })();
}

/** The next PO number after the highest on file: PO-019 → PO-020. */
export function nextPo(db) {
  const numbers = db.prepare('SELECT po FROM orders').all().map((r) => Number(/^PO-(\d+)$/.exec(r.po)?.[1])).filter(Number.isFinite);
  const n = numbers.length ? Math.max(...numbers) + 1 : 1;
  return `PO-${String(n).padStart(3, '0')}`;
}

export function auditTrail(db, { entity, id, limit = 50 } = {}) {
  const where = entity ? 'WHERE entity = ? AND entity_id = ?' : '';
  const args = entity ? [entity, id] : [];
  return db.prepare(`SELECT at, actor, action, entity, entity_id FROM audit_log ${where} ORDER BY id DESC LIMIT ?`).all(...args, limit);
}

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r[key])) m.set(r[key], []);
    m.get(r[key]).push(r);
  }
  return m;
}
