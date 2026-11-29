/**
 * The few Trello calls the task sync needs, with an API key and token
 * (trello.com/power-ups/admin). Off unless TRELLO_API_KEY, TRELLO_TOKEN and
 * TRELLO_BOARD_ID are set. The server only ever calls out to Trello; nothing
 * of ours is opened to the internet.
 */
const API = 'https://api.trello.com/1';

export function trelloConfigured(cfg = {}) {
  return Boolean(cfg.key && cfg.token && cfg.boardId);
}

export function createTrello({ key, token, boardId, fetch = globalThis.fetch }) {
  async function call(method, path, params = {}) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v === null ? '' : String(v));
    // The key and token go in a header, so they never appear in a logged URL.
    const res = await fetch(url, { method, headers: { Accept: 'application/json', Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` } });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Trello ${method} ${url.pathname} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  // The address bar's short id works for reading a board, but making a list or
  // label on it needs the board's full id.
  let fullId = null;
  const idBoard = async () => (fullId ??= (await call('GET', `/boards/${boardId}`, { fields: 'id' }))?.id || boardId);

  return {
    boardId,
    board: () => call('GET', `/boards/${boardId}`, { fields: 'id,name,url' }),
    lists: () => call('GET', `/boards/${boardId}/lists`, { filter: 'open', fields: 'id,name,pos' }),
    createList: async (name, pos = 'bottom') => call('POST', '/lists', { name, idBoard: await idBoard(), pos }),
    renameList: (id, name) => call('PUT', `/lists/${id}`, { name }),
    labels: () => call('GET', `/boards/${boardId}/labels`, { fields: 'id,name,color', limit: 100 }),
    createLabel: async (name, color) => call('POST', '/labels', { name, color, idBoard: await idBoard() }),
    /** Open cards on the board. */
    cards: () => call('GET', `/boards/${boardId}/cards/open`, { fields: 'id,name,desc,idList,idLabels,due,closed,shortUrl' }),
    /** One card, archived or not; null once it's deleted. */
    card: (id) => call('GET', `/cards/${id}`, { fields: 'id,name,desc,idList,idLabels,due,closed,shortUrl' }),
    createCard: (fields) => call('POST', '/cards', { ...fields, idLabels: fields.idLabels?.join(','), pos: 'top' }),
    updateCard: (id, fields) => call('PUT', `/cards/${id}`, { ...fields, idLabels: fields.idLabels?.join(',') }),
    /** Comments, moves and new cards after a date (oldest first). */
    async actions(since = null) {
      const out = await call('GET', `/boards/${boardId}/actions`, { filter: 'commentCard,createCard,updateCard', since: since || undefined, limit: 1000, memberCreator_fields: 'fullName,username' });
      return (out || []).reverse();
    },
  };
}
