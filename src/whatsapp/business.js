import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { log } from '../logger.js';
import { createWhatsAppClient, describeMessage } from './client.js';
import { widString } from './ids.js';

/**
 * The Business WhatsApp number as the bot's voice. Cards and replies go from it
 * to the owner's personal number, so they arrive as ordinary messages: unread, with
 * a notification. (In the self-chat WhatsApp counts them as his own, so already read.)
 *
 * Its own linked-device session, apart from the personal one, which still reads
 * the groups. Used only once `npm run link:business` has linked it; when it isn't
 * linked, can't start or drops, cards fall back to the self-chat.
 */
export const businessSessionPath = path.join(path.dirname(config.sessionPath), 'wa-session-business');
const MARKER = path.join(businessSessionPath, 'linked');

export const isBusinessLinked = () => fs.existsSync(MARKER);
export function markBusinessLinked(info) {
  fs.mkdirSync(businessSessionPath, { recursive: true });
  fs.writeFileSync(MARKER, JSON.stringify({ number: info?.wid?.user || null, name: info?.pushname || null, at: new Date().toISOString() }));
}
const unmarkBusinessLinked = () => fs.rmSync(MARKER, { force: true });

/**
 * approval: the approval flow (setOutlet, noteEcho, handleReply, isSelfChat, selfChatId, send).
 * onLost(reason): the linked session dropped after it was working.
 */
export function createBusinessLink({ approval, onLost }) {
  let client = null;
  let ready = false;
  let starting = null; // the start in progress or done, so a second one is never begun
  const ids = new Set(); // the Business number's own chat ids (…@c.us and …@lid), as the owner's side sees them

  /**
   * Starts it if linked; resolves once it's ready or has given up (never rejects).
   * The personal session's 'ready' fires again whenever WhatsApp Web reloads: a
   * start already under way or done is left as it is, not begun a second time.
   */
  function start() {
    if (!isBusinessLinked()) return Promise.resolve(false);
    if (starting) return starting;
    log.info('starting the Business WhatsApp…');
    starting = new Promise((resolve) => {
      let settled = false;
      let gaveUp = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const giveUp = async (why, { unlink = false } = {}) => {
        if (gaveUp) return;
        gaveUp = true;
        log.error(`Business WhatsApp: ${why}; cards go to your self-chat instead`);
        if (unlink) unmarkBusinessLinked();
        approval.setOutlet(null);
        ready = false;
        const c = client;
        client = null;
        starting = null; // a later start may try again
        done(false);
        await c?.destroy().catch(() => {});
        await approval.send(`⚠️ The Business WhatsApp ${why}, so cards are coming here to your self-chat for now.${unlink ? '\nTo link it again: npm run link:business on the server.' : ''}`).catch(() => {});
      };
      const timer = setTimeout(() => giveUp(`didn't connect within ${config.readyTimeoutSeconds}s`), config.readyTimeoutSeconds * 1000);

      client = createWhatsAppClient({
        sessionPath: businessSessionPath,
        name: 'Business WhatsApp',
        // A QR here means the link was removed on the phone: stop asking, say so.
        onQr: () => giveUp('is no longer linked', { unlink: true }),
        onDisconnected: (reason) => {
          if (!ready) return giveUp(`disconnected while starting (${reason})`);
          ready = false;
          approval.setOutlet(null);
          log.error('Business WhatsApp disconnected:', reason);
          onLost?.(reason);
        },
      });

      client.on('ready', async () => {
        const me = widString(client.info.wid);
        if (approval.isSelfChat(me)) return giveUp('is linked to your personal number, not the Business one', { unlink: true });
        ids.add(me);
        try {
          const lid = await client.pupPage.evaluate(() => {
            const u = window.require('WAWebUserPrefsMeUser').getMaybeMeLidUser?.();
            return u ? u._serialized || `${u.user}@${u.server}` : null;
          });
          if (lid) ids.add(lid);
        } catch (err) {
          log.warn(`could not look up the Business number's LID: ${err.message}`);
        }
        ready = true;
        approval.setOutlet({ client, to: approval.selfChatId() });
        log.ok(`Business WhatsApp connected as ${client.info.pushname} (${client.info.wid.user}): cards now come from it`);
        done(true);
      });

      // Only the chat with the owner matters; customers writing to the Business number are left alone.
      client.on('message_create', async (msg) => {
        try {
          const m = await describeMessage(msg);
          if (!approval.isSelfChat(m.chatId)) return;
          if (m.fromMe) {
            approval.noteEcho(m); // a card we just sent: its id lets a reply be matched to it
            return;
          }
          await approval.handleReply(msg, m);
        } catch (err) {
          log.error('Business WhatsApp message handler:', err.message);
        }
      });

      client.initialize().catch((err) => giveUp(`couldn't start (${err.message})`));
    });
    return starting;
  }

  return {
    start,
    isReady: () => ready,
    /** True for the owner's chat with the Business number, seen from their personal side. */
    isBusinessChat: (chatId) => ids.has(chatId),
    destroy: async () => {
      approval.setOutlet(null);
      await client?.destroy().catch(() => {});
    },
  };
}
