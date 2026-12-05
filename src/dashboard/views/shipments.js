import { html, select, units, unitCost, badge, statusBadge, BATCH_STATUS, SHIPMENT_STATUSES, shipmentStatusLabel } from '../html.js';
import { saveLedger, deleteRecord } from '../../landing/store.js';
import { text, number, date, required, rows, compact } from '../forms.js';
import { HttpError, notFound } from '../errors.js';
import { MARKETPLACES, productOptions, poOptions, productName, enc } from './common.js';
import { history } from './orders.js';
import { versionField, assertFresh } from '../versions.js';
import { amazonPanel } from './amazon.js';
import { ignoreShipment } from '../../amazon/ignored.js';
import { retireLinkCards } from '../../amazon/links.js';
import { backField, savedTo } from '../back.js';

const BLANK_ITEMS = 3;

/* ---------- the status and marketplace filter ----------
   It lives in the address, so it works without JavaScript, Back undoes a tap,
   and a filtered view can be bookmarked or sent:
     no status      → open shipments (everything but closed, cancelled, deleted)
     status=all     → every status;   status=none → nothing (every chip off)
     status=SHIPPED&status=RECEIVING → those
   and the same for mkt (no mkt = every marketplace). */
const NOT_OPEN = new Set(['CLOSED', 'CANCELLED', 'DELETED']);
const UNKNOWN = 'UNKNOWN';
const statusOf = (s) => s.status || UNKNOWN;
const STATUS_ORDER = [...SHIPMENT_STATUSES, UNKNOWN];
const MARKET_ORDER = ['UK', 'US', 'DE'];
const byOrder = (order) => (a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b);

function chosen(params, name, present, fallback) {
  if (!params.has(name)) return new Set(fallback);
  const values = params.getAll(name).flatMap((v) => v.split(',')).map((v) => v.trim().toUpperCase()).filter(Boolean);
  if (values.includes('ALL')) return new Set(present);
  if (values.includes('NONE')) return new Set();
  return new Set(values);
}

/** Which shipments the filter shows, and the chips to draw. Exported for tests. */
export function filterShipments(shipments, params) {
  const statuses = [...new Set(shipments.map(statusOf))];
  const markets = [...new Set(shipments.map((s) => s.marketplace))];
  const status = chosen(params, 'status', statuses, statuses.filter((x) => !NOT_OPEN.has(x)));
  const mkt = chosen(params, 'mkt', markets, markets);
  const inStatus = (s) => status.has(statusOf(s));
  const inMkt = (s) => mkt.has(s.marketplace);
  // Each filter's counts are within the other one, so a chip says what tapping it adds.
  const count = (list, key) => list.reduce((m, s) => m.set(key(s), (m.get(key(s)) || 0) + 1), new Map());
  const statusCounts = count(shipments.filter(inMkt), statusOf);
  const mktCounts = count(shipments.filter(inStatus), (s) => s.marketplace);
  const chips = (all, selected, counts, order) => [...new Set([...all, ...selected])].sort(byOrder(order)).map((value) => ({ value, on: selected.has(value), count: counts.get(value) || 0 }));
  return {
    shown: shipments.filter((s) => inStatus(s) && inMkt(s)),
    status, mkt,
    statusDefault: !params.has('status'),
    statusChips: chips(statuses, status, statusCounts, STATUS_ORDER),
    mktChips: chips(markets, mkt, mktCounts, MARKET_ORDER),
    isOpenView: !params.has('status') || [...status].sort().join() === statuses.filter((x) => !NOT_OPEN.has(x)).sort().join(),
    isAllView: statuses.every((x) => status.has(x)),
  };
}

function filterHref(status, mkt, allMarkets) {
  const q = new URLSearchParams();
  if (status === null) { /* open: the default */ } else if (status === 'all') q.append('status', 'all');
  else if (!status.size) q.append('status', 'none');
  else [...status].sort(byOrder(STATUS_ORDER)).forEach((x) => q.append('status', x));
  if (mkt.size === 0) q.append('mkt', 'none');
  else if (!allMarkets.every((m) => mkt.has(m))) [...mkt].sort(byOrder(MARKET_ORDER)).forEach((x) => q.append('mkt', x));
  const s = q.toString();
  return s ? `/shipments?${s}` : '/shipments';
}

const toggled = (set, value) => {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
};

function filterBar(f, total) {
  const markets = f.mktChips.map((c) => c.value);
  const chip = (c, label, href) => html`<a class="chip${c.on ? ' on' : ''}" href="${href}" aria-pressed="${c.on ? 'true' : 'false'}" role="button">${c.on ? '✓ ' : ''}${label} <span class="chip-n">${c.count}</span></a>`;
  return html`<div class="chip-filters">
<div class="chips" role="group" aria-label="Status"><span class="chips-label">Status</span>
${f.statusChips.map((c) => chip(c, c.value === UNKNOWN ? 'Unknown' : shipmentStatusLabel(c.value), filterHref(toggled(f.status, c.value), f.mkt, markets)))}
<span class="chips-views"><a href="${filterHref(null, f.mkt, markets)}"${f.isOpenView ? html` class="on" aria-current="true"` : ''}>Open</a> · <a href="${filterHref('all', f.mkt, markets)}"${f.isAllView ? html` class="on" aria-current="true"` : ''}>All</a></span></div>
${markets.length > 1 ? html`<div class="chips" role="group" aria-label="Marketplace"><span class="chips-label">Marketplace</span>
${f.mktChips.map((c) => chip(c, c.value, filterHref(f.statusDefault ? null : f.status, toggled(f.mkt, c.value), markets)))}</div>` : ''}
<p class="muted small" style="margin:6px 0 0">Showing ${f.shown.length} of ${total} shipment${total === 1 ? '' : 's'}</p>
</div>`;
}

export function shipmentsPage(ctx) {
  const { ledger, result } = ctx.data;
  const results = new Map(result.shipments.map((s) => [s.id, s]));
  const f = filterShipments([...ledger.shipments].reverse(), ctx.url.searchParams);
  const body = html`
<h1>Shipments</h1>
<p class="sub">Amazon updates the status and counts of the shipments listed here each morning (closed and cancelled ones are left as they are). To track a new shipment, add it with its FBA ID and name it like “PO-020 UK”: the next check fills in its contents and links it to the PO.</p>
${amazonPanel(ctx)}
<p><a class="button" href="/shipments/new">Add a shipment</a></p>
${filterBar(f, ledger.shipments.length)}
${!f.shown.length ? html`<div class="card"><p style="margin:0">No shipments match these filters. Show <a href="/shipments">open shipments</a> or <a href="/shipments?status=all">all of them</a>.</p></div>` : html`<div class="card scroll"><table>
<thead><tr><th>Shipment</th><th>Mkt</th><th>Contents</th><th>Status</th><th class="n">Received</th><th>Order</th><th class="n key">Delivery / unit</th></tr></thead>
<tbody>${f.shown.map((s) => {
  const r = results.get(s.id);
  const diff = r.closed ? r.receivedUnits.minus(r.shippedUnits) : null;
  const pos = [...new Set(s.items.map((i) => i.po).filter(Boolean))];
  return html`<tr><td><a href="/shipments/${enc(s.id)}">${s.id}</a></td><td>${s.marketplace}</td>
  <td class="small">${s.items.map((i, n) => html`${n ? ', ' : ''}${productName(ledger, i.product)} ×${units(i.shipped)}`)}</td>
  <td>${statusBadge(s.status)}</td>
  <td class="n">${r.closed ? html`${units(r.receivedUnits)} ${diff.isZero() ? '' : html`<span class="${diff.lt(0) ? 'bad' : 'ok'} badge">${diff.gt(0) ? '+' : ''}${diff.toString()}</span>`}` : html`— / ${units(r.shippedUnits)}`}</td>
  <td class="small">${pos.length ? pos.map((po, n) => html`${n ? ', ' : ''}<a href="/orders/${enc(po)}">${po}</a>`) : badge(['Not linked', 'bad'])}${s.items.some((i) => !i.po) && pos.length ? ' +unlinked' : ''}</td>
  <td class="n">${unitCost(r.delivery.perUnit, r.currency)} ${r.delivery.basis === 'estimated' ? html`<span class="muted small">est.</span>` : ''}</td></tr>`;
})}</tbody></table></div>`}`;
  return { title: 'Shipments', body };
}

/** Save goes back to where the shipment was opened from, or else the Shipments list. */
const saveBack = (id) => ({ self: id ? `/shipments/${enc(id)}` : '/shipments/new', fallback: '/shipments' });

export function shipmentForm(ctx) {
  const { ledger, result } = ctx.data;
  const id = ctx.params[0];
  const s = id ? ledger.shipments.find((x) => x.id === id) : null;
  if (id && !s) throw notFound(`Shipment ${id}`);
  const r = s ? result.shipments.find((x) => x.id === s.id) : null;
  const batches = s ? result.batches.filter((b) => b.shipment === s.id) : [];
  const items = [...(s?.items || [])];
  for (let i = 0; i < BLANK_ITEMS; i++) items.push({});
  const marketplace = s?.marketplace;

  const body = html`
<p class="muted small"><a href="/shipments">Shipments</a></p>
<h1>${s ? `${s.id} · ${s.marketplace}` : 'Add a shipment'}</h1>
${s ? html`<p>${shipmentStatusLabel(s.status)}${s.name ? html` · “${s.name}”` : ''}</p>` : ''}
${batches.length
  ? html`<div class="card scroll"><table><thead><tr><th>Product</th><th class="n">Units</th><th class="n">Product</th><th class="n">Delivery</th><th class="n key">Landing</th><th>Status</th></tr></thead><tbody>${batches.map(
      (b) => html`<tr><td><a href="/costs/${enc(b.shipment)}/${enc(b.product)}">${productName(ledger, b.product)}</a></td><td class="n">${units(b.units)}</td><td class="n">${unitCost(b.productCost, b.currency)}</td>
      <td class="n">${unitCost(b.deliveryCost, b.currency)}${b.deliveryBasis === 'estimated' ? '*' : ''}</td><td class="n">${unitCost(b.landingCost, b.currency)}</td><td>${badge(BATCH_STATUS[b.status])}</td></tr>`
    )}</tbody></table>
    ${r.delivery.basis === 'estimated' ? html`<p class="muted small">* Estimated from ${r.delivery.estimatedFrom} until the courier bill arrives.</p>` : ''}</div>`
  : ''}

<form class="card" method="post" action="/shipments${s ? `/${enc(s.id)}` : ''}">
${s ? versionField(s) : ''}${backField(ctx, saveBack(s?.id))}
<div class="grid">
  <div><label>FBA shipment ID</label><input name="id" value="${s?.id || ''}" ${s ? 'readonly' : 'required'} pattern="FBA[A-Z0-9]+"></div>
  <div><label>Marketplace</label>${select('marketplace', MARKETPLACES, marketplace || 'UK')}</div>
  <div><label>Name in Send to Amazon</label><input name="name" value="${s?.name || ''}" placeholder="PO-020 UK, or PO-020 PO-021 UK"></div>
  <div><label>Amazon status</label>${select('status', SHIPMENT_STATUSES.map((x) => ({ value: x, label: shipmentStatusLabel(x) })), s?.status, { blank: true })}</div>
  <div><label>Created</label><input type="date" name="createdAt" value="${s?.createdAt || ''}"></div>
  <div><label>Amazon started receiving (Sellerboard batch date)</label><input type="date" name="firstReceivedAt" value="${s?.firstReceivedAt || ''}"></div>
</div>
<h3>Contents — link each line to its order</h3>
<div class="scroll"><table class="rows"><thead><tr><th>Product</th><th>Order</th><th>Units shipped</th><th>Units received</th></tr></thead><tbody>
${items.map((i) => html`<tr><td>${select('item_product', productOptions(ledger, marketplace), i.product, { blank: true, attrs: 'data-need="any"' })}</td>
<td>${select('item_po', poOptions(ledger, marketplace), i.po, { blank: true })}</td>
<td><input name="item_shipped" inputmode="decimal" value="${i.shipped || ''}" data-need="any"></td><td><input name="item_received" inputmode="decimal" value="${i.received || ''}"></td></tr>`)}
</tbody></table></div>
<p class="muted small">Received counts only count once the shipment is Closed. Until then, costs use units shipped and ordered.</p>
<p><label style="display:inline;color:inherit"><input type="checkbox" name="sellerboardManual" value="1"${s?.sellerboardManual ? ' checked' : ''}> Its cost was typed into Sellerboard by hand — keep it out of the feed</label></p>
<button>${s ? 'Save shipment' : 'Add shipment'}</button></form>
${s && !s.items.some((i) => i.po) ? html`<form class="card" method="post" action="/shipments/${enc(s.id)}/ignore">${versionField(s)}<p class="small" style="margin-top:0">No PO? If this is an old shipment from before the dashboard, or returned stock sent back in, ignore it: it's removed here and the Amazon check won't bring it back.</p><button class="ghost">Ignore this shipment</button></form>` : ''}
${s ? html`<form method="post" action="/shipments/${enc(s.id)}/delete" data-confirm="Delete shipment ${s.id} from the dashboard? Its costs go with it.">${versionField(s)}<button class="danger">Delete shipment</button></form>${history(ctx, 'shipment', s.id)}` : ''}`;
  return { title: s ? s.id : 'New shipment', body };
}

export function saveShipment(ctx) {
  const { ledger } = ctx.data;
  const f = ctx.form;
  const existingId = ctx.params[0];
  const existing = existingId ? ledger.shipments.find((x) => x.id === existingId) : null;
  if (existingId && !existing) throw notFound(`Shipment ${existingId}`);
  if (existing) assertFresh(ctx, 'shipment', existingId, existing, `/shipments/${enc(existingId)}`);
  const id = existingId || required(text(f, 'id'), 'FBA shipment ID').toUpperCase();
  if (!existingId && !/^FBA[A-Z0-9]+$/.test(id)) throw new HttpError(400, 'FBA shipment IDs look like FBA15ABC1234');
  if (!existingId && ledger.shipments.some((x) => x.id === id)) throw new HttpError(400, `${id} already exists`);
  const marketplace = text(f, 'marketplace');
  if (!MARKETPLACES.includes(marketplace)) throw new HttpError(400, 'Choose UK, DE or US');
  const status = text(f, 'status');

  const items = rows(f, 'item', ['product', 'po', 'shipped', 'received'], ['product', 'shipped', 'received']).map((i, n) => {
    const where = `Line ${n + 1}`;
    const product = ledger.products.find((p) => p.id === i.product);
    if (!product) throw new HttpError(400, `${where}: choose a product`);
    if (product.marketplace !== marketplace) throw new HttpError(400, `${where}: ${product.id} is a ${product.marketplace} product`);
    const order = i.po ? ledger.orders.find((o) => o.po === i.po) : null;
    if (i.po && !order) throw new HttpError(400, `${where}: unknown order ${i.po}`);
    if (order && order.marketplace !== marketplace) throw new HttpError(400, `${where}: ${order.po} is a ${order.marketplace} order`);
    return compact({ product: i.product, po: i.po || undefined, shipped: required(number(i.shipped, `${where} units shipped`), `${where} units shipped`), received: number(i.received, `${where} units received`) });
  });

  const shipment = compact({
    ...existing,
    id,
    marketplace,
    name: text(f, 'name'),
    status,
    createdAt: date(f.get('createdAt'), 'Created'),
    firstReceivedAt: date(f.get('firstReceivedAt'), 'Receiving date'),
  });
  if (!text(f, 'name')) delete shipment.name;
  if (f.get('sellerboardManual')) shipment.sellerboardManual = true;
  else delete shipment.sellerboardManual;
  if (!status) delete shipment.status;
  shipment.items = items;
  saveLedger(ctx.db, { shipments: [shipment] }, { actor: ctx.actor });
  // Linked here rather than from the Inbox: its link question no longer needs an answer.
  retireLinkCards(ctx.db, { actor: ctx.actor });
  return { redirect: savedTo(ctx, saveBack(id), `${id} saved.`) };
}

/** Old shipments with no PO, or returned stock: removed, and the Amazon check won't bring them back. */
export function ignoreShipmentForm(ctx) {
  const s = ctx.data.ledger.shipments.find((x) => x.id === ctx.params[0]);
  if (!s) throw notFound(`Shipment ${ctx.params[0]}`);
  const back = ctx.form.get('back') === '/' ? '/' : `/shipments/${enc(s.id)}`;
  assertFresh(ctx, 'shipment', s.id, s, back);
  if (s.items.some((i) => i.po)) throw Object.assign(new HttpError(400, `${s.id} is linked to ${[...new Set(s.items.map((i) => i.po).filter(Boolean))].join(', ')}, so it counts towards that order's costs. Unlink it first if it really should be ignored.`), { back });
  ignoreShipment(ctx.db, s.id, { actor: ctx.actor });
  return { redirect: `${back === '/' ? '/' : '/shipments'}?ok=${enc(`${s.id} ignored and removed. The Amazon check will skip it (undo on the Settings page).`)}` };
}

export function deleteShipment(ctx) {
  const existing = ctx.data.ledger.shipments.find((x) => x.id === ctx.params[0]);
  if (existing) assertFresh(ctx, 'shipment', existing.id, existing, `/shipments/${enc(existing.id)}`);
  if (!deleteRecord(ctx.db, 'shipment', ctx.params[0], { actor: ctx.actor })) throw notFound(`Shipment ${ctx.params[0]}`);
  retireLinkCards(ctx.db, { actor: ctx.actor });
  return { redirect: '/shipments?ok=Shipment+deleted.' };
}
