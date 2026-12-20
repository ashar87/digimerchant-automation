# Landing costs

The landing cost of a batch is what one unit cost to reach an Amazon warehouse: goods,
labour, the sourcing agent's fee, freight and duties, in the currency the batch is sold in
(GBP for the UK and Germany, USD for the US). This part replaced a hand-kept sourcing
spreadsheet.

It has its own database (`data/landing.db`) and never touches the listener's.

## The records

| Record | Where it comes from |
|---|---|
| **Order (PO)** | Created on the dashboard, or from a deposit invoice posted in the supplier group |
| **Supplier invoice** | Excel read exactly; PDFs and photos read by Gemini. Proforma (deposit) or final (balance). One PO can hold invoices from several factories. |
| **Courier bill** | The sourcing agent's shipping bill: one line per FBA shipment, plus domestic legs, the agent's 1% fee and adjustments |
| **Payment** | A Wise transfer in USD, GBP or EUR, allocated to orders, bills, expenses or a credit carried forward. Suggested from the Wise API or the Wise message in the group. |
| **Shipment** | Synced daily from Amazon SP-API: status, units shipped and received, first received date |
| **Product** | Code, marketplace, ASIN, SKU, FNSKU. SKUs are learned from the shipments that carried them. |

Everything read by a model becomes a **draft** that a person checks before it joins an
order. Blanks stay blank, never guessed, and the arithmetic is re-checked in code
(line totals, stated totals, RMB↔USD at the document's own rate).

## The engine

[src/landing/engine.js](../src/landing/engine.js) is a pure function from those records to
costs. Nothing is typed into a result: change a source record and everything downstream is
recomputed on the next page load. Money is `decimal.js` throughout.

- **Goods** cost is the invoice line's RMB, converted at what was actually paid for it, from
  the payments allocated to that order (deposit and balance can be paid at different rates).
- **Shared amounts** (the agent's fee, adjustments, labour without a product) are spread
  across the invoice's goods lines by RMB share.
- **Freight** from a courier bill belongs to the shipment named on the line. Shared bill
  amounts are spread across that bill's shipments by RMB share.
- **Onward** lines (goods sent to a 3PL or home first) are held out until the line names the
  FBA shipment the goods later went to Amazon in.
- **Expenses** (samples, packing bags, R&D) never enter landing cost.
- Until the courier bill arrives, delivery is **estimated** from the last shipment of the same
  product, and shown as an estimate.
- A batch's units come from Amazon's **received** count, so a shortfall raises the cost of
  the units that arrived.

Every figure on the Costs page can be opened to show its working, back to the source lines.
`npm run landing:check -- --show <shipment>:<product>` prints the same working in the
terminal.

Problems are listed rather than hidden: an invoice that doesn't add up, a payment that
doesn't match its allocations, a shipment with no order. They appear in the Inbox and can be
dismissed. A dismissed warning returns by itself if the figures change.

## The supplier group

The supplier group (`files` in `config/chats.json`, found by name) is read for documents,
never for tasks. The rules come from the group's real messages:

1. The partner posts screenshots of the agent's sheets, often an album holding an invoice and
   one or two shipping bills.
2. Then they post the total to send ("1250$ send…"), recorded as a **payment request**.
3. The owner replies with the Wise message ("You should receive 500 USD"), recorded as a
   **transfer**.

Each picture is sorted by Gemini, and counts as one document unless it plainly continues the
one before. Each invoice or bill becomes a draft, and one card per batch says whether the
documents' USD lines add up to the amount asked. Transfers are set against open requests, so a
split payment, or one that's $9 short, is called out.

Suppliers print no invoice number, but every row carries the order's date and market
("2026/10/5-UK"). That's kept as the invoice's supplier reference. A deposit invoice for a
new reference opens a new PO. A balance invoice for a known one goes to its PO and replaces
the deposit invoice.

A picture sent as a reply to an earlier one (or to the feedback on it) is treated as its
corrected version. A waiting draft is set aside, and a saved invoice is lined up to be
replaced. Bills are also matched by tracking number, since a wrong FBA ID is often what was
corrected.

## The daily Amazon sync

At 06:55 ([src/amazon/sync.js](../src/amazon/sync.js)) every open shipment, plus anything
Amazon updated since the last run, is read through SP-API and merged in. Links made by hand
are kept. A shipment is linked to its order by the PO number in its name, or by a Y on a
card asking which order it is. Cards go out when a shipment closes, when one needs linking,
and when one received at least 5 units (and 1%) fewer than were sent.

Shipments can be ignored from the Inbox (a sample shipment, say). The sync then skips them.

## Sellerboard

Sellerboard has no import API, so its cost per batch is typed in by hand. The dashboard
keeps it right:

- **A to-do list** ([src/sellerboard/tasks.js](../src/sellerboard/tasks.js)): a batch is
  added when Amazon starts receiving a shipment. It's updated when the shipment closes, or
  when a payment, bill or invoice change moves the 2-decimal cost, units or date. Each one is
  a WhatsApp card: `Y #id` once typed in, `N` to leave Sellerboard as it is, or `W` to wait
  until the shipment closes.
- **An import file** ([src/sellerboard/feed.js](../src/sellerboard/feed.js)) in
  Sellerboard's own 17-column format, for adding several batches at once. It has one row per
  product per shipment, FIFO, with every non-batch column copied from Sellerboard's product
  export. There are two accounts: EU in GBP and US in USD.
- Unchecked imports, deposit-only orders, and batches typed in before the list existed are
  held back, each with its reason.

## Payments, exchange rates and the books

- **Wise** ([src/wise/](../src/wise/)): recent transfers are offered as payments to record,
  with the GBP taken from Wise's figures.
- **QuickBooks** ([src/quickbooks/](../src/quickbooks/)): the QB exchange rate for the payment
  date is filled in, so the cost matches the books. A rate is only used for its exact day.
  Otherwise the payment shows "rate pending".

Both stay off until their keys are set.

## The dashboard

[src/dashboard/](../src/dashboard/) is a plain Node HTTP server with one file per page,
server-rendered, with no client framework.

| Group | Pages |
|---|---|
| Inbox | Everything that needs a person, newest first |
| Tasks | The task board: status, assignee, due, priority, notes. Mirrored to Trello. |
| Purchasing | Orders, invoices, courier bills, payments |
| Shipping | Shipments, with links to orders |
| Costs | Landing cost per batch, with its working; Sellerboard |
| Rankings | Keywords and readings ([rankings.md](rankings.md)) |
| Settings | Products, outgoing messages, AI usage and cost, settings |

- It listens on 127.0.0.1 only. Other devices reach it through `tailscale serve`, and with
  `DASHBOARD_TAILSCALE=1` the Tailscale login decides who you are (`config/people.json`).
- Every change records who made it. Forms use optimistic versions, so two people editing the
  same record can't overwrite each other.
- Uploads accept document types only, never anything that could run in the browser.
- Documents attach to orders, invoices, bills and payments, and open in the browser.

## Backups

At 02:30 `landing.db` is snapshotted with SQLite's online backup and encrypted
(AES-256-GCM, key from `BACKUP_PASSPHRASE`) before it leaves the server. The newest 30 are
kept, on the server and in a Backblaze B2 bucket. Attached documents are named by content
hash, so each is uploaded once. The Inbox says when the last backup is over 36 hours old.
Keep the passphrase somewhere other than the server, or the backups can't be opened.

## Test data

Real supplier figures live only in `private/` (gitignored): the import file and the fixtures
that check the engine against the old spreadsheet. Committed tests use made-up numbers.
