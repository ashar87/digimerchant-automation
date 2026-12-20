# Troubleshooting

Start with the journal. Every unit logs there:

```bash
journalctl -u digimerchant -n 100 --no-pager              # the listener
journalctl -u digimerchant-dashboard -n 50 --no-pager
journalctl -u digimerchant-rankings -n 60 --no-pager
journalctl -u digimerchant-amazon-sync -n 60 --no-pager
systemctl list-timers 'digimerchant*'                     # when each timer last ran and runs next
```

Stop and restart Chromium-backed units with `systemctl` only. It sends SIGINT, which closes
the browser and flushes buffered messages. A `kill -9` can corrupt the WhatsApp session.

## No cards are arriving

| Check | Look for |
|---|---|
| Is the listener up? | `systemctl status digimerchant`, and `ready` in the journal |
| Are the chats right? | `npm run verify`. A wrong ID fails silently. |
| Is it batching? | A card comes 90 seconds after a conversation goes quiet |
| Were they dropped? | Run with `DEBUG=1` to log what was dropped as low-confidence or a duplicate |
| Is it a dry run? | `DRY_RUN=true` sends nothing |

## Cards arrive in the self-chat, not from the Business number

The journal has a line `Business WhatsApp: <why>; cards go to your self-chat instead`.

- **It was unlinked from the phone** (it asked for a QR): run `npm run link:business` on the
  server and restart `digimerchant`.
- **It didn't start in time**: usually memory. Check `free -m` and the journal for OOM kills.
- **A browser profile lock**: a second start in the same process. Starting is now once per
  process; if this comes back, check that `start()` in `src/whatsapp/business.js` still
  returns the start already in progress.

## The listener won't start, or starts and hears nothing

- **Stuck at `attachEventListeners`, or "stuck page … store:false"**: a new WhatsApp Web
  build. The service exits after `READY_TIMEOUT_SECONDS` and systemd tries again, which
  often works. If it keeps failing, pin the last good build
  ([whatsapp.md](whatsapp.md#pinning-a-whatsapp-web-build)).
- **A QR in the journal**: the personal session was unlinked. Pair it again as in
  [DEPLOY.md](../DEPLOY.md#5-pair-whatsapp).
- **The browser profile is in use**: an old Chromium still holds it. Stop the unit and wait
  for it to exit. Stale lock files are cleared on start.

## A voice note was missed

You should have had an alert naming the sender and chat. Linked devices fetch media from the
phone, so if the phone was offline the download fails. If the alert never came, run
`npm run diagnose:media`: errors inside the WhatsApp page reach Node with an empty
message, and this script catches them in the page.

## Rankings say "Not checked"

Open **See what Amazon showed** beside it on the Rankings page.

- A "Sorry, something went wrong" or 503 page means Amazon refused that search. It was tried
  again 25 minutes later. If both failed, that's the answer for the day.
- A robot check means the marketplace waits until tomorrow, by design.
- A normal-looking page means Amazon changed its markup. Check the selectors in
  [src/ranking/amazon.js](../src/ranking/amazon.js).

## The dashboard says 403

It only answers through its Tailscale address, and only for logins in
`config/people.json`. A `curl` from the server itself gets 403 too. That's expected.

## A cost looks wrong

Open the batch on the Costs page and follow the working down to the source lines. The usual
causes, in order:

1. A payment allocated to the wrong order, or a missing QuickBooks rate ("rate pending")
2. A courier bill line on the wrong FBA shipment
3. Amazon's received count still climbing (the shipment isn't closed yet)
4. An estimate still standing in for a courier bill that hasn't arrived

`npm run landing:check -- --show <shipment>:<product>` prints the same working in the
terminal.

## Restoring a backup

```bash
npm run landing:backup -- --restore-latest restored.db             # newest snapshot from B2
npm run landing:backup -- --restore landing-<stamp>.db.enc restored.db
```

Both need `BACKUP_PASSPHRASE`. Stop the listener and the dashboard, move `data/landing.db`
aside, put the restored file in its place, and start them again.
