/**
 * Sellerboard has no automatic import, so batches are typed in by hand. This
 * keeps the list of what's to do:
 *
 *   add     Amazon has started receiving a shipment: add the batch.
 *   update  Sellerboard has other figures than the dashboard now has (a payment,
 *           a courier bill, a rate, Amazon's count): change the batch.
 *   done    Sellerboard has what the dashboard has, or the owner chose to leave it.
 *
 * An add sends one WhatsApp card per batch. Changes are asked about as soon as
 * they happen, all the batches one save moved on one card, together with cost
 * moves on batches not in Sellerboard yet. Replies:
 *   Y  it's in (or changed in) Sellerboard, with the figures the card showed
 *   W  wait: ask again once Amazon closes the shipment (the count can still move)
 *   N  leave Sellerboard as it is; not asked again until the figures move again
 * Done and Leave as is on the dashboard do the same for one batch.
 * Shipments typed into Sellerboard by hand before this existed stay out.
 */
import { loadLedger } from '../landing/store.js';
import { computeLandingCosts } from '../landing/engine.js';
import { fmtRmb, fmt4, D } from '../landing/money.js';
import { enqueue, recordReply, getCard } from '../notify/outbox.js';
import { takeCostMoves } from '../notify/costs.js';
import { config } from '../config.js';
import { ACCOUNTS, buildFeed } from './feed.js';

const sym = (currency) => (currency === 'USD' ? '$' : '£');
const n = (v) => fmtRmb(D(v));

/** What Sellerboard should hold for a batch: the three figures that matter there. */
const target = (r) => ({ date: r.startDate, units: Number(r.quantity), cost: r.cost });
const entered = (row) => ({ date: row.entered_date, units: row.entered_units, cost: row.entered_cost });
const same = (a, b) => !!a && !!b && a.date === b.date && a.units === b.units && a.cost === b.cost;
/** The figures as one key, to remember which ones the owner was asked about. */
export const figuresKey = (t) => `${t.date}|${t.units}|${t.cost}`;
const statusName = (s) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : 'no status');

/** The card for a batch to add. */
export function sellerboardCard({ sku, marketplace, shipment, account, currency, now, link = config.dashboardUrl }) {
  const lines = [`📥 Add to Sellerboard (${ACCOUNTS[account].label} account)`, `${sku} · ${marketplace} · ${shipment}`, `Batch date ${now.date} · ${n(now.units)} units · ${sym(currency)}${now.cost}`];
  if (link) lines.push(`${link.replace(/\/$/, '')}/sellerboard`);
  return lines.join('\n');
}

const pct = (before, after) => {
  const p = D(after).minus(D(before)).div(D(before)).times(100);
  return `${p.gt(0) ? '+' : ''}${p.toFixed(1)}%`;
};
const moveLine = (m) => `Landing cost ${sym(m.batch.currency)}${fmt4(m.before)} → ${sym(m.batch.currency)}${fmt4(m.after)} (${pct(m.before, m.after)})`;

/**
 * One message for what a save changed: the Sellerboard batches to change
 * (`asks`), and cost moves on batches that aren't in Sellerboard (`notes`).
 */
export function changeCard({ asks, notes, reason = null, link = config.dashboardUrl }) {
  const head = asks.length ? '✏️ Update Sellerboard' : '💷 Landing cost moved';
  const blocks = [[`${head}${reason ? `: ${reason}` : ''}`]];
  for (const a of asks) {
    const { r, has: was, move } = a;
    const now = target(r);
    const s = sym(r.currency);
    const out = [`${r.sku} · ${r.marketplace} · ${r.shipment} (${statusName(a.status)}) · ${ACCOUNTS[r.account].label} account`];
    out.push(was.date !== now.date ? `Batch date ${was.date} → ${now.date}` : `Batch date ${now.date}`);
    if (was.cost !== now.cost) out.push(`Cost ${s}${was.cost} → ${s}${now.cost}`);
    if (was.units !== now.units) out.push(`Units ${n(was.units)} → ${n(now.units)}`);
    if (move) out.push(`(${moveLine(move)})`);
    blocks.push(out);
  }
  for (const note of notes) {
    const b = note.batch;
    blocks.push([`${b.code || b.product} ${b.marketplace} · ${b.shipment} (${statusName(note.status)})`, moveLine(note), note.why]);
  }
  if (link) blocks.push([`${link.replace(/\/$/, '')}/sellerboard`]);
  return blocks.map((b) => b.join('\n')).join('\n\n');
}

const parse = (row) => row && { ...row, target: { date: row.batch_date, units: row.units, cost: row.cost }, entered: row.entered_cost === null ? null : entered(row), waiting: !!row.wait_close };

export function sellerboardTasks(db) {
  return db.prepare('SELECT * FROM sellerboard_batches ORDER BY state, account, marketplace, sku, shipment').all().map(parse);
}

export function sellerboardTask(db, shipment, product) {
  return parse(db.prepare('SELECT * FROM sellerboard_batches WHERE shipment = ? AND product = ?').get(shipment, product));
}

/** Sellerboard has other figures and the owner chose to leave them (N, or Leave as is). */
export const keptAsIs = (t) => t.state === 'done' && t.entered && !same(t.entered, t.target) && t.asked_key === figuresKey(t.target);

function closeCard(db, cardId, reply, actor) {
  if (cardId && !getCard(db, cardId)?.reply) recordReply(db, cardId, reply, actor);
}

/** Closes a change card once none of its batches is still waiting on it. */
function releaseCard(db, cardId, reply, actor) {
  if (!cardId) return;
  const left = db.prepare("SELECT count(*) AS n FROM sellerboard_batches WHERE card_id = ? AND state = 'update'").get(cardId).n;
  if (!left) closeCard(db, cardId, reply, actor);
}

/** Why a batch whose cost moved has nothing to change in Sellerboard. */
function whyNotInSellerboard(row, held, shipment) {
  if (shipment?.sellerboardManual) return 'Typed into Sellerboard by hand: change it there if it needs it.';
  if (row?.state === 'add') return 'Not in Sellerboard yet: the Add card has the new cost.';
  if (row) return 'Sellerboard already has this.';
  return `Not in Sellerboard yet. ${held?.reason || 'It goes in when Amazon starts receiving it.'}`;
}

/**
 * Brings the list up to date with the landing costs and queues the cards:
 * one per batch to add, and one for everything else this change moved.
 * `moves` are the cost moves to report (notify/costs.js takeCostMoves) and
 * `reason` what caused them ("Payment P12 saved by Owner"). Returns the
 * number of cards queued.
 */
export function refreshSellerboardTasks(db, { ledger = loadLedger(db), result = computeLandingCosts(ledger), now = new Date(), link = config.dashboardUrl, reason = null, moves = [] } = {}) {
  const { rows, held } = buildFeed(ledger, result, { catalog: null });
  const shipments = new Map(ledger.shipments.map((s) => [s.id, s]));
  const at = now.toISOString();
  const keyOf = (x) => `${x.shipment}|${x.product}`;
  const insert = db.prepare(`INSERT INTO sellerboard_batches (shipment, product, account, marketplace, sku, batch_date, units, cost, state, updated_at)
    VALUES (@shipment, @product, @account, @marketplace, @sku, @date, @units, @cost, 'add', @at)`);
  const setTarget = db.prepare('UPDATE sellerboard_batches SET account = @account, marketplace = @marketplace, sku = @sku, batch_date = @date, units = @units, cost = @cost, updated_at = @at WHERE shipment = @shipment AND product = @product');
  const setState = db.prepare('UPDATE sellerboard_batches SET state = ?, card_id = ?, updated_at = ? WHERE shipment = ? AND product = ?');
  const asked = db.prepare("UPDATE sellerboard_batches SET state = 'update', card_id = ?, asked_key = ?, wait_close = 0, updated_at = ? WHERE shipment = ? AND product = ?");
  const addCard = (r) =>
    enqueue(db, {
      kind: 'sellerboard',
      needsReply: true,
      dedupeKey: `sellerboard:add:${r.shipment}:${r.product}:${r.startDate}:${r.quantity}:${r.cost}`,
      text: sellerboardCard({ sku: r.sku, marketplace: r.marketplace, shipment: r.shipment, account: r.account, currency: r.currency, now: target(r), link }),
      payload: { action: 'sellerboard', state: 'add', shipment: r.shipment, product: r.product, ...target(r) },
    });
  let queued = 0;

  db.transaction(() => {
    const seen = new Set();
    const asks = new Map();
    const replaced = new Set();
    for (const r of rows) {
      seen.add(keyOf(r));
      const values = { ...target(r), shipment: r.shipment, product: r.product, account: r.account, marketplace: r.marketplace, sku: r.sku, at };
      const row = sellerboardTask(db, r.shipment, r.product);
      if (!row) {
        insert.run(values);
        const id = addCard(r);
        setState.run('add', id, at, r.shipment, r.product);
        if (id) queued++;
        continue;
      }
      const moved = !same(row.target, target(r));
      if (moved) setTarget.run(values);
      // Not added yet but the figures moved (a courier bill replacing an estimate): a
      // fresh card, so what's typed in is right first time.
      if (row.state === 'add') {
        if (moved) {
          closeCard(db, row.card_id, 'superseded', 'dashboard');
          const id = addCard(r);
          setState.run('add', id, at, r.shipment, r.product);
          if (id) queued++;
        }
        continue;
      }
      if (same(row.entered, target(r))) {
        if (row.state === 'update') {
          db.prepare('UPDATE sellerboard_batches SET state = ?, card_id = NULL, wait_close = 0, updated_at = ? WHERE shipment = ? AND product = ?').run('done', at, r.shipment, r.product);
          releaseCard(db, row.card_id, 'no longer needed', 'dashboard');
        }
        continue;
      }
      // Sellerboard has other figures. Asked once per set of figures; a wait is
      // asked again when Amazon closes the shipment.
      if (row.asked_key === figuresKey(target(r))) {
        if (row.waiting && r.closed) asks.set(keyOf(r), { r, has: row.entered });
        continue;
      }
      if (row.card_id) replaced.add(row.card_id);
      asks.set(keyOf(r), { r, has: row.entered });
    }
    // A card being replaced may cover other batches too: they go on the new one,
    // so none is left without a card.
    for (const id of replaced) {
      for (const row of db.prepare("SELECT * FROM sellerboard_batches WHERE card_id = ? AND state = 'update'").all(id).map(parse)) {
        const r = rows.find((x) => keyOf(x) === keyOf(row));
        if (r && !asks.has(keyOf(r))) asks.set(keyOf(r), { r, has: row.entered });
      }
      closeCard(db, id, 'superseded', 'dashboard');
    }
    // A batch that dropped out before it was added (cost no longer known, marked as
    // typed by hand) comes off the list. Ones in Sellerboard stay.
    for (const row of sellerboardTasks(db).filter((x) => x.state === 'add' && !seen.has(keyOf(x)))) {
      closeCard(db, row.card_id, 'no longer needed', 'dashboard');
      db.prepare('DELETE FROM sellerboard_batches WHERE shipment = ? AND product = ?').run(row.shipment, row.product);
    }

    // The message: Sellerboard changes first, then cost moves with nothing to change.
    const movesBy = new Map(moves.map((m) => [keyOf(m.batch), m]));
    const heldBy = new Map(held.map((h) => [keyOf(h), h]));
    const list = [...asks.values()].map((a) => ({ ...a, status: shipments.get(a.r.shipment)?.status, move: movesBy.get(keyOf(a.r)) }));
    const notes = moves
      .filter((m) => !asks.has(keyOf(m.batch)))
      .map((m) => ({ ...m, status: shipments.get(m.batch.shipment)?.status, why: whyNotInSellerboard(sellerboardTask(db, m.batch.shipment, m.batch.product), heldBy.get(keyOf(m.batch)), shipments.get(m.batch.shipment)) }));
    if (!list.length && !notes.length) return;
    const text = changeCard({ asks: list, notes, reason, link });
    const id = enqueue(db, list.length
      ? {
          kind: 'sellerboard',
          needsReply: true,
          dedupeKey: `sellerboard:update:${at}:${list.map((a) => `${keyOf(a.r)}:${figuresKey(target(a.r))}`).join(',')}`,
          text,
          payload: { action: 'sellerboard', state: 'update', wait: list.some((a) => !a.r.closed), items: list.map((a) => ({ shipment: a.r.shipment, product: a.r.product, closed: a.r.closed, ...target(a.r) })) },
        }
      : { kind: 'cost_change', dedupeKey: `cost:${at}:${notes.map((m) => `${keyOf(m.batch)}:${fmt4(m.after)}`).join(',')}`, text });
    for (const a of list) asked.run(id, figuresKey(target(a.r)), at, a.r.shipment, a.r.product);
    if (id) queued++;
  })();
  return queued;
}

/**
 * After anything that can move costs (a dashboard save, the Amazon sync): the
 * cost moves since last time, and what to do in Sellerboard, as one message.
 * `skipShipments` moves are explained by another card (shipment closed).
 */
export function noticeChanges(db, { ledger = loadLedger(db), result = computeLandingCosts(ledger), reason = null, skipShipments = new Set(), now = new Date(), link = config.dashboardUrl } = {}) {
  const moves = takeCostMoves(db, result, { skipShipments });
  return refreshSellerboardTasks(db, { ledger, result, now, link, reason, moves });
}

/** The batches a card is about: change cards list them, older cards were one batch. */
export const cardItems = (payload) => payload?.items || (payload?.shipment ? [{ shipment: payload.shipment, product: payload.product, date: payload.date, units: payload.units, cost: payload.cost, closed: payload.state !== 'add' }] : []);

/**
 * Records that Sellerboard now holds a batch. `values` are the figures typed in:
 * the card's when answered on WhatsApp, else the batch's current ones.
 */
export function markSellerboardDone(db, { shipment, product, values = null, actor, cardId = null, now = new Date() }) {
  const row = sellerboardTask(db, shipment, product);
  if (!row) throw new Error(`${shipment} isn’t on the Sellerboard list.`);
  const v = values || row.target;
  // Done either way: if the figures typed in are out of date, the next refresh asks again.
  db.prepare('UPDATE sellerboard_batches SET state = ?, entered_date = ?, entered_units = ?, entered_cost = ?, done_at = ?, done_by = ?, card_id = NULL, wait_close = 0, updated_at = ? WHERE shipment = ? AND product = ?')
    .run('done', v.date, v.units, v.cost, now.toISOString(), actor, now.toISOString(), shipment, product);
  if (row.card_id && row.card_id !== cardId) (row.state === 'add' ? closeCard : releaseCard)(db, row.card_id, 'Y', actor);
  return { ...row, entered: v };
}

/** Leaves Sellerboard's figures as they are: not asked again until the dashboard's move again. */
export function keepSellerboardAsIs(db, { shipment, product, actor, cardId = null, now = new Date() }) {
  const row = sellerboardTask(db, shipment, product);
  if (!row || row.state !== 'update') throw new Error(`${shipment} has nothing to change in Sellerboard.`);
  db.prepare("UPDATE sellerboard_batches SET state = 'done', asked_key = ?, card_id = NULL, wait_close = 0, updated_at = ? WHERE shipment = ? AND product = ?")
    .run(figuresKey(row.target), now.toISOString(), shipment, product);
  if (row.card_id && row.card_id !== cardId) releaseCard(db, row.card_id, 'N', actor);
  return row;
}

/** Asks again once Amazon closes the shipment. A closed one just stays on the list. */
export function waitForClose(db, { shipment, product, closed = false, now = new Date() }) {
  db.prepare("UPDATE sellerboard_batches SET card_id = NULL, wait_close = ?, updated_at = ? WHERE shipment = ? AND product = ? AND state = 'update'")
    .run(closed ? 0 : 1, now.toISOString(), shipment, product);
}

/**
 * Records a batch as already in Sellerboard with the figures typed in, without
 * a card: for batches entered before this list existed. `product` is the
 * product id or its SKU; missing figures are taken as the dashboard's.
 */
export function recordEntered(db, { shipment, product, cost = null, units = null, date = null, actor, ledger = loadLedger(db), result = computeLandingCosts(ledger), now = new Date() }) {
  const r = buildFeed(ledger, result, { catalog: null }).rows.find((x) => x.shipment === shipment && (x.product === product || x.sku === product));
  if (!r) throw new Error(`${shipment} ${product} isn’t a batch Sellerboard should hold yet (see the held-back list).`);
  if (!sellerboardTask(db, r.shipment, r.product)) {
    db.prepare(`INSERT INTO sellerboard_batches (shipment, product, account, marketplace, sku, batch_date, units, cost, state, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'add', ?)`).run(r.shipment, r.product, r.account, r.marketplace, r.sku, r.startDate, Number(r.quantity), r.cost, now.toISOString());
  }
  const t = target(r);
  return markSellerboardDone(db, { shipment: r.shipment, product: r.product, values: { date: date || t.date, units: units ?? t.units, cost: cost ? Number(cost).toFixed(2) : t.cost }, actor, now });
}
