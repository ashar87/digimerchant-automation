# WhatsApp

The listener ([src/index.js](../src/index.js)) holds the WhatsApp sessions. It reads the
allowlisted chats and the supplier group, and it is the only process that sends messages.
The dashboard and the timers put messages in an outbox, and the listener delivers them.

```
team chats (allowlisted)                 supplier group
   text · voice notes                       invoices · courier bills · Wise messages
        ↓ voice → transcript                     ↓ see landing-costs.md
        ↓ batched per chat: 90 s of quiet = one conversation
Gemini or Claude → candidates with assignee, due date, confidence
        ↓ duplicates and low-confidence guesses dropped silently
card to the owner:  Y / N / E <new title>
        ↓ only on Y
task board (dashboard) ⇄ Trello
```

## Cards and replies

When a conversation goes quiet, the owner gets a card:

```
🔔 Task detected — Ops (group)

[A7] Raise and pay PO for 5,000 gold leaf booklets
👤 Partner   📅 Fri 28 Aug   🎯 high

💬 "can you get the PO raised and paid via Wise this week"

Reply to this message:  Y add · N skip · E <new title> edit & add
```

| Reply | What happens |
|---|---|
| `Y` (replying to the card) | Added to the task board, with a link back |
| `N` | Dropped |
| `E Chase supplier for PO confirmation` | Reworded, then added |
| `Y A7` / `N A7` | Decide by ref without replying |
| `Y all` / `N all` | Clear the whole pending queue |
| `pending` | List everything waiting |
| `Y #12` / `N #12` | Answer a dashboard question: link a shipment, accept a cost change |
| `W #12` | On a Sellerboard change: wait until Amazon closes the shipment |
| `help` | The list above |

Anything else is left alone. Unanswered cards expire after `EXPIRE_PENDING_DAYS`.

The dashboard's cards use the same replies: shipment closed, a shipment to link to an
order, a shortfall, a cost that moved more than 2%, a Sellerboard batch to type in, and a
big move in rankings.

## The Business number

In WhatsApp's "Message yourself" chat, everything the bot sends counts as your own message.
It never shows as unread and never notifies. So cards are sent from a second number, a
WhatsApp Business account linked as a second session, to the owner's personal number. They
arrive as ordinary unread messages, and replies to them work the same way.

- Link it once with `npm run link:business` (shows a QR), then restart the listener. The
  session lives in `data/wa-session-business`. A `linked` marker file there switches it on.
- If the Business session isn't linked, doesn't start within 90 seconds, or fails to send,
  cards fall back to the self-chat, so nothing is lost.
- If it asks for a QR during a normal start, it was unlinked from the phone. The marker is
  removed and a ⚠️ message goes to the self-chat.
- Only the chat between the two numbers is read. Customers who write to the Business number
  are left alone.
- It costs about 0.8 GB more memory, as a second Chromium.
- It's started once per process. WhatsApp Web sometimes reloads and fires `ready` again;
  a second start would hit the profile lock and fall back to the self-chat.

## What stops it being noisy

This decides whether anyone keeps using it:

- **Conversation batching.** Messages are grouped per chat and sent only after 90 seconds of
  quiet, or after 25 messages. "ok do that one first" is only a task in context.
- **A conservative prompt.** Status updates, opinions, shared numbers and vague intentions
  are listed as *not* tasks. "I finished the A+ content yesterday" must not become one.
- **A confidence floor.** Anything under `MIN_CONFIDENCE` (0.55) is dropped without a card.
- **Duplicate suppression.** Word-set fingerprints per chat over 14 days, so the same reorder
  discussed on Monday and Wednesday asks once.

Tuning knobs live in `.env`. The judgement lives in [src/extract/prompt.js](../src/extract/prompt.js).

## Media

**Voice notes** are transcribed first. The transcript then joins the conversation like any
other message: `VA (voice note): "..."`. Transcribing before extraction is deliberate:
both providers see identical input, the transcript is shown on the card where it can be
checked, and a bad transcription is visible rather than hidden inside a wrong task.
Transcripts are cached by message, so no audio is paid for twice.

Urdu, Roman Urdu, English and switching mid-sentence are handled. The prompt tells the model
to expect transcription errors: if a number or a name is central and looks garbled, it lowers
the confidence and says so rather than inventing a figure.

**If a voice note can't be downloaded, you're told.** Linked devices don't hold media: the
phone re-uploads it, and if the phone is offline the download fails. Downloads are retried
three times, then an alert names the sender and chat, at most once per chat per 15 minutes.

WhatsApp voice notes are OGG/Opus, while Google documents OGG Vorbis. If a native attempt is
rejected, the audio is re-encoded to MP3 with ffmpeg and tried once more
(`AUDIO_FFMPEG_FALLBACK`).

**Images and documents** in team chats are off (`ENABLE_IMAGES=false`,
`ENABLE_DOCUMENTS=false`), because task capture doesn't need them. When on, images go to the
vision model with their caption and surrounding chat, PDFs as documents, and spreadsheets as
a text table capped at 60 rows a sheet. An attachment alone is never a task: there must
still be an ask. The supplier group ignores these switches: its documents are always read.

Video, stickers, locations and contacts are ignored. Anything over `MAX_ATTACHMENT_MB` is
skipped with a log line.

## Keeping chats apart

Chats differ in how sensitive they are. The VA's chats are execution work. The direct chat
with the partner also carries supplier pricing, margins and product research that is kept
from the VA.

- **Routing is by chat, never by topic.** Which chat a message came from is a fact; whether
  a task is sensitive would be a judgement, and one wrong call would be permanent and silent.
- **The task board and its Trello copy are shared with the owner and partner only.** The VA
  gets their work over WhatsApp as before.

## Catching up after downtime

On start, the listener reads back over each watched chat to the last message it saw
(`src/whatsapp/recover.js`). Missed messages go through the same pipeline, and the owner
is told how many were recovered. `CATCH_UP_MINUTES` adds a fixed window on top.

## whatsapp-web.js workarounds

WhatsApp Web changes its internals and the library follows behind. These broke against
builds in late 2026 and are worked around here rather than waited on:

| Broken | Symptom | Worked around by |
|---|---|---|
| `msg.id._serialized` | undefined, which broke dedupe, the transcript cache, reply-to-approve and media | [src/whatsapp/ids.js](../src/whatsapp/ids.js) builds the key from `{fromMe, remote, id}` |
| `Msg.get()` / `getMessagesById()` | throws a minified `r`; breaks `getMessageById()` | [src/whatsapp/media.js](../src/whatsapp/media.js) matches the loaded collection on the message hash |
| `client.getChats()` | one unserialisable chat rejects the whole list | [scripts/list-chats.js](../scripts/list-chats.js) reads the raw collection, skipping bad entries |
| Self-chat left read | the bot's cards marked the self-chat read | it's marked unread again after each message |
| Start hangs at `attachEventListeners` | a "What's new" page on a new build | the error is logged; the service exits after `READY_TIMEOUT_SECONDS` and systemd restarts it |

`npm run diagnose:media` is the tool for the next one. It catches errors inside the page and
serialises them there: errors thrown in page context reach Node with an empty message.

### Pinning a WhatsApp Web build

If a new WhatsApp Web build breaks the library (the start log says
`stuck page … store:false`), pin the last good one:

1. Get that build's HTML from the [wppconnect-team/wa-version](https://github.com/wppconnect-team/wa-version)
   archive. Check it loads only WhatsApp's own files, then save it as
   `data/wa-web/<version>.html`.
2. Set `WA_WEB_VERSION=<version>` and `WA_WEB_VERSION_EXPIRES` (from the archive's
   `versions.json`), then restart. The Inbox warns two weeks before the pin expires.
3. Remove the pin once a library release supports the current build.
