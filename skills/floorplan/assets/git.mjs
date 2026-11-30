#!/usr/bin/env node
// Git for the map's code-change agent, in one of the map's repos and nothing more: `look` reads a repo's state,
// `branch` starts a branch. Permission rules can only match command prefixes, and git options anywhere in the
// line can write files (--output) or run programs (-c, --ext-diff, --textconv), so the checks live here.
//
// usage: node floorplan/git.mjs look <repo> <status|diff|log|show|rev-parse|branch> [args…]
//        node floorplan/git.mjs branch <repo> <new branch> [<base>]
//        node floorplan/git.mjs change <repo> <add|commit|push|stash|reset|restore|checkout> [args…]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fail = (m) => { console.error(`✗ ${m}`); process.exit(2); };
const [verb, repo, ...rest] = process.argv.slice(2);

const repos = (JSON.parse(fs.readFileSync(path.join(here, 'graph.json'), 'utf8')).meta?.repos || []).map((r) => r.path);
if (!repos.includes(repo)) fail(`Not a repo of this map: ${repo}. Repos: ${repos.join(', ')}`);
const cwd = path.resolve(here, '..', repo);
// a repo's own config can still name programs for these; switch them off whatever it says
const safe = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '--no-pager'];
const LONG = ['--output', '--ext-diff', '--textconv', '--exec', '--upload-pack', '--receive-pack', '--config', '--git-dir', '--work-tree', '--namespace', '--no-index', '--repo'];
// git takes any unambiguous start of a long option (--out= for --output=), so a prefix of a refused one is refused too
const BAD = { test: (a) => /^-(c|o)/.test(a) || (a.startsWith('--') && a.split('=')[0].length >= 3 && LONG.some((o) => o.startsWith(a.split('=')[0]) || a.startsWith(o))) };
// the agent's Read rules keep it away from secrets; `git show HEAD:.env` must not get around them
const SECRET = /(^|[/:])\.env(\.|$)|\.(pem|key)$/;
const spawnText = (a) => execFileSync('git', [...safe, ...a], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS: '1' } }).split('\n').filter(Boolean);
const NAME = /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/;

let argv;
if (verb === 'look') {
  const [cmd, ...args] = rest;
  if (!['status', 'diff', 'log', 'show', 'rev-parse', 'branch'].includes(cmd)) fail('look runs status, diff, log, show, rev-parse or branch.');
  const bad = args.find((a) => BAD.test(a) || SECRET.test(a));
  if (bad) fail(`Not allowed: ${bad}`);
  if (cmd === 'branch' && !args.every((a) => ['--show-current', '--list', '-a', '-r', '-v', '-vv'].includes(a))) fail('branch only lists: --show-current, --list, -a, -r, -v.');
  argv = [...safe, cmd, ...(['diff', 'log', 'show'].includes(cmd) ? ['--no-ext-diff', '--no-textconv'] : []), ...args];
} else if (verb === 'branch') {
  const [name, base, extra] = rest;
  if (extra !== undefined || !NAME.test(name || '') || (base !== undefined && !NAME.test(base))) fail('branch <new branch> [<base>]: letters, digits, . _ / -');
  argv = [...safe, 'switch', '-c', name, ...(base ? [base] : [])];
} else if (verb === 'change') {
  const [cmd, ...args] = rest;
  if (!['add', 'commit', 'push', 'stash', 'reset', 'restore', 'checkout'].includes(cmd)) fail('change runs add, commit, push, stash, reset, restore or checkout.');
  const bad = args.find((a) => BAD.test(a) || SECRET.test(a));
  if (bad) fail(`Not allowed: ${bad}`);
  // a force push or a deleted remote branch can take away other people's commits
  if (cmd === 'push' && args.some((a) => /^(-f|--force|--mirror|--delete|-d|--prune|\+|:)/.test(a) || /^-[a-zA-Z]*f/.test(a))) fail('push without --force, --delete, --mirror, --prune or +/: refspecs.');
  if (cmd === 'push') {
    // one fixed form, so the destination is always a remote the repo already has: push <remote> [<branch>] [-u]
    const up = args.filter((a) => a === '-u' || a === '--set-upstream');
    const [to, branch, extra] = args.filter((a) => !up.includes(a));
    const remotes = spawnText(['remote']);
    if (!remotes.includes(to) || extra !== undefined || (branch !== undefined && !NAME.test(branch))) fail(`push <remote> [<branch>] [-u], where <remote> is one of: ${remotes.join(', ') || 'none'}`);
    argv = [...safe, 'push', ...(up.length ? ['-u'] : []), '--', to, ...(branch ? [branch] : [])];
  } else if (cmd === 'add') {
    // existing files by name: "add .", a folder or pathspec magic could stage a secret file nobody meant to commit
    if (!args.length || !args.every((a) => !a.startsWith('-') && !a.startsWith(':') && fs.statSync(path.resolve(cwd, a), { throwIfNoEntry: false })?.isFile() && path.resolve(cwd, a).startsWith(cwd + path.sep))) fail('add takes existing files by name.');
    argv = [...safe, 'add', '--', ...args];
  } else argv = [...safe, cmd, ...args];
} else fail('usage: git.mjs look <repo> <command> [args] | git.mjs branch <repo> <new branch> [<base>]');

spawn('git', argv, { cwd, stdio: 'inherit', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EXTERNAL_DIFF: '', GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS: '1' } }).on('exit', (code) => process.exit(code ?? 1));
