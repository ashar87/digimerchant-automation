/**
 * Which batches' landing costs have moved since they were last looked at: a
 * payment, a courier bill replacing an estimate, a count arriving, a corrected
 * rate. A move counts when Sellerboard would show it, at 2 decimals; the card
 * that reports it (with what to do in Sellerboard) is put together in
 * sellerboard/tasks.js, so one save sends one message.
 */
import { D } from '../landing/money.js';

const cents = (v) => D(v).toFixed(2);

/**
 * Compares every batch with its snapshot, then moves the snapshots on. The
 * first time a batch is seen it is recorded silently. Batches on
 * `skipShipments` are recorded without being reported (their move is
 * explained elsewhere, such as the shipment-closed card).
 * Returns [{ batch, before, after }], before and after being 4dp Decimals.
 */
export function takeCostMoves(db, result, { skipShipments = new Set() } = {}) {
  const get = db.prepare('SELECT landing FROM batch_snapshots WHERE shipment = ? AND product = ?');
  const put = db.prepare('INSERT INTO batch_snapshots (shipment, product, landing, status, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(shipment, product) DO UPDATE SET landing = excluded.landing, status = excluded.status, at = excluded.at');
  const at = new Date().toISOString();
  const moves = [];

  db.transaction(() => {
    for (const b of result.batches) {
      if (b.landingCost === null) continue;
      const snap = get.get(b.shipment, b.product);
      const before = snap?.landing ? D(snap.landing) : null;
      if (before && before.gt(0) && !skipShipments.has(b.shipment) && cents(before) !== cents(b.landingCost)) {
        moves.push({ batch: b, before, after: b.landingCost });
      }
      put.run(b.shipment, b.product, b.landingCost.toString(), b.status, at);
    }
  })();
  return moves;
}
