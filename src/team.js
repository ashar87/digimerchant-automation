/**
 * Who's who. The code only knows roles; the people's real names, and anything
 * about the business that shouldn't be public, live in config/team.json on the
 * server (gitignored). Without it, config/team.example.json is used: role names
 * only. Tests always use the example (TEAM_FILE in package.json).
 *
 *   owner    runs the business; approves tasks and gets every WhatsApp card
 *   partner  the operational partner; the shared task board is theirs
 *   va       the virtual assistant (PPC and listings)
 *   agent    the sourcing agent in China who arranges shipping and sends courier bills
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE = path.join(ROOT, 'config', 'team.example.json');

function load() {
  const own = process.env.TEAM_FILE ? path.resolve(ROOT, process.env.TEAM_FILE) : path.join(ROOT, 'config', 'team.json');
  const example = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
  const mine = fs.existsSync(own) ? JSON.parse(fs.readFileSync(own, 'utf8')) : {};
  return Object.freeze({ ...example, ...mine });
}

export const team = load();
