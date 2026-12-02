/**
 * What counts as a significant change in ranking, and the WhatsApp message that
 * says so. Places near the top matter most, so the bar rises with the place:
 *
 *   a move of 3 places or more, and at least half of the better of the two places
 *     1 → 4 yes · 8 → 10 no · 10 → 15 yes · 40 → 50 no · 40 → 60 yes
 *   or 10 places or more across the edge of page 1, either way.
 *
 * Each check is compared with the one last reported, not with yesterday's, so a
 * slow slide is reported once it adds up and daily wobble never is. A product
 * that isn't in the results read counts as one place below the last of them (and
 * never as better than the bottom of page 1, however few results there were).
 */
const MIN_MOVE = 3;
const MIN_MOVE_OVER_PAGE_1 = 10;

const FULL_PAGE = 48;
const place = (c) => (c.outcome === 'found' ? c.rank : Math.max(c.searched || 0, FULL_PAGE) + 1);
const onPage1 = (c) => c.outcome === 'found' && c.page === 1;

/** How far it moved: positive = down the results (worse), negative = up. */
export const move = (from, to) => place(to) - place(from);

export function isSignificant(from, to) {
  if (!from || from.outcome === 'failed' || to.outcome === 'failed') return false;
  if (from.asin !== to.asin) return false; // a different listing: start again from here
  if (from.outcome === 'not_found' && to.outcome === 'not_found') return false;
  const places = Math.abs(move(from, to));
  if (places >= MIN_MOVE && places >= Math.min(place(from), place(to)) / 2) return true;
  return onPage1(from) !== onPage1(to) && places >= MIN_MOVE_OVER_PAGE_1;
}

/** "#3", "#57 on page 2", "not in the first 144" */
export function placeText(c) {
  if (c.outcome === 'found') return `#${c.rank}${c.page > 1 ? ` on page ${c.page}` : ''}`;
  return c.searched ? `not in the first ${c.searched}` : 'not in the results';
}

const MAX_LINES = 20;
const FLAG = { UK: '🇬🇧 UK', DE: '🇩🇪 Germany', US: '🇺🇸 US' };

/** One message for a whole run. changes: [{ keyword, from, to }]. Drops first, biggest first. */
export function changesCard(changes, { link = null } = {}) {
  const down = changes.filter((c) => move(c.from, c.to) > 0).length;
  const up = changes.length - down;
  const head = [down && `${down} down`, up && `${up} up`].filter(Boolean).join(', ');
  const lines = [`${down ? '📉' : '📈'} Amazon rankings: ${head}`];
  const sorted = [...changes].sort((a, b) => move(b.from, b.to) - move(a.from, a.to));
  const shown = new Set(sorted.slice(0, MAX_LINES));
  for (const market of ['UK', 'DE', 'US']) {
    const here = sorted.filter((c) => shown.has(c) && c.keyword.marketplace === market);
    if (!here.length) continue;
    lines.push('', `*${FLAG[market]}*`);
    for (const c of here) lines.push(`${move(c.from, c.to) > 0 ? '▼' : '▲'} ${c.keyword.code} “${c.keyword.keyword}”: ${placeText(c.from)} → ${placeText(c.to)}`);
  }
  if (changes.length > MAX_LINES) lines.push('', `and ${changes.length - MAX_LINES} more on the Rankings page.`);
  if (link) lines.push('', link);
  return lines.join('\n');
}
