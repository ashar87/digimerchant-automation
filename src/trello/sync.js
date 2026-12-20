/**
 * The task board copied to a Trello board, so the partner can see and work the tasks
 * without the dashboard. Runs every minute from the dashboard process.
 *
 * What's on Trello: every task on the board (approved from WhatsApp or added on
 * the dashboard), one card each, named "A12 · title", in New / In progress /
 * Done, with a label for the priority and one for who it's for. Done tasks come
 * off (archived) after DONE_DAYS, as they do on the board.
 *
 * Both ways, field by field. For each card we keep what was last written to it
 * (`sent`) and what Trello then held (`got`). A field Trello holds differently
 * from `got`, while the task here still matches `sent`, was changed on Trello and
 * is copied into the task; otherwise the dashboard's value is written to the card.
 * So if both sides change the same thing in the same minute, the dashboard wins.
 *  - moving a card between lists changes the task's status
 *  - archiving a card marks the task done
 *  - renaming a card or changing its due date changes the task's
 *  - a comment is added to the task's notes, with who wrote it
 *  - a new card becomes a new task (next ref; the card is renamed "A13 · …")
 * The description, priority and who it's for stay the dashboard's.
 */
import { config } from '../config.js';
import { PEOPLE, PRIORITIES, DONE_DAYS, listTasks, getTask, saveTask, nextTaskRef } from '../tasks/board.js';
import { team } from '../team.js';

export const LISTS = [
  { status: 'new', name: 'New', was: ['to do', 'todo', 'to-do'] },
  { status: 'in_progress', name: 'In progress', was: ['doing', 'in progress'] },
  { status: 'done', name: 'Done', was: ['done'] },
];
const PRIORITY_COLOURS = { high: 'red', medium: 'yellow', low: 'green' };
const PERSON_COLOURS = { [team.owner]: 'blue', [team.partner]: 'purple' };
const LABELS = [
  ...PRIORITIES.map((p) => ({ key: p, name: `${p[0].toUpperCase()}${p.slice(1)} priority`, color: PRIORITY_COLOURS[p] || 'sky' })),
  ...PEOPLE.map((p) => ({ key: p, name: p, color: PERSON_COLOURS[p] || 'sky' })),
];
// Cards made on Trello with no one we know as their creator are for the partner: the board is theirs.
const DEFAULT_ASSIGNEE = team.partner;

/* ---------- settings kept without an audit entry each minute ---------- */

const readJson = (db, key) => {
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  try {
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
};
const writeJson = (db, key, value) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

/** { at, ok, error, counts, boardUrl } from the last run, or null before the first. */
export const lastTrelloSync = (db) => readJson(db, 'trello_sync');

/* ---------- the card a task should be ---------- */

const REF_PREFIX = /^\s*[A-Z]\d{1,2}\s*[·:\-–—|]\s*/;
export const cardName = (t) => `${t.ref} · ${t.title}`;
/** "A12 · Ring the courier" → "Ring the courier"; also takes a name with no ref. */
export const titleFromName = (name) => String(name || '').replace(REF_PREFIX, '').trim();
const refInName = (name) => /^\s*([A-Z]\d{1,2})\s*[·:\-–—|]/.exec(String(name || ''))?.[1] || null;

/** A note line copied from a Trello comment; kept out of the card's description (it's already a comment there). */
const COMMENT_LINE = /^\[[^\]\n]* on Trello\] /;

const dueFor = (date) => (date ? `${date}T12:00:00.000Z` : null);
/** A Trello due date as the day it falls on here. */
export function dayOf(due, tz = config.timezone) {
  if (!due) return null;
  const d = new Date(due);
  return Number.isNaN(d.getTime()) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
}

function description(t, link) {
  const facts = [t.assignee ? `For ${t.assignee}` : null, t.priority ? `${t.priority[0].toUpperCase()}${t.priority.slice(1)} priority` : null, t.po ? `PO ${t.po}` : null].filter(Boolean);
  const notes = String(t.notes || '')
    .split('\n')
    .filter((l) => !COMMENT_LINE.test(l))
    .join('\n')
    .trim();
  const parts = [];
  if (facts.length) parts.push(`**${facts.join(' · ')}**`);
  if (notes) parts.push(notes);
  if (t.sourceQuote) parts.push(`From WhatsApp${t.sourceChat ? ` (${t.sourceChat})` : ''}:\n> ${String(t.sourceQuote).replace(/\n/g, '\n> ')}`);
  parts.push(
    `---\nMove this card to change the task's status; add a comment to add a note. Changes here reach the Digi Merchant task board within a minute. The text above comes from the board, so it's replaced if edited here.${link ? `\n[${t.ref} on the dashboard](${link.replace(/\/$/, '')}/tasks/${encodeURIComponent(t.ref)})` : ''}`
  );
  return parts.join('\n\n').slice(0, 16000);
}

function listFor(setup, status) {
  return setup.lists[status];
}

const sameSet = (a = [], b = []) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** What the card for `t` should hold. `card` (as Trello has it now) keeps labels and lists that aren't ours. */
export function desiredCard(t, setup, { card = null, pushed = null, link = config.dashboardUrl } = {}) {
  const ours = new Set(Object.values(setup.labels));
  const foreign = (card?.idLabels || []).filter((id) => !ours.has(id));
  const labels = [t.priority && setup.labels[t.priority], t.assignee && setup.labels[t.assignee]].filter(Boolean);
  // A card put in a list of the partner's own stays there until the status is changed here.
  const ourLists = new Set(Object.values(setup.lists));
  const keepList = card && !ourLists.has(card.idList) && pushed && pushed.status === t.status;
  return {
    name: cardName(t),
    desc: description(t, link),
    due: dueFor(t.due),
    idList: keepList ? card.idList : listFor(setup, t.status),
    idLabels: [...foreign, ...labels],
    closed: t.status === 'done' ? Boolean(card?.closed) : false,
  };
}

const snapshot = (c) => ({ name: c.name, desc: c.desc ?? '', due: c.due ?? null, idList: c.idList, idLabels: [...(c.idLabels || [])], closed: Boolean(c.closed) });


/* ---------- lists and labels ---------- */

/** Makes sure the board has the three lists and our labels; renames Trello's To Do / Doing. */
export async function ensureBoard(db, client) {
  const saved = readJson(db, 'trello_setup') || {};
  const board = saved.boardId === client.boardId && saved.boardUrl ? { url: saved.boardUrl } : await client.board();
  if (!board) throw new Error(`Trello board ${client.boardId} not found. Check TRELLO_BOARD_ID, and that the token's account is on the board.`);

  let lists = await client.lists();
  const out = { boardId: client.boardId, boardUrl: board.url, lists: {}, labels: {} };
  for (const l of LISTS) {
    const id = saved.boardId === client.boardId ? saved.lists?.[l.status] : null;
    let list = lists.find((x) => x.id === id) || lists.find((x) => x.name.trim().toLowerCase() === l.name.toLowerCase());
    if (!list) {
      const old = lists.find((x) => l.was.includes(x.name.trim().toLowerCase()) && !Object.values(out.lists).includes(x.id));
      list = old ? await client.renameList(old.id, l.name) : await client.createList(l.name, 'bottom');
      lists = [...lists.filter((x) => x.id !== list.id), list];
    }
    out.lists[l.status] = list.id;
  }

  const labels = await client.labels();
  for (const l of LABELS) {
    const id = saved.boardId === client.boardId ? saved.labels?.[l.key] : null;
    const label = labels.find((x) => x.id === id) || labels.find((x) => (x.name || '').trim().toLowerCase() === l.name.toLowerCase()) || (await client.createLabel(l.name, l.color));
    out.labels[l.key] = label.id;
  }
  writeJson(db, 'trello_setup', out);
  return out;
}

/* ---------- reading what happened on Trello ---------- */

const personFor = (fullName) => PEOPLE.find((p) => String(fullName || '').trim().toLowerCase().split(/\s+/)[0] === p.toLowerCase()) || null;
const actorFor = (fullName) => `${fullName || 'Someone'} on Trello`;

async function newActions(db, client) {
  const cursor = readJson(db, 'trello_cursor');
  const actions = (await client.actions(cursor?.date || null)).filter((a) => !cursor || a.id > cursor.id);
  return { actions, cursor: actions.length ? { id: actions.at(-1).id, date: actions.at(-1).date } : cursor };
}

const stamp = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: config.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const commentLine = (a) => `[${stamp(a.date)}, ${a.memberCreator?.fullName || 'Someone'} on Trello] ${String(a.data?.text || '').replace(/\s+/g, ' ').trim()}`;

/** Saves a change to a task, read fresh first so nothing saved meanwhile (WhatsApp, the dashboard) is lost. */
function applyToTask(db, ref, change, { actor, action = 'edit' }) {
  const fresh = getTask(db, ref);
  if (!fresh) return null;
  const patch = typeof change === 'function' ? change(fresh) : change;
  if (!patch || !Object.keys(patch).some((k) => (patch[k] ?? null) !== (fresh[k] ?? null))) return fresh;
  return saveTask(db, { ...fresh, ...patch }, { actor, action });
}

/** The changes made on Trello to one card, as a patch for its task. */
function pulledChanges(t, card, pushed, setup) {
  const got = pushed.got;
  const sent = pushed.sent;
  const patch = {};
  const status = Object.entries(setup.lists).find(([, id]) => id === card.idList)?.[0] || null;
  const statusHere = t.status !== pushed.status;

  if (card.name !== got.name && cardName(t) === sent.name) {
    const title = titleFromName(card.name);
    if (title && title !== t.title) patch.title = title.slice(0, 300);
  }
  if ((card.due ?? null) !== got.due && dueFor(t.due) === sent.due) patch.due = dayOf(card.due);
  if (!statusHere) {
    if (card.closed && !got.closed && t.status !== 'done') patch.status = 'done';
    else if (!card.closed && got.closed && status && status !== t.status) patch.status = status;
    else if (card.idList !== got.idList && status && status !== t.status && !card.closed) patch.status = status;
  }
  return patch;
}

/* ---------- one run ---------- */

/**
 * Brings Trello and the board into step. `client` is createTrello() or a fake
 * with the same calls. Returns counts of what it did.
 */
export async function syncTrello(db, client, { now = new Date(), link = config.dashboardUrl } = {}) {
  const setup = await ensureBoard(db, client);
  const [open, { actions, cursor }] = await Promise.all([client.cards(), newActions(db, client)]);
  const cards = new Map(open.map((c) => [c.id, c]));
  const counts = { created: 0, updated: 0, archived: 0, fromTrello: 0, added: 0, comments: 0 };

  // Who last touched each card, for the task's history.
  const lastBy = new Map();
  const createdBy = new Map();
  for (const a of actions) {
    const id = a.data?.card?.id;
    if (!id) continue;
    if (a.type === 'createCard') createdBy.set(id, a.memberCreator?.fullName);
    if (a.type === 'updateCard' || a.type === 'createCard') lastBy.set(id, a.memberCreator?.fullName);
  }

  const mapRows = db.prepare('SELECT ref, card_id, url, pushed FROM trello_cards').all().map((r) => ({ ref: r.ref, cardId: r.card_id, url: r.url, pushed: JSON.parse(r.pushed) }));
  const putMap = db.prepare(
    'INSERT INTO trello_cards (ref, card_id, url, pushed, synced_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(ref) DO UPDATE SET card_id = excluded.card_id, url = excluded.url, pushed = excluded.pushed, synced_at = excluded.synced_at'
  );
  const dropMap = db.prepare('DELETE FROM trello_cards WHERE ref = ?');
  const at = now.toISOString();
  const remember = (ref, card, sent, status) => putMap.run(ref, card.id, card.shortUrl || null, JSON.stringify({ sent, got: snapshot(card), status }), at);

  const byRef = new Map();
  const refOfCard = new Map();
  const remote = new Map();

  // 1. Changes made on Trello to cards we know.
  for (const m of mapRows) {
    let card = cards.get(m.cardId);
    if (!card) card = await client.card(m.cardId); // archived, or deleted (null)
    if (!card) {
      dropMap.run(m.ref); // deleted on Trello: made again below if the task is still on the board
      continue;
    }
    byRef.set(m.ref, m);
    refOfCard.set(card.id, m.ref);
    remote.set(m.ref, card);
    const t = getTask(db, m.ref);
    if (!t) continue;
    const patch = pulledChanges(t, card, m.pushed, setup);
    if (Object.keys(patch).length) {
      const action = patch.status && Object.keys(patch).length === 1 ? 'move' : 'edit';
      if (patch.status === 'done' && card.closed) patch.notes = [t.notes, `[${stamp(at)}, ${lastBy.get(card.id) || 'Someone'} on Trello] Archived the card.`].filter(Boolean).join('\n');
      applyToTask(db, m.ref, patch, { actor: actorFor(lastBy.get(card.id)), action });
      counts.fromTrello++;
    }
  }

  // 2. Cards made on Trello become tasks (or, carrying a ref we know, are linked back to it).
  for (const card of open) {
    if (refOfCard.has(card.id)) continue;
    const named = refInName(card.name);
    const existing = named && !byRef.has(named) ? getTask(db, named) : null;
    let ref;
    if (existing) {
      ref = existing.ref;
    } else {
      const title = titleFromName(card.name);
      if (!title) continue;
      const by = createdBy.get(card.id);
      const status = Object.entries(setup.lists).find(([, id]) => id === card.idList)?.[0] || 'new';
      const priority = Object.entries(setup.labels).find(([k, id]) => PRIORITIES.includes(k) && (card.idLabels || []).includes(id))?.[0] || null;
      const forWhom = Object.entries(setup.labels).find(([k, id]) => PEOPLE.includes(k) && (card.idLabels || []).includes(id))?.[0];
      const task = saveTask(
        db,
        {
          ref: nextTaskRef(db),
          title: title.slice(0, 300),
          status,
          assignee: forWhom || personFor(by) || DEFAULT_ASSIGNEE,
          due: dayOf(card.due),
          priority,
          notes: card.desc?.trim() || null,
          source: 'trello',
          sourceChat: 'Trello',
        },
        { actor: actorFor(by) }
      );
      ref = task.ref;
      counts.added++;
    }
    // As Trello has it now; the push below writes the board's version over it.
    const m = { ref, cardId: card.id, pushed: { sent: snapshot(card), got: snapshot(card), status: getTask(db, ref).status } };
    byRef.set(ref, m);
    refOfCard.set(card.id, ref);
    remote.set(ref, card);
  }

  // 3. Comments go in the task's notes.
  for (const a of actions.filter((x) => x.type === 'commentCard')) {
    const ref = refOfCard.get(a.data?.card?.id);
    const text = String(a.data?.text || '').trim();
    if (!ref || !text) continue;
    const saved = applyToTask(db, ref, (t) => ({ notes: [t.notes, commentLine(a)].filter(Boolean).join('\n') }), { actor: actorFor(a.memberCreator?.fullName) });
    if (saved) counts.comments++;
  }

  // 4. The board onto Trello.
  const cutoff = new Date(now.getTime() - DONE_DAYS * 864e5).toISOString();
  const shown = listTasks(db).filter((t) => t.status !== 'done' || (t.doneAt || at) >= cutoff);
  const shownRefs = new Set(shown.map((t) => t.ref));
  for (const t of shown) {
    const m = byRef.get(t.ref);
    const card = remote.get(t.ref);
    const want = desiredCard(t, setup, { card, pushed: m?.pushed, link });
    if (!m || !card) {
      const made = await client.createCard({ idList: want.idList, name: want.name, desc: want.desc, due: want.due, idLabels: want.idLabels });
      remember(t.ref, made, want, t.status);
      counts.created++;
      continue;
    }
    // Written when the board's value has changed since it was last sent, or the card
    // since it was last read back (Trello may tidy what it's sent, so the two are kept apart).
    const has = snapshot(card);
    const { sent, got } = m.pushed;
    const change = {};
    for (const k of ['name', 'desc', 'due', 'idList', 'closed']) {
      if (want[k] !== has[k] && (want[k] !== sent[k] || has[k] !== got[k])) change[k] = want[k];
    }
    if (!sameSet(want.idLabels, has.idLabels) && (!sameSet(want.idLabels, sent.idLabels) || !sameSet(has.idLabels, got.idLabels))) change.idLabels = want.idLabels;
    if (Object.keys(change).length) {
      const updated = await client.updateCard(card.id, change);
      remember(t.ref, updated, want, t.status);
      counts.updated++;
    } else if (JSON.stringify(m.pushed) !== JSON.stringify({ sent: want, got: snapshot(card), status: t.status })) {
      remember(t.ref, card, want, t.status);
    }
  }

  // 5. Tasks deleted here, or done long enough ago, come off Trello.
  for (const [ref, m] of byRef) {
    if (shownRefs.has(ref)) continue;
    const card = remote.get(ref);
    if (card && !card.closed) {
      await client.updateCard(card.id, { closed: true });
      counts.archived++;
    }
    dropMap.run(ref);
  }

  if (cursor) writeJson(db, 'trello_cursor', cursor);
  return { ...counts, boardUrl: setup.boardUrl };
}

/** One run, with the outcome kept for the dashboard. Never throws; never runs twice at once. */
let running = null;
export function runTrelloSync(db, client, opts = {}) {
  running ??= (async () => {
    const at = new Date().toISOString();
    try {
      const counts = await syncTrello(db, client, opts);
      writeJson(db, 'trello_sync', { at, ok: true, counts, boardUrl: counts.boardUrl });
      return counts;
    } catch (err) {
      const prev = lastTrelloSync(db);
      writeJson(db, 'trello_sync', { at, ok: false, error: String(err.message || err).slice(0, 300), boardUrl: prev?.boardUrl || null, since: prev?.ok === false ? prev.since || prev.at : at });
      return null;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** The Trello card for a task, if it has one: { url }. */
export function trelloCardFor(db, ref) {
  const r = db.prepare('SELECT url FROM trello_cards WHERE ref = ?').get(ref);
  return r ? { url: r.url } : null;
}
