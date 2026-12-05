/**
 * What a Y or N on a WhatsApp card does. Shared by the listener (replies in
 * the self-chat) and the dashboard (the same buttons), so both behave the same.
 */
import { loadLedger, saveLedger } from '../landing/store.js';
import { awaitingReply, getCard, recordReply } from '../notify/outbox.js';
import { markSellerboardDone, keepSellerboardAsIs, waitForClose, sellerboardTask, cardItems } from '../sellerboard/tasks.js';

const GONE = new Set(['CANCELLED', 'DELETED']);
const STALE = ['superseded', 'no longer needed', 'already linked'];

/** Why a link card no longer needs an answer (linked by hand, cancelled, removed), or null if it still does. */
function staleLink(ledger, p) {
  const s = ledger.shipments.find((x) => x.id === p.shipment);
  if (!s || GONE.has(s.status)) return 'no longer needed';
  return s.items.some((i) => !i.po && p.products.includes(i.product)) ? null : 'already linked';
}

/**
 * Closes link questions that no longer need an answer, so they leave the Inbox:
 * the shipment was linked on its own page, cancelled on Amazon, or removed.
 */
export function retireLinkCards(db, { actor = 'dashboard', ledger = loadLedger(db) } = {}) {
  const closed = [];
  for (const card of awaitingReply(db).filter((c) => c.payload?.action === 'link')) {
    const why = staleLink(ledger, card.payload);
    if (!why) continue;
    recordReply(db, card.id, why, actor);
    closed.push(card.id);
  }
  return closed;
}

export async function applyCardReply(db, cardId, reply, { actor } = {}) {
  const card = getCard(db, cardId);
  if (!card) throw new Error(`No card ${cardId}`);
  const p = card.payload;
  if (STALE.includes(card.reply)) return { ok: false, message: `That card is out of date (${card.reply}): see the ${p?.action === 'link' ? 'Shipments' : 'Sellerboard'} page.` };
  if (card.reply) return { ok: false, message: `Already answered (${card.reply}) by ${card.replied_by}.` };
  const verb = String(reply).trim().charAt(0).toUpperCase();
  const yes = verb === 'Y';
  if (p?.action === 'sellerboard') return sellerboardReply(db, card, verb, actor);
  if (!['Y', 'N'].includes(verb)) return { ok: false, message: `Reply Y or N to #${cardId}.` };

  const ledger = loadLedger(db);
  // Linked by hand, or cancelled, since the question was asked: nothing left to do.
  const stale = yes && p?.action === 'link' ? staleLink(ledger, p) : null;
  if (stale) {
    recordReply(db, cardId, stale, actor);
    const s = ledger.shipments.find((x) => x.id === p.shipment);
    const pos = [...new Set((s?.items || []).filter((i) => p.products.includes(i.product)).map((i) => i.po).filter(Boolean))];
    return { ok: true, linked: 0, message: stale === 'already linked' ? `${p.shipment} is already linked to ${pos.join(' and ')}: nothing to do.` : `${p.shipment} is ${s ? 'cancelled' : 'no longer on file'}: nothing to link.` };
  }
  recordReply(db, cardId, yes ? 'Y' : 'N', actor);
  if (!yes) return { ok: true, message: 'Left unlinked. Link it on the Shipments page.' };

  if (p?.action !== 'link') return { ok: true, message: 'Noted.' };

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
  return { ok: true, linked, message: `Linked ${linked} line(s) to ${p.po}.` };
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
