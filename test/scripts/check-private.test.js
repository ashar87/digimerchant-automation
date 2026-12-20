import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BUILT_IN, privateRules, scanLine, forbiddenPath } from '../../scripts/check-private.js';

function fakeProject() {
  const root = mkdtempSync(path.join(tmpdir(), 'check-private-'));
  mkdirSync(path.join(root, 'config'));
  writeFileSync(path.join(root, 'config/team.json'), JSON.stringify({ owner: 'Zelda', partner: 'Quincy', va: 'Bartholomew', agent: 'Ottoline' }));
  writeFileSync(path.join(root, 'config/chats.json'), JSON.stringify({
    watch: [{ id: '120363999888777@g.us' }],
    people: { Zelda: ['zeldy', 'me'], _comment: 'skip me' },
    files: [{ name: 'Secret Supplier Group' }]
  }));
  writeFileSync(path.join(root, 'config/private-terms.txt'), '# comment\nFakesurname\n/£\\s?999k/i\n');
  writeFileSync(path.join(root, '.env'), 'SOME_API_KEY=abcd1234efgh5678\nDRY_RUN=false\nSHORT_TOKEN=abc\n');
  return root;
}

test('names, nicknames, chat ids, terms and .env secrets are all caught', () => {
  const rules = privateRules(fakeProject());
  const hits = (line) => scanLine(line, rules);
  assert.deepEqual(hits('ask Quincy to pay'), ['real name of the partner']);
  assert.ok(hits('zeldy said so').includes('a nickname from chats.json'));
  assert.ok(hits('chat 120363999888777@g.us').includes('a WhatsApp chat id'));
  assert.ok(hits('posted in Secret Supplier Group').length);
  assert.ok(hits('Mr FAKESURNAME').length);
  assert.ok(hits('turnover £999k').length);
  assert.deepEqual(hits('key abcd1234efgh5678 here'), ['the value of SOME_API_KEY in .env']);
});

test('whole words only, and the report never contains the value', () => {
  const rules = privateRules(fakeProject());
  assert.deepEqual(scanLine('quincyfoo and zelda87', rules), []);
  assert.deepEqual(scanLine('me and false and abc', rules), []);
  for (const rule of rules) assert.ok(!/Quincy|abcd1234/.test(rule.label));
});

test('built-in patterns catch secrets and contact details but allow placeholders', () => {
  const hit = (line) => scanLine(line, BUILT_IN);
  // Fake values are split so this file doesn't trip the check itself.
  assert.ok(hit('call 079' + '12 345678').includes('UK mobile number'));
  assert.ok(hit('+4479' + '12345678').includes('UK mobile number'));
  assert.deepEqual(hit('447700900123@c.us'), []);
  assert.ok(hit('ssh debian@51.68' + '.1.2').includes('IP address'));
  assert.deepEqual(hit('http://127.0.0.1:3210 and ubuntu@1.2.3.4'), []);
  assert.ok(hit('mail someone@' + 'gmail.com').includes('email address'));
  assert.deepEqual(hit('owner@example.com, noreply@anthropic.com, 1203@g.us'), []);
  assert.ok(hit('sk-ant-api03-' + 'x'.repeat(40)).includes('Anthropic API key'));
  assert.ok(hit('-----BEGIN RSA ' + 'PRIVATE KEY-----').includes('private key block'));
});

test('private files are refused by path', () => {
  for (const f of ['.env', '.env.bak-notion', 'config/team.json', 'config/chats.json', 'config/private-terms.txt', 'data/automation.db', 'private/plan.html', 'dryrun.log'])
    assert.ok(forbiddenPath(f), f);
  for (const f of ['.env.example', 'config/team.example.json', 'src/team.js', 'docs/setup.md'])
    assert.ok(!forbiddenPath(f), f);
});
