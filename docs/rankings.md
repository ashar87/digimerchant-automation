# Search rankings

Each morning at 07:15 the tracker reads where each product comes in Amazon's organic search
results for its keywords, in the UK, Germany and the US. When a product moves a lot, it
sends one WhatsApp message. The history is on the dashboard's Rankings page, which has a tab
per product line.

Code: [src/ranking/](../src/ranking/) and [scripts/rank-check.js](../scripts/rank-check.js).

## How a check works

1. Keywords are set on the Rankings page, per product. A product needs its ASIN to be looked
   for.
2. A headless Chromium opens a fresh private window per marketplace: not signed in, with the
   delivery postcode set to one in that country (otherwise amazon.de and amazon.com show
   results for the UK). The postcode is checked after it's set.
3. For each keyword, up to three results pages are read, eight seconds apart. Sponsored
   results are skipped, and the search stops once every watched product is found.
4. Each product gets a reading: found at a place (and page), not in the first *n*, or
   failed.

Readings are only ever added, never overwritten, so a failed re-run can't erase a good
reading from earlier the same day.

## When a move is reported

The bar rises with the place, because places near the top matter most
([src/ranking/changes.js](../src/ranking/changes.js)):

- a move of **3 places or more** that's also **at least half of the better place**
  (1 → 4 yes · 8 → 10 no · 10 → 15 yes · 40 → 50 no · 40 → 60 yes), or
- **10 places or more across the edge of page 1**, either way.

Each reading is compared with the one **last reported**, not with yesterday's, so a slow
slide is reported once it adds up and daily wobble never is. A product that isn't in the
results counts as one place below the last result read.

Results vary a little between windows. So a big move is checked again in a second private
window before it's believed, and the reading nearer the last reported one is kept.

## When Amazon turns a search away

| What happened | What the tracker does |
|---|---|
| A 503 or "results didn't load" | That marketplace's failed keywords are tried once more **25 minutes later**, in a new window. A retry result replaces a failed reading only. |
| Three searches in a row fail | That marketplace stops for this pass |
| A robot check (CAPTCHA) | That marketplace stops until tomorrow, with no retry. The tracker never tries to get past one. |
| A marketplace unread two checks running, or no check for 36 hours | The Inbox says so. One bad day is left alone. |

Each failed search saves a **picture of what Amazon showed** (JPEG, kept 14 days). The
Rankings page links to it beside "Not checked", so a refusal can be told apart from a broken
page.

## Running it by hand

```bash
npm run rank:check                     # every marketplace
npm run rank:check -- --market UK      # one
npm run rank:check -- --dry-run        # on a copy of the database; nothing saved or sent
npm run rank:check -- --no-retry       # skip the 25-minute retry
```

On the server, start the unit rather than the script, so it runs as the service user under
its memory cap (1.3 GB):

```bash
sudo systemctl start digimerchant-rankings && journalctl -u digimerchant-rankings -n 60
```

The unit allows 90 minutes, to cover the retry wait.

## Limits

Amazon's conditions of use restrict automated reading of its pages. The keyword list is kept
short and the check runs once a day. The browser isn't disguised and robot checks aren't
solved: a refusal is taken as the answer for that day. Refusals come and go by marketplace
from day to day, most likely because of the server's IP range.
