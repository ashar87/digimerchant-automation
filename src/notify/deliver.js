/**
 * Sends the dashboard's queued cards (Amazon sync, courier bills, cost changes)
 * to the WhatsApp self-chat. Run by the listener, which owns the WhatsApp session.
 *
 * Cards that need an answer go one by one, each with a number to answer by
 * ("Y #12"); the rest of a round are combined into one digest, so a morning
 * with ten updates is one message, not ten.
 */
import { unsent, markSent } from './outbox.js';

/** The card with its answer line: "Reply Y #12 or N #12", replacing the generic one. */
export function withAnswerLine(card) {
  const lines = card.text.split('\n').filter((l) => !/^reply y\b/i.test(l.trim()));
  const p = card.payload;
  if (p?.action === 'sellerboard' && p.state === 'update') {
    const wait = p.wait ? `, *W #${card.id}* to wait until Amazon closes the shipment,` : '';
    return [...lines, `Reply *Y #${card.id}* once it’s changed in Sellerboard${wait} or *N #${card.id}* to leave Sellerboard as it is.`].join('\n');
  }
  if (p?.action === 'sellerboard') return [...lines, `Reply *Y #${card.id}* once it’s in Sellerboard, or tick it on the dashboard.`].join('\n');
  return [...lines, `Reply *Y #${card.id}* or *N #${card.id}*, or answer this message with Y or N.`].join('\n');
}

/**
 * Sends what's queued. `send(text)` resolves to { key } once sent, or null when
 * nothing was sent (dry run): the cards then stay queued. Returns the number sent.
 */
export async function deliverOutbox(db, send, { limit = 20 } = {}) {
  // Answered on the dashboard before the listener got to it: nothing left to say.
  const all = unsent(db, limit);
  for (const c of all.filter((x) => x.reply)) markSent(db, c.id, null);
  const cards = all.filter((x) => !x.reply);
  if (!cards.length) return 0;
  let sent = 0;

  const notes = cards.filter((c) => !c.needs_reply);
  if (notes.length) {
    const text = notes.length === 1 ? notes[0].text : [`🗒️ ${notes.length} updates from the dashboard`, ...notes.map((c) => c.text)].join('\n\n');
    const out = await send(text);
    if (out === null) return 0;
    for (const c of notes) markSent(db, c.id, out?.key ?? null);
    sent += notes.length;
  }
  for (const c of cards.filter((x) => x.needs_reply)) {
    const out = await send(withAnswerLine(c));
    if (out === null) return sent;
    markSent(db, c.id, out?.key ?? null);
    sent++;
  }
  return sent;
}

/** "Y #12", "n#12", "#12 yes", "W #12" (wait) → { id: 12, verb: 'Y' }; anything else → null. */
export function parseCardAnswer(body) {
  const m = String(body).trim().match(/^(?:(y|yes|n|no|w|wait)\s*#(\d+)|#(\d+)\s*(y|yes|n|no|w|wait))$/i);
  if (!m) return null;
  const verb = (m[1] || m[4]).charAt(0).toUpperCase();
  return { id: Number(m[2] || m[3]), verb };
}
