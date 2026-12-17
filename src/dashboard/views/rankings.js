/**
 * Amazon search rankings: where each product comes for each keyword it's
 * watched for, which way it's moving, and the keywords themselves.
 */
import { html, raw, select } from '../html.js';
import { HttpError, notFound } from '../errors.js';
import { text } from '../forms.js';
import { config } from '../../config.js';
import { MARKET_ORDER, listKeywords, getKeyword, addKeywords, setActive, removeKeyword, checksSince, checksFor, getCheck } from '../../ranking/keywords.js';
import { move, placeText } from '../../ranking/changes.js';
import { PAGES } from '../../ranking/run.js';
import fs from 'node:fs';
import path from 'node:path';
import { MARKETS, SHOT_NAME, shotKept } from '../../ranking/amazon.js';
import { lastSync } from './amazon.js';
import { productOptions, enc } from './common.js';
import { LINES, OTHER, lineOf } from '../../ranking/lines.js';

const DAY = 864e5;
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { timeZone: config.timezone, day: 'numeric', month: 'short' });
const dayTime = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: config.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// A failed check's picture of the Amazon page, while it's still kept.
const shotLink = (c) => (c?.shot && shotKept(c.at) ? html` <a class="small" href="/rankings/shots/${c.shot}" target="_blank" rel="noopener">See what Amazon showed</a>` : '');
const searchUrl = (k) => `https://${MARKETS[k.marketplace].host}/s?k=${enc(k.keyword)}`;

/** What a row shows: the latest good reading, the one before it, and the one a week earlier. Exported for tests. */
export function standing(checks, now = Date.now()) {
  const good = checks.filter((c) => c.outcome !== 'failed');
  const latest = good.at(-1) || null;
  return {
    latest,
    previous: good.at(-2) || null,
    weekAgo: good.filter((c) => Date.parse(c.at) <= now - 6.5 * DAY && Date.parse(c.at) >= now - 10 * DAY).at(-1) || null,
    failed: checks.at(-1)?.outcome === 'failed' ? checks.at(-1) : null,
  };
}

/**
 * One group per keyword, A to Z, with its products best place first: then the
 * ones not in the results, not checked yet, and paused. Exported for tests.
 */
export function byKeyword(rows) {
  const order = ({ k, s }) => (!k.active ? 3e6 : !s.latest ? 2e6 : s.latest.outcome === 'found' ? s.latest.rank : 1e6);
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.k.keyword)) groups.set(r.k.keyword, []);
    groups.get(r.k.keyword).push(r);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([keyword, list]) => ({ keyword, rows: list.sort((a, b) => order(a) - order(b) || a.k.code.localeCompare(b.k.code)) }));
}

function delta(from, to) {
  if (!from || !to || from.asin !== to.asin) return html`<span class="muted">–</span>`;
  if (from.outcome !== to.outcome) return to.outcome === 'found' ? html`<span class="badge ok">▲ back in</span>` : html`<span class="badge bad">▼ dropped out</span>`;
  if (from.outcome === 'not_found') return html`<span class="muted">–</span>`;
  const m = move(from, to);
  if (!m) return html`<span class="muted">same</span>`;
  return m > 0 ? html`<span class="badge bad">▼ ${m}</span>` : html`<span class="badge ok">▲ ${-m}</span>`;
}

const rankCell = (c) => (!c ? html`<span class="muted">Not checked yet</span>` : c.outcome === 'found' ? html`<b>#${c.rank}</b>` : html`<span class="muted">Not in first ${c.searched}</span>`);
const pageCell = (c) => (c?.outcome === 'found' ? `Page ${c.page}, place ${c.position}` : '');

/* ---------- charts: one line, 1st place at the top ---------- */

/** Points for a list of checks; a day that wasn't in the results breaks the line and sits on the floor. */
function plot(checks, { w, h, left = 4, right = 4, top = 5, bottom = 5, now = null, days = null }) {
  const good = checks.filter((c) => c.outcome !== 'failed');
  const worst = Math.max(10, ...good.map((c) => c.rank || 0));
  const t1 = now ?? Date.parse(good.at(-1)?.at ?? 0);
  const t0 = days ? t1 - days * DAY : Date.parse(good[0]?.at ?? 0);
  const x = (c) => left + ((Date.parse(c.at) - t0) / Math.max(1, t1 - t0)) * (w - left - right);
  const y = (rank) => top + ((rank - 1) / (worst - 1)) * (h - top - bottom);
  let path = '';
  let pen = 'M';
  for (const c of good) {
    if (c.outcome !== 'found') pen = 'M';
    else {
      path += `${pen}${x(c).toFixed(1)} ${y(c.rank).toFixed(1)}`;
      pen = 'L';
    }
  }
  return { good, worst, x, y, path };
}

function sparkline(checks, now) {
  const recent = checks.filter((c) => Date.parse(c.at) >= now - 30 * DAY);
  const p = plot(recent, { w: 110, h: 28, now, days: 30 });
  const last = p.good.at(-1);
  if (p.good.filter((c) => c.outcome === 'found').length < 2) return '';
  return raw(`<svg width="110" height="28" viewBox="0 0 110 28" role="img" aria-label="Last 30 days, 1st place at the top"><path d="${p.path}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${last.outcome === 'found' ? `<circle cx="${p.x(last).toFixed(1)}" cy="${p.y(last.rank).toFixed(1)}" r="3" fill="var(--accent)"/>` : ''}</svg>`);
}

function historyChart(checks) {
  const w = 720;
  const h = 240;
  const box = { w, h, left: 40, right: 16, top: 14, bottom: 40 };
  const p = plot(checks, box);
  if (p.good.filter((c) => c.outcome === 'found').length < 2) return html`<p class="muted small">The chart appears after the second check.</p>`;
  const ticks = [...new Set([1, ...[0.25, 0.5, 0.75, 1].map((f) => Math.round(1 + f * (p.worst - 1)))])];
  const floor = h - box.bottom + 12;
  const label = (c) => `${dayTime(c.at)}: ${placeText(c)}`;
  // Every value is a number or a date of ours; nothing typed by a person goes in here.
  return raw(`<svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:${w}px;height:auto;display:block" role="img" aria-label="Place in the results over time, 1st at the top">
${ticks.map((t) => `<line x1="${box.left}" x2="${w - box.right}" y1="${p.y(t).toFixed(1)}" y2="${p.y(t).toFixed(1)}" stroke="var(--line)"/><text x="${box.left - 8}" y="${(p.y(t) + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="var(--muted)">#${t}</text>`).join('')}
<path d="${p.path}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
${p.good.map((c) => {
    const cx = p.x(c).toFixed(1);
    const cy = (c.outcome === 'found' ? p.y(c.rank) : floor).toFixed(1);
    const mark = c.outcome === 'found' ? `<circle cx="${cx}" cy="${cy}" r="4" fill="var(--accent)" stroke="var(--card)" stroke-width="2"/>` : `<text x="${cx}" y="${cy}" text-anchor="middle" font-size="12" fill="var(--bad)">✗</text>`;
    return `<g><title>${label(c)}</title><circle cx="${cx}" cy="${cy}" r="12" fill="transparent"/>${mark}</g>`;
  }).join('')}
<text x="${box.left}" y="${h - 6}" font-size="12" fill="var(--muted)">${day(p.good[0].at)}</text><text x="${w - box.right}" y="${h - 6}" text-anchor="end" font-size="12" fill="var(--muted)">${day(p.good.at(-1).at)}</text></svg>`);
}

/* ---------- pages ---------- */

const href = (line, mkt) => {
  const q = new URLSearchParams();
  if (line) q.set('line', line);
  if (mkt) q.set('mkt', mkt);
  const s = q.toString();
  return s ? `/rankings?${s}` : '/rankings';
};
const lineLink = (code) => href(lineOf(code).id);

/** A product's best place today across its keywords, for the overview. `rows`: { k, s } for one product in one marketplace. Exported for tests. */
export function bestPlace(rows) {
  const live = rows.filter((r) => r.k.active);
  const found = live.filter((r) => r.s.latest?.outcome === 'found').sort((a, b) => a.s.latest.rank - b.s.latest.rank);
  return found[0] || live.find((r) => r.s.latest) || live[0] || rows[0] || null;
}

const RECENT = 7 * DAY;

export function rankingsPage(ctx) {
  const now = Date.now();
  const all = listKeywords(ctx.db);
  const checks = checksSince(ctx.db, new Date(now - 45 * DAY).toISOString());
  const lines = [...LINES, OTHER].filter((l) => all.some((k) => lineOf(k.code) === l));
  const line = lines.find((l) => l.id === ctx.url.searchParams.get('line')) || null;
  const inLine = line ? all.filter((k) => lineOf(k.code) === line) : all;
  const mkt = line && MARKET_ORDER.includes(ctx.url.searchParams.get('mkt')) && inLine.some((k) => k.marketplace === ctx.url.searchParams.get('mkt')) ? ctx.url.searchParams.get('mkt') : null;
  const shown = inLine.filter((k) => !mkt || k.marketplace === mkt);
  const last = lastSync(ctx.db, 'ranking');
  const rowFor = (k) => {
    const history = checks.get(k.id) || [];
    return { k, history, s: standing(history, now) };
  };

  const changesOf = (keywords) =>
    keywords
      .flatMap((k) => (checks.get(k.id) || []).filter((c) => c.changed_from && Date.parse(c.at) >= now - 14 * DAY).map((c) => ({ k, c, from: getCheck(ctx.db, c.changed_from) })))
      .filter((x) => x.from)
      .sort((a, b) => b.c.id - a.c.id);
  const changes = changesOf(shown);
  const recentIn = (l) => changesOf(all.filter((k) => lineOf(k.code) === l)).filter((x) => Date.parse(x.c.at) >= now - RECENT).length;

  const tab = (label, on, to, n = 0) =>
    html`<a href="${to}"${on ? raw(' class="on" aria-current="page"') : ''}>${label}${n ? html` <span class="badge wait" title="${n} big change${n === 1 ? '' : 's'} in the last 7 days">${n}</span>` : ''}</a>`;
  const tabs = all.length ? html`<nav class="tabs" aria-label="Product lines">${tab('Overview', !line, '/rankings')}${lines.map((l) => tab(l.label, line === l, href(l.id), recentIn(l)))}</nav>` : '';
  const chip = (label, on, to, n) => html`<a class="chip${on ? ' on' : ''}" href="${to}"${on ? raw(' aria-current="true"') : ''}>${label} <span class="chip-n">${n}</span></a>`;
  const markets = MARKET_ORDER.filter((m) => inLine.some((k) => k.marketplace === m));
  const chips = line && markets.length
    ? html`<div class="chip-filters"><div class="chips" role="group" aria-label="Marketplace"><span class="chips-label">Marketplace</span>${chip('All', !mkt, href(line.id), inLine.length)}${markets.map((m) => chip(m, mkt === m, href(line.id, m), inLine.filter((k) => k.marketplace === m).length))}</div></div>`
    : '';

  const changeLine = ({ k, c, from }) => html`<li><div style="flex:1"><a href="/rankings/${k.id}">${k.code} ${k.marketplace} · ${k.keyword}</a><div class="muted small">${day(c.at)}: ${placeText(from)} → ${placeText(c)}</div></div>${move(from, c) > 0 ? html`<span class="badge bad">▼ Down</span>` : html`<span class="badge ok">▲ Up</span>`}</li>`;
  const changeList = changes.length ? html`<h2>Big changes in the last two weeks</h2><div class="card"><ul class="items">${changes.slice(0, 5).map(changeLine)}</ul>${changes.length > 5 ? html`<details class="small"><summary>${changes.length - 5} more</summary><ul class="items">${changes.slice(5, 60).map(changeLine)}</ul></details>` : ''}</div>` : '';

  const row = ({ k, s, history }) => html`<tr${k.active ? '' : raw(' style="opacity:.55"')}><td><a href="/rankings/${k.id}">${k.code}</a>${k.active ? '' : html` <span class="badge wait">Paused</span>`}${k.asin ? '' : html`<div class="small"><a href="/products/${enc(k.product)}">No ASIN: add it so it can be checked</a></div>`}</td>
<td class="n">${rankCell(s.latest)}</td><td>${pageCell(s.latest)}</td><td class="n">${delta(s.previous, s.latest)}</td><td class="n">${delta(s.weekAgo, s.latest)}</td><td>${sparkline(history, now)}</td>
<td class="small muted">${s.latest ? day(s.latest.at) : ''}${s.failed ? html` <span class="badge warn" title="${s.failed.note || ''}">Not checked ${day(s.failed.at)}</span>${shotLink(s.failed)}` : ''}</td></tr>`;

  const table = (m) => html`<h2>${MARKETS[m].host.replace('www.', '')}</h2>
<div class="card scroll"><table><thead><tr><th>Product</th><th class="n key">Place</th><th>Where</th><th class="n">Since last check</th><th class="n">In a week</th><th>30 days</th><th>Checked</th></tr></thead>
${byKeyword(shown.filter((k) => k.marketplace === m).map(rowFor)).map((g) => html`<tbody><tr class="group"><th colspan="7" scope="rowgroup">${g.keyword} <a class="small" href="${searchUrl(g.rows[0].k)}" target="_blank" rel="noopener noreferrer" aria-label="Search Amazon for ${g.keyword}">Search</a></th></tr>${g.rows.map(row)}</tbody>`)}</table></div>`;

  // Overview: one line per product per marketplace, its best place today, under its product line.
  const overview = () => {
    const products = new Map();
    for (const k of all) {
      const key = `${k.code}|${k.marketplace}`;
      if (!products.has(key)) products.set(key, []);
      products.get(key).push(rowFor(k));
    }
    const ordered = [...products.values()].sort((a, b) => a[0].k.code.localeCompare(b[0].k.code) || MARKET_ORDER.indexOf(a[0].k.marketplace) - MARKET_ORDER.indexOf(b[0].k.marketplace));
    const productRow = (rows) => {
      const { k } = rows[0];
      const best = bestPlace(rows);
      const s = best.s;
      const where = s.latest?.outcome === 'found' ? html`<a href="/rankings/${best.k.id}">“${best.k.keyword}”</a>` : s.latest ? html`<span class="muted">none of its keywords</span>` : '';
      return html`<tr><td><a href="${href(lineOf(k.code).id, k.marketplace)}">${k.code} ${k.marketplace}</a></td><td class="n">${rankCell(s.latest)}</td><td>${where}</td><td class="n">${delta(s.previous, s.latest)}</td><td class="n">${delta(s.weekAgo, s.latest)}</td><td>${sparkline(best.history, now)}</td><td class="n small muted">${rows.length}</td></tr>`;
    };
    return html`<h2>Best place for each product</h2>
<p class="muted small">Each product’s best place today, over all the keywords it’s watched for. Open a product line for every keyword.</p>
<div class="card scroll"><table><thead><tr><th>Product</th><th class="n key">Best place</th><th>For</th><th class="n">Since last check</th><th class="n">In a week</th><th>30 days</th><th class="n">Keywords</th></tr></thead>
${lines.map((l) => html`<tbody><tr class="group"><th colspan="7" scope="rowgroup">${l.label} <a class="small" href="${href(l.id)}">Open</a></th></tr>${ordered.filter((rows) => lineOf(rows[0].k.code) === l).map(productRow)}</tbody>`)}</table></div>`;
  };

  const productsHere = productOptions(ctx.data.ledger).filter((o) => !line || lineOf(ctx.data.ledger.products.find((p) => p.id === o.value)?.code) === line);
  const body = html`
<h1>Amazon rankings</h1>
<p class="sub">Where each product comes when someone searches Amazon, checked each morning in a private browser window that isn’t signed in. Ads aren’t counted. The first ${PAGES} pages of results are read, and you get a WhatsApp message when a place changes a lot.</p>
${last ? html`<p class="small muted">Last checked ${dayTime(last.at)}.${Object.entries(last.summary.markets || {}).filter(([, m]) => m.failed).map(([m, x]) => html` <span class="badge warn">${m}: ${x.failed} not checked</span> ${x.error}.`)}</p>` : all.length ? html`<p class="small muted">Nothing checked yet: the first check is tomorrow morning.</p>` : ''}
${tabs}
${chips}
${changeList}
${line ? MARKET_ORDER.filter((m) => shown.some((k) => k.marketplace === m)).map(table) : all.length ? overview() : ''}
${all.length ? '' : html`<p class="notice">No keywords yet. Add some below.</p>`}
<h2 id="add">Add keywords${line ? html` to ${line.label}` : ''}</h2>
<form class="card" method="post" action="/rankings">
<div class="grid"><div><label for="rk-product">Product</label>${select('product', productsHere, '', { blank: true, attrs: 'id="rk-product" required' })}</div></div>
<label for="rk-keywords">Keywords, one per line</label><textarea id="rk-keywords" name="keywords" rows="4" required style="width:100%" placeholder="edible gold leaf"></textarea>
<p class="muted small">Type them as a shopper would, in the language of that marketplace. Each different keyword is one more search a day on that site, so stick to the ones that matter.</p>
<button>Add</button></form>
<details class="small"><summary>What counts as a big change?</summary><ul>
<li>A move of 3 places or more that’s also at least half of the better place: 1 → 4 and 10 → 15 count, 8 → 10 and 40 → 50 don’t.</li>
<li>Moving on or off page 1 by 10 places or more.</li>
<li>Each check is compared with the last place you were told about, so a slow slide is reported once it adds up.</li>
<li>A big move is looked up a second time before you’re told, because Amazon’s results vary a little from one search to the next.</li></ul></details>`;
  return { title: line ? `Rankings · ${line.label}` : 'Rankings', body };
}

function find(ctx) {
  const k = /^\d+$/.test(ctx.params[0]) ? getKeyword(ctx.db, Number(ctx.params[0])) : null;
  if (!k) throw notFound('That keyword');
  return k;
}

export function rankingPage(ctx) {
  const k = find(ctx);
  const checks = checksFor(ctx.db, k.id);
  const s = standing(checks);
  const body = html`
<p class="muted small"><a href="/rankings">Rankings</a> › <a href="${lineLink(k.code)}">${lineOf(k.code).label}</a></p>
<h1>${k.keyword}</h1>
<p class="sub">${k.code} on ${MARKETS[k.marketplace].host.replace('www.', '')}${k.name ? ` · ${k.name}` : ''}${k.active ? '' : html` <span class="badge wait">Paused</span>`}</p>
${k.asin ? '' : html`<p class="notice">This product has no ASIN, so it can’t be looked for. <a href="/products/${enc(k.product)}">Add it on the product</a>.</p>`}
<div class="card"><p style="margin-top:0">${s.latest ? html`${rankCell(s.latest)} <span class="muted">${pageCell(s.latest)}</span>` : html`<span class="muted">Not checked yet.</span>`}</p>${historyChart(checks)}</div>
<p><a href="${searchUrl(k)}" target="_blank" rel="noopener noreferrer">Search it on Amazon</a> <span class="muted small">(your own browser may show a different order)</span></p>
<div style="display:flex;gap:8px;flex-wrap:wrap">
<form method="post" action="/rankings/${k.id}/active"><button class="ghost" name="active" value="${k.active ? '0' : '1'}">${k.active ? 'Pause' : 'Start checking again'}</button></form>
<form method="post" action="/rankings/${k.id}/delete" data-confirm="Remove this keyword and its history? Pausing keeps the history."><button class="danger">Remove</button></form></div>
${checks.length ? html`<h2>Checks</h2><div class="card scroll"><table><thead><tr><th>When</th><th class="n key">Place</th><th>Where</th><th></th></tr></thead><tbody>
${[...checks].reverse().map((c) => html`<tr><td>${dayTime(c.at)}</td><td class="n">${c.outcome === 'failed' ? html`<span class="muted">Not checked</span>` : rankCell(c)}</td><td>${pageCell(c)}</td><td class="small">${c.outcome === 'failed' ? html`${c.note}${shotLink(c)}` : c.changed_from ? html`<span class="badge wait">Big change</span>` : ''}</td></tr>`)}
</tbody></table></div>` : ''}`;
  return { title: `${k.keyword} · ${k.code} ${k.marketplace}`, body };
}

export function addRankKeywords(ctx) {
  const product = text(ctx.form, 'product');
  if (!product) throw new HttpError(400, 'Choose a product');
  const added = addKeywords(ctx.db, product, String(ctx.form.get('keywords') || '').split(/\r?\n/), { actor: ctx.actor });
  const code = ctx.data.ledger.products.find((p) => p.id === product)?.code;
  return { redirect: `${lineLink(code)}&ok=${enc(added.length ? `Added ${added.length} keyword${added.length === 1 ? '' : 's'} to ${product}. First check tomorrow morning.` : `${product} already has those keywords.`)}` };
}

export function toggleRankKeyword(ctx) {
  const k = find(ctx);
  const on = ctx.form.get('active') === '1';
  setActive(ctx.db, k.id, on, { actor: ctx.actor });
  return { redirect: `/rankings/${k.id}?ok=${enc(on ? 'Checking it again from tomorrow morning.' : 'Paused. Its history is kept.')}` };
}

export function deleteRankKeyword(ctx) {
  const k = find(ctx);
  removeKeyword(ctx.db, k.id, { actor: ctx.actor });
  return { redirect: `${lineLink(k.code)}&ok=${enc(`“${k.keyword}” removed from ${k.product}.`)}` };
}

/** The picture of a page a search failed on. */
export function rankShot(ctx) {
  const name = ctx.params[0];
  if (!SHOT_NAME.test(name)) throw notFound('That picture');
  let body;
  try {
    body = fs.readFileSync(path.join(config.rankShotsDir, name));
  } catch {
    throw new HttpError(404, 'That picture has gone: they’re kept for two weeks.');
  }
  return { body, type: 'image/jpeg', headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' } };
}
