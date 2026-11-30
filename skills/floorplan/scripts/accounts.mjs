#!/usr/bin/env node
// Who may sign in to the map, and with which role: floorplan/accounts.json keeps each login, its role and a scrypt
// hash of its password (never the password). Without that file the map has no sign-in.
//
// usage: node accounts.mjs [root] add <login> <manager|developer>   (asks for the password twice, without echo)
//        node accounts.mjs [root] remove <login>
//        node accounts.mjs [root] list
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mapDir } from './lib/common.mjs';

const argv = process.argv.slice(2);
const root = path.resolve(argv[0] && !['add', 'remove', 'list'].includes(argv[0]) ? argv.shift() : '.');
const [cmd, login, role] = argv;
const file = path.join(mapDir(root), 'accounts.json');
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { users: [] }; } };
const write = (d) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(d, null, 2) + '\n'); };
const fail = (m) => { console.error(`✗ ${m}`); process.exit(1); };

/** scrypt$N$r$p$salt$hash, the format serve.mjs checks. */
export function hashPassword(password, { N = 16384, r = 8, p = 1 } = {}) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

// the password comes from the terminal without echo; piped input (for scripts and tests) is read as lines
let piped = null;
async function askPassword(prompt) {
  if (!process.stdin.isTTY) {
    piped ??= fs.readFileSync(0, 'utf8').split(/\r?\n/);
    return piped.shift() ?? '';
  }
  return new Promise((resolve) => {
    const tty = true;
    process.stdout.write(prompt);
    if (tty) process.stdin.setRawMode(true);
    let s = '';
    const on = (d) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { process.stdin.off('data', on); if (tty) process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); return resolve(s); }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f') s = s.slice(0, -1); else s += ch;
      }
    };
    process.stdin.resume();
    process.stdin.on('data', on);
  });
}

const d = read();
if (cmd === 'list') {
  if (!d.users.length) console.log('No accounts: the map opens without sign-in.');
  for (const u of d.users) console.log(`${u.login}  ${u.role}`);
} else if (cmd === 'remove') {
  if (!d.users.some((u) => u.login === login)) fail(`No account ${login}.`);
  d.users = d.users.filter((u) => u.login !== login);
  write(d);
  console.log(`✓ removed ${login}${d.users.length ? '' : ' (no accounts left: the map opens without sign-in)'}`);
} else if (cmd === 'add') {
  if (!/^[\w.@-]{2,64}$/.test(login || '')) fail('Give a login: letters, digits, . _ - @');
  if (!['manager', 'developer'].includes(role)) fail('The role is manager or developer.');
  const a = await askPassword(`Password for ${login}: `);
  const b = await askPassword('Again: ');
  if (a !== b) fail('The passwords differ.');
  if (a.length < 8) fail('Use at least 8 characters.');
  d.users = [...d.users.filter((u) => u.login !== login), { login, role, hash: hashPassword(a) }];
  write(d);
  console.log(`✓ ${login} (${role}) can sign in.`);
} else {
  fail('usage: accounts.mjs [root] add <login> <manager|developer> | remove <login> | list');
}
