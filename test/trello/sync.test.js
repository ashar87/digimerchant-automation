// The task board and a Trello board kept in step, against a fake Trello. Made-up tasks only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLandingDb } from '../../src/landing/store.js';
import { saveTask, getTask, deleteTask, listTasks, taskHistory } from '../../src/tasks/board.js';
import { syncTrello, runTrelloSync, lastTrelloSync, trelloCardFor, titleFromName, dayOf } from '../../src/trello/sync.js';
import { inboxTaskItems } from '../../src/dashboard/views/tasks.js';

let seq = 0;
const id = () => (++seq).toString(16).padStart(24, '0');

/** A Trello board in memory, with the calls src/trello/client.js makes. */
function fakeTrello({ lists = ['To Do', 'Doing', 'Done'] } = {}) {
  const b = { lists: lists.map((name, i) => ({ id: id(), name, pos: i })), labels: [], cards: [], actions: [], calls: [] };
  const me = { fullName: 'Owner Example' };
  const act = (type, card, extra = {}, by = me) => b.actions.push({ id: id(), type, date: new Date().toISOString(), memberCreator: by, data: { card: { id: card.id, name: card.name }, ...extra } });
  const copy = (c) => structuredClone(c);
  const client = {
    boardId: 'board1',
    board: async () => ({ id: 'board1', name: 'Tasks', url: 'https://trello.com/b/board1/tasks' }),
    lists: async () => b.lists.map(copy),
    createList: async (name) => (b.lists.push({ id: id(), name, pos: b.lists.length }), copy(b.lists.at(-1))),
    renameList: async (lid, name) => {
      const l = b.lists.find((x) => x.id === lid);
      l.name = name;
      return copy(l);
    },
    labels: async () => b.labels.map(copy),
    createLabel: async (name, color) => (b.labels.push({ id: id(), name, color }), copy(b.labels.at(-1))),
    cards: async () => b.cards.filter((c) => !c.closed).map(copy),
    card: async (cid) => copy(b.cards.find((c) => c.id === cid) || null),
    createCard: async (f) => {
      b.calls.push(['create', f.name]);
      const c = { id: id(), name: f.name, desc: f.desc || '', idList: f.idList, idLabels: f.idLabels || [], due: f.due || null, closed: false, shortUrl: `https://trello.com/c/${seq}` };
      b.cards.push(c);
      act('createCard', c);
      return copy(c);
    },
    updateCard: async (cid, f) => {
      b.calls.push(['update', cid, Object.keys(f).sort().join(',')]);
      const c = b.cards.find((x) => x.id === cid);
      Object.assign(c, f);
      act('updateCard', c);
      return copy(c);
    },
    actions: async (since) => b.actions.filter((a) => !since || a.date >= since).map(copy),
  };
  const list = (name) => b.lists.find((l) => l.name === name).id;
  const partner = { fullName: 'Partner Example' };
  // What Partner does on Trello.
  const by = {
    move: (cid, name) => {
      const c = b.cards.find((x) => x.id === cid);
      c.idList = list(name);
      act('updateCard', c, { listAfter: { name } }, partner);
    },
    archive: (cid) => {
      const c = b.cards.find((x) => x.id === cid);
      c.closed = true;
      act('updateCard', c, {}, partner);
    },
    rename: (cid, name) => {
      const c = b.cards.find((x) => x.id === cid);
      c.name = name;
      act('updateCard', c, {}, partner);
    },
    comment: (cid, text) => act('commentCard', b.cards.find((x) => x.id === cid), { text }, partner),
    add: (name, listName = 'New', fields = {}) => {
      const c = { id: id(), name, desc: '', idList: list(listName), idLabels: [], due: null, closed: false, shortUrl: `https://trello.com/c/${seq}`, ...fields };
      b.cards.push(c);
      act('createCard', c, {}, partner);
      return c;
    },
    remove: (cid) => {
      b.cards = b.cards.filter((x) => x.id !== cid);
    },
  };
  return { client, b, list, by };
}

const task = (ref, extra = {}) => ({ ref, title: `Task ${ref}`, status: 'new', assignee: 'Partner', source: 'manual', ...extra });
const cardOf = (b, ref) => b.cards.find((c) => c.name.startsWith(`${ref} ·`));

test('names and dates read off a card', () => {
  assert.equal(titleFromName('A12 · Ring the courier'), 'Ring the courier');
  assert.equal(titleFromName('Ring the courier'), 'Ring the courier');
  assert.equal(dayOf('2026-12-01T12:00:00.000Z'), '2026-12-01');
  assert.equal(dayOf(null), null);
});

test('sets up the lists and labels, then copies the board across', async () => {
  const db = openLandingDb(':memory:');
  saveTask(db, task('A1', { priority: 'high', due: '2026-12-05', notes: 'Check the carton count' }), { actor: 'Owner' });
  saveTask(db, task('A2', { status: 'in_progress', source: 'whatsapp', sourceChat: 'Partner (partner)', sourceQuote: 'can you chase the invoice' }), { actor: 'Owner' });
  saveTask(db, task('A3', { status: 'done' }), { actor: 'Owner' });
  const { client, b, list } = fakeTrello();

  const counts = await syncTrello(db, client, { link: 'https://dash.example' });
  assert.deepEqual(b.lists.map((l) => l.name), ['New', 'In progress', 'Done']);
  assert.deepEqual(b.labels.map((l) => l.name).sort(), ['High priority', 'Low priority', 'Medium priority', 'Owner', 'Partner']);
  assert.equal(counts.created, 3);

  const a1 = cardOf(b, 'A1');
  assert.equal(a1.name, 'A1 · Task A1');
  assert.equal(a1.idList, list('New'));
  assert.equal(a1.due, '2026-12-05T12:00:00.000Z');
  assert.match(a1.desc, /^\*\*For Partner · High priority\*\*\n\nCheck the carton count\n\n---\n/);
  assert.match(a1.desc, /\[A1 on the dashboard\]\(https:\/\/dash\.example\/tasks\/A1\)/);
  assert.equal(a1.idLabels.length, 2);
  assert.equal(cardOf(b, 'A2').idList, list('In progress'));
  assert.match(cardOf(b, 'A2').desc, /From WhatsApp \(Partner \(partner\)\):\n> can you chase the invoice/);
  assert.equal(cardOf(b, 'A3').idList, list('Done'));
  assert.equal(trelloCardFor(db, 'A1').url, a1.shortUrl);

  // Nothing changed: nothing written.
  b.calls.length = 0;
  const again = await syncTrello(db, client, { link: 'https://dash.example' });
  assert.deepEqual(b.calls, []);
  assert.equal(again.created + again.updated, 0);
});

test("Partner's moves, archives, renames and comments come back to the board", async () => {
  const db = openLandingDb(':memory:');
  for (const r of ['A1', 'A2', 'A3']) saveTask(db, task(r), { actor: 'Owner' });
  const { client, b, by } = fakeTrello();
  await syncTrello(db, client);

  by.move(cardOf(b, 'A1').id, 'In progress');
  by.archive(cardOf(b, 'A2').id);
  by.rename(cardOf(b, 'A3').id, 'Book the pallet');
  by.comment(cardOf(b, 'A1').id, 'Asked them,\nwaiting to hear');
  const counts = await syncTrello(db, client);

  assert.equal(getTask(db, 'A1').status, 'in_progress');
  assert.match(getTask(db, 'A1').notes, /^\[\d+ \w+, \d\d:\d\d, Partner Example on Trello\] Asked them, waiting to hear$/);
  assert.equal(taskHistory(db, 'A1').at(-2).actor, 'Partner Example on Trello');
  assert.equal(getTask(db, 'A2').status, 'done');
  assert.match(getTask(db, 'A2').notes, /Archived the card\./);
  assert.equal(getTask(db, 'A3').title, 'Book the pallet');
  assert.equal(counts.comments, 1);
  // The card gets its ref back; the archived card stays archived; the comment isn't copied into the description.
  assert.equal(cardOf(b, 'A3').name, 'A3 · Book the pallet');
  assert.equal(b.cards.find((c) => c.name.startsWith('A2')).closed, true);
  assert.doesNotMatch(cardOf(b, 'A1').desc, /Asked them/);

  // The same comment isn't added twice.
  await syncTrello(db, client);
  assert.equal(getTask(db, 'A1').notes.split('\n').length, 1);
});

test('a change on the dashboard wins over the same change on Trello', async () => {
  const db = openLandingDb(':memory:');
  saveTask(db, task('A1'), { actor: 'Owner' });
  const { client, b, list, by } = fakeTrello();
  await syncTrello(db, client);
  by.move(cardOf(b, 'A1').id, 'In progress');
  saveTask(db, { ...getTask(db, 'A1'), status: 'done' }, { actor: 'Owner' });
  await syncTrello(db, client);
  assert.equal(getTask(db, 'A1').status, 'done');
  assert.equal(cardOf(b, 'A1').idList, list('Done'));

  // Reopened here: an archived card comes back.
  by.archive(cardOf(b, 'A1').id);
  await syncTrello(db, client);
  saveTask(db, { ...getTask(db, 'A1'), status: 'new' }, { actor: 'Owner' });
  await syncTrello(db, client);
  const card = cardOf(b, 'A1');
  assert.equal(card.closed, false);
  assert.equal(card.idList, list('New'));
});

test('a card Partner adds becomes a task, and a card in a list of his own is left there', async () => {
  const db = openLandingDb(':memory:');
  saveTask(db, task('A7'), { actor: 'Owner' });
  const { client, b, list, by } = fakeTrello({ lists: ['To Do', 'Doing', 'Done', 'Waiting on supplier'] });
  await syncTrello(db, client);

  const added = by.add('Order more gold leaf', 'In progress', { desc: 'The 25-sheet one', due: '2026-12-10T17:00:00.000Z' });
  by.move(cardOf(b, 'A7').id, 'Waiting on supplier');
  const counts = await syncTrello(db, client);
  assert.equal(counts.added, 1);
  const t = listTasks(db).find((x) => x.source === 'trello');
  assert.equal(t.ref, 'A8');
  assert.deepEqual([t.title, t.status, t.assignee, t.due, t.notes, t.createdBy], ['Order more gold leaf', 'in_progress', 'Partner', '2026-12-10', 'The 25-sheet one', 'Partner Example on Trello']);
  const card = b.cards.find((c) => c.id === added.id);
  assert.equal(card.name, 'A8 · Order more gold leaf');
  assert.match(card.desc, /^\*\*For Partner\*\*\n\nThe 25-sheet one/);

  assert.equal(getTask(db, 'A7').status, 'new');
  assert.equal(cardOf(b, 'A7').idList, list('Waiting on supplier'));
  b.calls.length = 0;
  await syncTrello(db, client);
  assert.deepEqual(b.calls, []);
  // Until its status is changed here.
  saveTask(db, { ...getTask(db, 'A7'), status: 'in_progress' }, { actor: 'Owner' });
  await syncTrello(db, client);
  assert.equal(cardOf(b, 'A7').idList, list('In progress'));
});

test('deleted or long-done tasks come off Trello; a card deleted on Trello is made again', async () => {
  const db = openLandingDb(':memory:');
  for (const r of ['A1', 'A2', 'A3']) saveTask(db, task(r), { actor: 'Owner' });
  const { client, b, by } = fakeTrello();
  await syncTrello(db, client);

  deleteTask(db, 'A1', { actor: 'Owner' });
  saveTask(db, { ...getTask(db, 'A2'), status: 'done', doneAt: '2026-01-01T00:00:00.000Z' }, { actor: 'Owner' });
  db.prepare("UPDATE tasks SET done_at = '2026-01-01T00:00:00.000Z' WHERE ref = 'A2'").run();
  const a3 = cardOf(b, 'A3').id;
  by.remove(a3);
  const counts = await syncTrello(db, client);

  assert.equal(counts.archived, 2);
  assert.equal(b.cards.find((c) => c.name.startsWith('A1')).closed, true);
  assert.equal(b.cards.find((c) => c.name.startsWith('A2')).closed, true);
  assert.equal(trelloCardFor(db, 'A1'), null);
  assert.equal(counts.created, 1);
  assert.notEqual(cardOf(b, 'A3').id, a3);
});

test('a failing copy is kept, and only reaches the Inbox once it has failed for a while', async () => {
  const db = openLandingDb(':memory:');
  const { client } = fakeTrello();
  client.board = async () => null;
  assert.equal(await runTrelloSync(db, client), null);
  const s = lastTrelloSync(db);
  assert.equal(s.ok, false);
  assert.match(s.error, /board board1 not found/);
  assert.equal(inboxTaskItems(db).some((i) => /Trello/.test(i.title)), false);
  db.prepare("UPDATE settings SET value = json_set(value, '$.since', '2026-01-01T00:00:00.000Z') WHERE key = 'trello_sync'").run();
  assert.match(inboxTaskItems(db).find((i) => /Trello/.test(i.title)).title, /Tasks aren't reaching Trello/);
});
