/**
 * Links the Business WhatsApp number as a second linked device, so the bot's
 * cards come from it (see src/whatsapp/business.js). Run once on the server:
 *
 *   npm run link:business
 *
 * then on the Business phone: WhatsApp Business → Settings → Linked devices →
 * Link a device, and scan the QR shown here. Restart the listener afterwards.
 * To go back to the self-chat, delete data/wa-session-business/linked and restart.
 */
import { createWhatsAppClient } from '../src/whatsapp/client.js';
import { businessSessionPath, markBusinessLinked } from '../src/whatsapp/business.js';
import { log } from '../src/logger.js';

log.info('Scan the QR with the Business phone (WhatsApp Business → Settings → Linked devices → Link a device).');
const client = createWhatsAppClient({ sessionPath: businessSessionPath, name: 'Business WhatsApp' });

client.on('ready', async () => {
  markBusinessLinked(client.info);
  log.ok(`linked ${client.info.pushname} (${client.info.wid.user}). Now restart the listener: sudo systemctl restart digimerchant`);
  await client.destroy().catch(() => {});
  process.exit(0);
});

client.initialize();
