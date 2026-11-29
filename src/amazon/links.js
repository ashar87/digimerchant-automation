/**
 * What a Y or N on a WhatsApp card does. Shared by the listener (replies in
 * the self-chat) and the dashboard (the same buttons), so both behave the same.
 */
import { loadLedger, saveLedger } from '../landing/store.js';
import { getCard, recordReply } from '../notify/outbox.js';
import { markSellerboardDone, keepSellerboardAsIs, waitForClose, sellerboardTask, cardItems } from '../sellerboard/tasks.js';

const PO_IN_NAME = /\bPO-\d{1,5}\b/i;

export async function applyCardReply(db, cardId, reply, { actor, client = null } = {}) {
  const card = getCard(db, cardId);
  if (!card) throw new Error(`No card ${cardId}`);
  if (['superseded', 'no longer needed'].includes(card.reply)) return { ok: false, message: `That card is out of date (${card.reply}): see the Sellerboard page.` };
  if (card.reply) return { ok: false, message: `Already answered (${card.reply}) by ${card.replied_by}.` };
  const verb = String(reply).trim().charAt(0).toUpperCase();
  const yes = verb === 'Y';
  const p = card.payload;
  if (p?.action === 'sellerboard') return sellerboardReply(db, card, verb, actor);
  if (!['Y', 'N'].includes(verb)) return { ok: false, message: `Reply Y or N to #${cardId}.` };
  recordReply(db, cardId, yes ? 'Y' : 'N', actor);
  if (!yes) return { ok: true, message: 'Left unlinked. Link it on the Shipments page.' };

  if (p?.action !== 'link') return { ok: true, message: 'Noted.' };

  const ledger = loadLedger(db);
  const shipment = structuredClone(ledger.shipments.find((s) => s.id === p.shipment));
  if (!shipment) return { ok: false, message: `${p.shipment} is no longer on file.` };
  const order = ledger.orders.find((o) => o.po === p.po);
  if (!order) return { ok: false, message: `${p.po} is no longer on file.` };

  let linked = 0;
  for (const item of shipment.items) {
    if (!item.po && p.products.includes(item.product)) {
      item.po = p.po;
      linked++;
    }
  }
  saveLedger(db, { shipments: [shipment] }, { actor });

  // Write the PO into the shipment's name too, so Seller Central shows it.
  let renamed = null;
  if (client && !PO_IN_NAME.test(shipment.name || '')) {
    try {
      const ref = await client.findInboundShipment(shipment.marketplace, shipment.id);
      if (ref) {
        const name = `${p.po} ${shipment.name || ref.name || ''}`.trim().slice(0, 200);
        await client.updateShipmentName(shipment.marketplace, ref, name);
        shipment.name = name;
        saveLedger(db, { shipments: [shipment] }, { actor });
        renamed = name;
      }
    } catch (err) {
      return { ok: true, linked, message: `Linked ${linked} line(s) to ${p.po}, but renaming on Amazon failed: ${err.message}` };
    }
  }
  return { ok: true, linked, renamed, message: `Linked ${linked} line(s) to ${p.po}${renamed ? ` and renamed it “${renamed}” on Amazon` : ''}.` };
}

/**
 * Y: it's in Sellerboard with the card's figures. W: ask again when Amazon closes
 * the shipment. N: on an add card, still to do; on a change card, leave
 * Sellerboard as it is. Batches already ticked off on the dashboard are skipped.
 */
function sellerboardReply(db, card, verb, actor) {
  const p = card.payload;
  if (verb === 'W' && !p.wait) return { ok: false, message: `W is for a change while Amazon is still receiving: reply Y or N to #${card.id}.` };
  if (!['Y', 'N', 'W'].includes(verb)) return { ok: false, message: `Reply Y, N${p.wait ? ' or W' : ''} to #${card.id}.` };
  const open = cardItems(p).filter((i) => {
    const t = sellerboardTask(db, i.shipment, i.product);
    return t && t.state !== 'done' && (t.card_id === card.id || p.state === 'add');
  });
  recordReply(db, card.id, verb, actor);
  if (!open.length) return { ok: true, message: 'Nothing left to do on that card: see the Sellerboard page.' };
  const what = open.length === 1 ? `${open[0].shipment}` : `${open.length} batches`;
  if (p.state === 'add' && verb !== 'Y') return { ok: true, message: 'Still on the Sellerboard list.' };
  if (verb === 'Y') {
    for (const i of open) markSellerboardDone(db, { shipment: i.shipment, product: i.product, values: { date: i.date, units: i.units, cost: i.cost }, actor, cardId: card.id });
    const i = open[0];
    return { ok: true, message: open.length === 1 ? `Marked as in Sellerboard: ${i.shipment}, ${i.cost} for ${i.units} units from ${i.date}.` : `Marked ${what} as in Sellerboard with the card’s figures.` };
  }
  if (verb === 'N') {
    for (const i of open) keepSellerboardAsIs(db, { shipment: i.shipment, product: i.product, actor, cardId: card.id });
    return { ok: true, message: `Sellerboard left as it is for ${what}. You’ll be asked again only if the figures move again.` };
  }
  for (const i of open) waitForClose(db, { shipment: i.shipment, product: i.product, closed: i.closed });
  const closed = open.filter((i) => i.closed).length;
  return { ok: true, message: `Waiting: you’ll be asked again when Amazon closes ${open.length - closed === 1 ? 'the shipment' : 'each shipment'}.${closed ? ` ${closed} already closed stay on the Sellerboard page’s To update list.` : ''}` };
}
