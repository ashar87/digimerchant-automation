# Digi Merchant ops automation

The back office for a small Amazon FBA business (edible gold leaf and nail foil, sold in
the UK, Germany and the US), run part-time by an owner, an operational partner and a VA.

It replaces three jobs that used to be done by hand:

- **Turning WhatsApp chats into tasks.** The team's chats (text and voice notes, in
  English, Urdu and Roman Urdu) are read by an LLM. Each real task it finds becomes a card
  the owner approves on WhatsApp with a one-letter reply, and approved tasks land on a shared
  task board mirrored to Trello.
- **Working out what each unit really cost to land at Amazon.** Supplier invoices,
  courier bills and Wise payments posted in the supplier group are read into drafts,
  checked, and combined with FBA shipment data from Amazon into a landing cost per unit. Every
  figure can be traced to its source document.
- **Watching search rankings.** Each morning the products' places for chosen keywords
  are read from Amazon in all three marketplaces, and a WhatsApp message goes out when one
  moves a lot.

Nothing reaches the task board, the books or Sellerboard without a person saying yes.

## Architecture

```mermaid
flowchart LR
  subgraph In["Where data comes from"]
    WA["Team WhatsApp chats<br/>(allowlisted only)"]
    SG["Supplier WhatsApp group<br/>invoices · courier bills · Wise messages"]
    SPAPI["Amazon SP-API<br/>FBA shipments"]
    AMZ["Amazon search results<br/>UK · DE · US"]
    APIS["Wise · QuickBooks<br/>(optional)"]
  end

  subgraph Box["Linux VPS · systemd"]
    L["WhatsApp listener<br/>whatsapp-web.js"]
    X["Extraction<br/>Gemini or Claude"]
    DB[("SQLite<br/>landing.db")]
    E["Cost engine<br/>decimal, recomputed per request"]
    D["Dashboard<br/>Node http · 127.0.0.1"]
    S["Amazon sync<br/>daily 06:55"]
    R["Rankings<br/>Puppeteer · daily 07:15"]
    Q["Outbox"]
    B["Backup<br/>nightly 02:30"]
  end

  subgraph Out["Where it goes"]
    CARD["Approval cards<br/>from the Business number"]
    TS["Browser via Tailscale"]
    TR["Trello board"]
    B2["Backblaze B2<br/>encrypted"]
  end

  WA --> L
  SG --> L
  L --> X --> DB
  SPAPI --> S --> DB
  AMZ --> R --> DB
  APIS --> D
  DB <--> E <--> D
  DB --> Q --> L --> CARD
  CARD -. "Y / N / E replies" .-> L
  D <--> TS
  D <-- "every minute" --> TR
  DB --> B --> B2
```

Three long-running or scheduled processes share one SQLite database. The **listener** owns
the WhatsApp sessions: it reads the chats and is the only process that sends messages. The
**dashboard** owns editing. The **timers** fetch from Amazon. Anything that needs a person
goes into the outbox, and the listener delivers it as a WhatsApp card.

## What runs when

| When | What | Unit |
|---|---|---|
| Always | WhatsApp listener: task capture, supplier-group intake, sending cards | `digimerchant` |
| Always | Dashboard, plus the Trello copy every minute | `digimerchant-dashboard` |
| 02:30 | Encrypted backup of `landing.db`, kept 30 days, copied to B2 | `digimerchant-landing-backup.timer` |
| 06:55 | FBA shipment status and received counts from SP-API | `digimerchant-amazon-sync.timer` |
| 07:15 | Search rankings; refused searches are tried again 25 minutes later | `digimerchant-rankings.timer` |

All times are Europe/London.

## Design choices worth knowing

- **A human approves every write that matters.** The model proposes and a person decides.
  A wrong task is one tap to skip, whereas a wrong cost silently skews every margin after it.
- **Results are never typed in.** Landing costs are recomputed from the source records on
  every page load, with `decimal.js` rather than floats. Every change to a record is logged
  with who made it.
- **Chats are allowlisted, not filtered.** A chat that isn't in `config/chats.json` is
  never read, downloaded or sent anywhere, so a judgement call can't leak a private chat.
- **Noise is the main failure mode.** Messages are batched per conversation (90 seconds of
  quiet), the prompt lists what is *not* a task, there's a confidence floor, and duplicates
  are suppressed over 14 days. See [docs/whatsapp.md](docs/whatsapp.md#what-stops-it-being-noisy).
- **Problems are announced, never silent.** A voice note that won't download, a marketplace
  that refused the rankings check, or a WhatsApp session that unlinked each send a message.
- **Private by construction.** The dashboard listens on 127.0.0.1 and is reached only
  through Tailscale, with sign-in mapped to a person. Real names, supplier pricing and chat
  logs live in gitignored files. Tests use made-up figures and role names. A pre-push hook
  refuses any commit that carries a real name, number or key ([details](#keeping-private-details-out-of-the-repo)).

## Stack

Node 20+ (ES modules, no framework) · whatsapp-web.js + Puppeteer · Gemini (`@google/genai`)
or Claude (`@anthropic-ai/sdk`) · SQLite (`better-sqlite3`) · `decimal.js` · ExcelJS ·
Amazon SP-API, Wise, QuickBooks Online and Trello REST APIs · systemd on Debian ·
Tailscale · Backblaze B2 · `node:test` (240+ tests).

## Getting started

```bash
npm install
cp .env.example .env                             # API keys and settings
cp config/team.example.json config/team.json     # who's who
npm run chats                                    # scan the QR, list chat IDs
cp config/chats.example.json config/chats.json   # paste in the chats to watch
npm run replay samples/example.txt               # try extraction offline
npm run dry                                      # watch real chats, send nothing
```

The full walkthrough, including tuning before going live, is in
[docs/setup.md](docs/setup.md). Running it on a server is covered in
[DEPLOY.md](DEPLOY.md).

## Commands

| Command | What it does |
|---|---|
| `npm start` | The WhatsApp listener |
| `npm run dry` | The listener with nothing sent or saved, and debug logging |
| `npm run dashboard` | The dashboard on http://127.0.0.1:3210 |
| `npm run chats` | Link WhatsApp and print every chat's ID |
| `npm run link:business` | Link the Business number that cards are sent from |
| `npm run verify` | Check that the chat IDs in `config/chats.json` exist on the account |
| `npm run replay -- <file> [--both] [--audio f] [--image f]` | Run extraction offline on a chat export, voice note or screenshot |
| `npm run models` | List the Gemini models live on your key |
| `npm run reset:queue` | Clear pending cards and fingerprints after a dry run |
| `npm run report [-- --since 14:00]` | Summarise a dry-run log: what it would have asked, and what it let through |
| `npm run diagnose:media` | Probe whatsapp-web.js internals after a WhatsApp update |
| `npm run amazon:sync [-- --dry-run]` | FBA shipments from SP-API |
| `npm run rank:check [-- --dry-run --market UK --no-retry]` | Search rankings now |
| `npm run sellerboard:feed` | The batches Sellerboard should have, and what's held back |
| `npm run landing:import -- <file> [--dry-run]` | Import open orders from the old sourcing sheet |
| `npm run landing:check` | Compare the engine with the sourcing sheet |
| `npm run landing:backup` | Encrypted snapshot of `landing.db` |
| `npm run wise:import` | Recent Wise transfers, to record as payments |
| `npm run qb:rates` | QuickBooks exchange rates for payments that need one |
| `npm run trello:setup` | Check the Trello keys and create the lists and labels |
| `npm test` | All tests |
| `npm run check:private` | Scan the whole history and working tree for names, numbers, keys and private files. Also runs on every `git push` (see below) |

## Configuration

| File | Committed? | Holds |
|---|---|---|
| `.env` | No (`.env.example` is) | API keys, models, timings, feature switches. Each setting is documented in the example. |
| `config/team.json` | No (`team.example.json` is) | Names for the roles (owner, partner, VA, sourcing agent) and the business description the prompt uses |
| `config/chats.json` | No (`chats.example.json` is) | The allowlist: chat IDs, each with context for the prompt and assignment rules |
| `config/people.json` | No | Tailscale login → person, for dashboard sign-in |
| `config/private-terms.txt` | No | Extra words and patterns that must never be committed: surnames, phone numbers, addresses, figures |

The main `.env` groups:

| Group | Settings |
|---|---|
| Model | `LLM_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_VISION_MODEL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` |
| Media | `ENABLE_VOICE_NOTES`, `ENABLE_IMAGES`, `ENABLE_DOCUMENTS`, `TRANSCRIBER`, `TRANSCRIBE_MODEL`, `IMAGE_RESOLUTION`, `MAX_ATTACHMENT_MB` |
| Behaviour | `FLUSH_IDLE_SECONDS`, `MIN_CONFIDENCE`, `DRY_RUN`, `CATCH_UP_MINUTES`, `READY_TIMEOUT_SECONDS`, `EXPIRE_PENDING_DAYS` |
| Dashboard | `DASHBOARD_PORT`, `DASHBOARD_USERS`, `DASHBOARD_URL`, `DASHBOARD_TAILSCALE` |
| Amazon | `SPAPI_LWA_CLIENT_ID`, `SPAPI_LWA_CLIENT_SECRET`, `SPAPI_REFRESH_TOKEN_EU`, `SPAPI_REFRESH_TOKEN_NA` |
| Backup | `BACKUP_PASSPHRASE`, `BACKUP_DIR`, `BACKUP_KEEP`, `B2_BUCKET`, `B2_KEY_ID`, `B2_APPLICATION_KEY` |
| Optional APIs | `WISE_API_TOKEN`, `TRELLO_API_KEY` / `TOKEN` / `BOARD_ID`, `QBO_*` |
| WhatsApp Web | `WA_WEB_VERSION`, `WA_WEB_VERSION_EXPIRES`: pin a build when an update breaks things |

Secrets go onto the server with `deploy/set-secret.sh`, which prompts for the value, so a
key never passes through a chat or the shell history.

## Keeping private details out of the repo

This repo is public. `.githooks/pre-push` runs `scripts/check-private.js` on every commit being
pushed and stops the push if a commit message, an added line or a file path carries something
private. It checks the real names in `config/team.json` and `config/chats.json`, the chat IDs,
everything in `config/private-terms.txt`, the value of every key and token in `.env`, and
patterns for API keys, private keys, UK mobile numbers, IP and email addresses. Placeholders
such as `example.com`, `1.2.3.4` and Ofcom's 07700 900xxx numbers are allowed. The report says
which rule matched, never the value. `npm install` turns the hook on
(`git config core.hooksPath .githooks`).

## Layout

```
src/
  index.js            the listener: intake → media → batching → extraction → approval
  team.js, config.js  who's who; env and chat allowlist
  whatsapp/           sessions, approval cards and replies, Business number, catch-up, ids
  media/              download, voice-note transcription, spreadsheets to text
  extract/            per-chat batching, the prompt, provider-agnostic extraction
  providers/          Gemini and Claude adapters behind one schema
  intake/             supplier group: sort pictures, invoices, bills, payment requests
  invoices/ bills/    read supplier invoices and courier bills into checked drafts
  wise/ quickbooks/   transfers to payments; exchange rates
  landing/            the records (store.js) and the cost engine (engine.js)
  amazon/             SP-API client and the daily shipment sync
  sellerboard/        the to-do list and import file that keep Sellerboard's costs right
  ranking/            search pages, rank readings, what counts as a big move
  tasks/ trello/      the task board and its two-way Trello copy
  notify/             the outbox and the cards it holds
  dashboard/          server, routes, one file per page under views/
  backup/             encrypted snapshot and B2 upload
scripts/              one file per npm command; check-private.js guards every push
.githooks/            pre-push: runs the privacy check
deploy/               systemd units and timers, push and setup scripts
test/                 node:test, mirroring src/
```

## Docs

- [docs/setup.md](docs/setup.md): keys, choosing a model, tuning, the dry run, going live
- [docs/whatsapp.md](docs/whatsapp.md): cards and replies, the Business number, noise
  control, media, keeping chats apart, whatsapp-web.js workarounds
- [docs/landing-costs.md](docs/landing-costs.md): orders, invoices, bills, payments,
  shipments, the cost engine, Sellerboard
- [docs/rankings.md](docs/rankings.md): how rankings are read and when a move is reported
- [docs/troubleshooting.md](docs/troubleshooting.md): what to check when something stops
- [DEPLOY.md](DEPLOY.md): running it on a VPS or a Raspberry Pi
- [ROADMAP.md](ROADMAP.md): what's next

## Risks, stated plainly

- **WhatsApp.** whatsapp-web.js drives a real WhatsApp Web session. It isn't an official
  API, and automating an account is against WhatsApp's terms. Bans target bulk unsolicited
  sending. This only reads allowlisted chats and only messages its owner, so the exposure is
  low but not zero.
- **Amazon.** Amazon's conditions of use restrict automated reading of its pages. The
  rankings check is kept to a short keyword list once a day, and a robot check is taken as
  the answer for that day, never worked around.
- **Data.** Chat text, voice notes and supplier documents go to Google or Anthropic, on
  paid-tier keys so they aren't used for training. A chat too sensitive for that stays off the
  allowlist.
