import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'floorplan', 'assets', 'git.mjs');
let root;
const git = (...a) => spawnSync('git', a, { cwd: path.join(root, 'app'), encoding: 'utf8' });
const run = (...a) => spawnSync(process.execPath, [path.join(root, 'floorplan', 'git.mjs'), ...a], { cwd: root, encoding: 'utf8' });

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-git-'));
  fs.mkdirSync(path.join(root, 'floorplan'));
  fs.copyFileSync(WRAPPER, path.join(root, 'floorplan', 'git.mjs'));
  fs.writeFileSync(path.join(root, 'floorplan', 'graph.json'), JSON.stringify({ meta: { repos: [{ path: 'app' }] } }));
  fs.mkdirSync(path.join(root, 'app'));
  git('init', '-q', '-b', 'dev'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(root, 'app', 'a.txt'), 'a\n'); fs.writeFileSync(path.join(root, 'app', '.env'), 'SECRET=1\n');
  git('add', '-A'); git('commit', '-qm', 'one');
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('git.mjs looks at a repo of the map and starts a branch with a plain name', () => {
  assert.equal(run('look', 'app', 'branch', '--show-current').stdout.trim(), 'dev');
  assert.equal(run('look', 'app', 'log', '--oneline').status, 0);
  assert.equal(run('branch', 'app', 'feature/URB-1', 'dev').status, 0);
  assert.equal(git('branch', '--show-current').stdout.trim(), 'feature/URB-1');
});

test('git.mjs refuses other repos, other commands and options that write files, run programs or read secrets', () => {
  const out = path.join(root, 'written.txt');
  for (const a of [
    ['look', '..', 'status'], ['look', 'app', 'push'], ['look', 'app', 'commit'],
    ['look', 'app', 'diff', `--output=${out}`], ['look', 'app', 'diff', `--out=${out}`], ['look', 'app', 'diff', '--ext-d'], ['look', 'app', 'log', '-c', 'x'], ['look', 'app', 'diff', '--ext-diff'],
    ['look', 'app', 'diff', '--no-index', '/etc/hosts', 'a.txt'], ['look', 'app', 'show', 'HEAD:.env'],
    ['look', 'app', 'branch', '-D', 'dev'], ['branch', 'app', '--force'], ['branch', 'app', 'x', 'dev', 'extra'],
  ]) assert.equal(run(...a).status, 2, a.join(' '));
  assert.ok(!fs.existsSync(out));
});

test('git.mjs change commits, stashes, resets, restores and pushes, but never force-pushes', () => {
  const remote = path.join(root, 'remote.git');
  spawnSync('git', ['init', '-q', '--bare', remote]); git('remote', 'add', 'origin', remote);
  fs.writeFileSync(path.join(root, 'app', 'a.txt'), 'b\n');
  assert.equal(run('change', 'app', 'add', 'a.txt').status, 0);
  assert.equal(run('change', 'app', 'commit', '-m', 'two').status, 0);
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'two');
  assert.equal(run('change', 'app', 'push', '-u', 'origin', 'HEAD').status, 0);
  fs.writeFileSync(path.join(root, 'app', 'a.txt'), 'c\n');
  assert.equal(run('change', 'app', 'stash').status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'app', 'a.txt'), 'utf8'), 'b\n');
  assert.equal(run('change', 'app', 'reset', '--hard', 'HEAD~1').status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'app', 'a.txt'), 'utf8'), 'a\n');
  for (const a of [['push', '--force'], ['push', '-f'], ['push', '-uf', 'origin'], ['push', 'origin', '+HEAD'], ['push', 'origin', ':dev'], ['push', '--delete', 'origin', 'dev'], ['add', '.env'], ['add', '-A'], ['add', '.'], ['add', '*.txt'], ['push', 'https://evil.example/x.git', 'HEAD'], ['push', '--repo=https://evil.example/x.git'], ['push', '--rep=x'], ['push', '--repo', 'https://evil.example/x.git', 'origin'], ['push', 'origin', 'https://evil.example/x.git'], ['add', ':/'], ['add', '../floorplan/git.mjs'], ['add', 'no-such-file'], ['look', 'app', 'diff', '--ou=x'], ['rebase', 'dev']])
    assert.equal(run('change', 'app', ...a).status, 2, a.join(' '));
});
