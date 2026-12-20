# Setup

About 20 minutes the first time, plus a day's dry run. Once it's tuned, move it to a server
with [DEPLOY.md](../DEPLOY.md).

## 1. Choose a model

`LLM_PROVIDER` switches between **Gemini** (default) and **Claude**. Both handle text,
images and PDFs. The difference is audio:

|                    | Gemini | Claude |
|--------------------|--------|--------|
| Text, images, PDFs | ✅ | ✅ |
| Voice notes        | ✅ natively | ❌ needs a separate transcriber |

With `LLM_PROVIDER=anthropic`, set `TRANSCRIBER=whisper-local` (whisper.cpp on the same
machine) for voice notes. It's also the most private option, since the audio never leaves
the box.

Either way the running cost is pennies a day: this is a small classifier, not a reasoning
job.

> **Enable billing on the Gemini key before you start.** On Google's free tier your content
> may be used to improve Google's products, and human reviewers can see it. Ops chats carry
> supplier pricing and margins.

Each job has its own model setting because each fails in a different way:

| Job | Setting | Why |
|---|---|---|
| Plain chat | `GEMINI_MODEL` | A Flash-tier model is enough |
| Screenshots and PDFs | `GEMINI_VISION_MODEL` | Point this at a Pro-tier model. Dense Seller Central tables are where a Flash tier misreads a small figure, and a misread number becomes a wrong task. Attachments are rare, so this costs little. |
| Voice notes | `TRANSCRIBE_MODEL` | Flash is usually fine. Test it on your own audio. |

Model IDs change often, so don't trust the defaults. `npm run models` lists what's live on
your key.

## 2. Keys and team

```bash
cp .env.example .env
cp config/team.example.json config/team.json
```

In `.env`, set `GEMINI_API_KEY` at the least. Every other setting is explained in the file.

In `config/team.json`, put the real name against each role. These names go on task
assignees, the dashboard's "who are you" list, and the prompt. `business` and `people` are
two lines of prose the model reads about the business and who does what. Both files are
gitignored.

If you push to a public repo, also create `config/private-terms.txt` (gitignored) with any
surnames, phone numbers, addresses or figures that must never be committed, one per line or as
`/regex/`. The pre-push hook checks for them, the names above and your `.env` secrets; run
`npm run check:private` to scan everything at any time.

## 3. Pick the chats to watch

```bash
npm run chats
```

Scan the QR from **WhatsApp → Settings → Linked devices → Link a device**. The command
prints every group and DM with its ID, then exits. Nothing is stored or sent.

```bash
cp config/chats.example.json config/chats.json
npm run verify
```

Paste in only the chats you want read. Every other chat is invisible: the allowlist is
checked before a message is looked at, let alone downloaded. `npm run verify` confirms
each ID exists, because a wrong ID fails silently: the listener reports "watching 2 chats"
and then never sees a message.

Each chat entry has:

- `context`: a few sentences about who's in it and what it's for. It goes into the prompt,
  and it's the biggest single lever on detection quality.
- `assignAllTo` (optional): every task from this chat goes to this person.
- `unknownAssignee` (optional): a name the model returns that isn't on the roster is mapped
  to this person. Use it for a chat where the partner is accountable for someone who isn't
  on the board. State the same rule in `context` so the model applies it too.

`people` maps the names people use in chat to the names on the board, and `files` lists the
supplier group(s) read for documents rather than tasks
([landing-costs.md](landing-costs.md#the-supplier-group)).

## 4. Tune it offline

This is the step worth an hour. Nothing here touches WhatsApp:

```bash
npm run replay samples/example.txt                          # a text export
npm run replay -- samples/example.txt --both                # Gemini and Claude side by side
npm run replay -- --audio ~/Downloads/voice-note.ogg        # a real voice note: transcript, then tasks
npm run replay -- samples/example.txt --image ~/Desktop/shot.png
```

Export a few real voice notes and run them through. That's the only way to learn whether
transcription copes with your accents and product names.

## 5. Dry run for a day

```bash
npm run dry 2>&1 | tee -a dryrun.log
```

The listener watches the real chats and logs every task it *would* have asked about. No
messages are sent and nothing is saved to the board. Model calls still happen, because they
are the thing being tested.

- Only messages that arrive after it starts are seen (`CATCH_UP_MINUTES=0`).
- A conversation is read after 90 seconds of quiet (`FLUSH_IDLE_SECONDS`), so expect a lag.
- Ctrl-C flushes anything buffered and closes the browser cleanly.

Then:

```bash
npm run report -- --since 09:00
```

Judge it on two questions. Did it miss anything you'd have wanted? Did it raise anything
you'd have been annoyed by? Misses usually mean a chat's `context` is too thin. Noise usually
means raising `MIN_CONFIDENCE`, or tightening "What is NOT a task" in
[src/extract/prompt.js](../src/extract/prompt.js).

## 6. Go live

```bash
npm run reset:queue
```

Do this before the first real day. A dry run still records candidates and their duplicate
fingerprints, so going straight live would hand you a backlog of cards and silently suppress
anything the dry run saw for 14 days. Cached transcripts are kept.

Set `DRY_RUN=false`, then `npm start`. To have cards arrive as normal unread messages, link
a second number with `npm run link:business` ([whatsapp.md](whatsapp.md#the-business-number)).

For the dashboard, `npm run dashboard` serves it on http://127.0.0.1:3210. To reach it from
other devices, use Tailscale ([DEPLOY.md](../DEPLOY.md)).
