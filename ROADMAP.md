# Roadmap

What's built, what's deliberately parked, and what could come next. Each later item says
what already exists to support it.

## Built

| | What | Docs |
|---|---|---|
| ✅ | **Task capture**: WhatsApp text and voice notes → approval cards → task board, mirrored two-way to Trello | [whatsapp.md](docs/whatsapp.md) |
| ✅ | **Cards from a Business number**, so they arrive unread and notify | [whatsapp.md](docs/whatsapp.md#the-business-number) |
| ✅ | **Supplier-group intake**: invoices, courier bills, payment requests and Wise messages read into checked drafts | [landing-costs.md](docs/landing-costs.md#the-supplier-group) |
| ✅ | **Landing costs**: orders, payments, bills and Amazon shipments → cost per unit, with its working | [landing-costs.md](docs/landing-costs.md) |
| ✅ | **Amazon sync**: daily FBA shipment status and received counts through SP-API | [landing-costs.md](docs/landing-costs.md#the-daily-amazon-sync) |
| ✅ | **Sellerboard**: a to-do list and import file that keep its costs right | [landing-costs.md](docs/landing-costs.md#sellerboard) |
| ✅ | **Search rankings**: daily, three marketplaces, with alerts on big moves | [rankings.md](docs/rankings.md) |
| ✅ | **Encrypted off-server backups** | [landing-costs.md](docs/landing-costs.md#backups) |

## Parked

**Screenshots and documents in team chats** (`ENABLE_IMAGES`, `ENABLE_DOCUMENTS`). The code
path works, and the supplier group already uses it. It's off for task capture because tasks
almost never live in an attachment alone, and leaving it off means team chats' pictures are
never downloaded or sent anywhere. Turn it on if a chat starts carrying Seller Central
screenshots that need acting on.

## Later

### Reorder alerts
Stock and sales velocity → "Gold leaf UK has 19 days' cover, and lead time is 45: raise a
PO?" as an approval card.
**Has:** SP-API access, landed costs per batch, the card and outbox machinery.
**Needs:** the FBA inventory report and lead times per product.

### PPC health
A daily scan of ACOS, spend and wasted spend that surfaces only the campaigns that moved,
each with a specific bid or negative-keyword change to approve.
**Needs:** the Amazon Ads API.

### Weekly business pulse
Sales, margin after landing cost, cash position, and what slipped on the task board.
**Has:** landing costs, the task board. **Needs:** sales and fees from SP-API settlement reports.

### Tidy-ups
- Remove the old Notion adapter (`src/tasks/notion.js`, `npm run setup:notion`). Nothing
  writes to Notion since the task board replaced it.

## Notes on sequencing

Landing cost is an input to margin, so it came before anything that reports margin. The
failure mode for all of this is the same: too many low-quality prompts, people stop reading
them, and the system quietly becomes noise. Each new kind of card earns its place before the
next one is added.
