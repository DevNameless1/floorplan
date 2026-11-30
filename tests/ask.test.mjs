// Asking questions on the map: serve.mjs runs the Claude Code CLI or Codex on the person's own sign-in,
// read-only, and turns their event stream into progress lines and an answer board. Stand-in CLIs
// (fixtures/fake-cli) record what they were given, so these run without either one installed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { REPO, shopApp, run, cleanup } from './helpers.mjs';

const FAKE = path.join(REPO, 'tests', 'fixtures', 'fake-cli');
let root;
const servers = [];

/** Starts the map's server with these environment overrides; returns { base, token, page, log }. */
async function serve(env) {
  const log = path.join(root, `fake-${servers.length}.log`);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [path.join(root, 'floorplan', 'serve.mjs'), '--port', String(port), '--no-open'], {
    cwd: root, env: { ...process.env, FLOORPLAN_NO_PROMPTS: '1', FLOORPLAN_ENGINE: '', FAKE_LOG: log, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  const base = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server didn't start: ${out}`)), 20000);
    server.stdout.on('data', (d) => { out += d; const m = /Floorplan: (http:\/\/\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } });
    server.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
  });
  const html = await (await fetch(base + '/')).text();
  const page = JSON.parse(/window\.FLOORPLAN_SERVER=(\{.*?\});/.exec(html)[1]);
  return { base, token: page.token, page, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

/** Asks one question and returns its server-sent events as [{ event, data }]. */
async function ask(s, question, session, mode, extra = {}) {
  const r = await fetch(s.base + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-floorplan-token': s.token }, body: JSON.stringify({ question, session, mode, ...extra }) });
  return (await r.text()).split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (\w+)/.exec(b)[1], data: JSON.parse(/^data: (.*)$/m.exec(b)[1]) }));
}
const pick = (events, name) => events.filter((e) => e.event === name).map((e) => e.data);

// built "by Claude Code" whichever agent runs the tests, so the engine order below is predictable
before(() => { root = shopApp(); run('scan.mjs', root); run('build.mjs', root, '--no-claude-md', '--agent', 'claude'); });
after(async () => {
  // wait for the servers to exit first: on Windows their working folder can't be removed while they run
  await Promise.all(servers.filter((s) => s.exitCode === null).map((s) => new Promise((resolve) => { s.once('exit', resolve); s.kill(); })));
  cleanup(root);
});

test('with only Codex installed, questions run through Codex, read-only and out of its history', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(root, 'no-such-cli'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  assert.equal(s.page.engine, 'codex');
  assert.equal(s.page.cli, true);

  const events = await ask(s, 'How do refunds work?');
  assert.deepEqual(pick(events, 'progress').map((p) => p.text), ['Searching the map for "refund"', 'Reading shop-api/routes/orders.js']);
  const [answer] = pick(events, 'answer');
  assert.equal(answer.title, 'Refunds');
  assert.deepEqual(answer.items.map((i) => i.id), ['f:shop-api/routes/orders.js']);
  assert.match(answer.session, /^[0-9a-f]{16}$/);

  const [call] = s.calls();
  const flag = (name) => call.args[call.args.indexOf(name) + 1];
  assert.equal(call.args[0], 'exec');
  assert.equal(flag('--sandbox'), 'read-only');
  assert.ok(call.args.includes('--ephemeral'), 'nothing is saved to the Codex history');
  // Node runs serve.mjs from its real path, and on macOS the temp folder /var/… is really /private/var/…
  assert.equal(fs.realpathSync(flag('-C')), fs.realpathSync(root));
  assert.match(call.input, /How do refunds work\?/);
  assert.match(call.input, /node floorplan\/query\.mjs/);
});

test('Codex gets an answer schema it accepts: every property required, nothing extra', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(root, 'no-such-cli'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  await ask(s, 'What is this?');
  const { schema } = s.calls()[0];
  const check = (node, where) => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, where);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), where);
      for (const [k, v] of Object.entries(node.properties)) check(v, `${where}.${k}`);
    }
    if (node.type === 'array') check(node.items, `${where}[]`);
  };
  check(schema, 'answer');
  assert.ok(schema.required.includes('steps') && schema.required.includes('followups'));
});

test('a Codex follow-up carries the conversation so far', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(root, 'no-such-cli'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  const [first] = pick(await ask(s, 'How do refunds work?'), 'answer');
  const [second] = pick(await ask(s, 'Who can ask for one?', first.session), 'answer');
  assert.equal(second.session, first.session);
  const calls = s.calls();
  assert.doesNotMatch(calls[0].input, /Earlier in this conversation/);
  assert.match(calls[1].input, /Earlier in this conversation:\nQ: How do refunds work\?\nA: Refunds go through/);
  // an unknown session starts a fresh conversation
  const [other] = pick(await ask(s, 'Start over', 'not-a-session'), 'answer');
  assert.notEqual(other.session, first.session);
  assert.doesNotMatch(s.calls()[2].input, /Earlier in this conversation/);
});

test('the model and effort picked on the page reach the CLI, and nothing else does', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  await ask(s, 'How do refunds work?', undefined, undefined, { model: 'sonnet', effort: 'high' });
  await ask(s, 'How do refunds work?', undefined, undefined, { model: '--dangerously-skip-permissions', effort: 'huge' });
  const [picked, junk] = s.calls();
  assert.equal(picked.args[picked.args.indexOf('--model') + 1], 'sonnet');
  assert.equal(picked.args[picked.args.indexOf('--effort') + 1], 'high');
  assert.ok(!junk.args.includes('--model') && !junk.args.includes('--effort') && !junk.args.includes('--dangerously-skip-permissions'));
});

test('a signed-out Codex says so, so the map can tell the person to sign in', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(root, 'no-such-cli'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  const [failure] = pick(await ask(s, 'SIGNED-OUT question'), 'failure');
  assert.equal(failure.code, 'not_logged_in');
  assert.equal(pick(await ask(s, 'SIGNED-OUT again'), 'answer').length, 0);
});

test('the Claude Code CLI comes first for a map Claude built, with read-only tools, and follow-ups resume', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  assert.equal(s.page.engine, 'claude');
  const events = await ask(s, 'How do refunds work?');
  assert.deepEqual(pick(events, 'progress').map((p) => p.text), ['Reading the map overview', 'Reading shop-api/routes/orders.js']);
  const [answer] = pick(events, 'answer');
  assert.equal(answer.session, 'test-session');
  await ask(s, 'And then?', answer.session);
  const [first, second] = s.calls();
  assert.ok(first.args.includes('-p'));
  assert.deepEqual(first.args.slice(first.args.indexOf('--allowedTools') + 1), ['Bash(node floorplan/query.mjs:*)', 'Read', 'Grep', 'Glob']);
  assert.ok(first.args.slice(first.args.indexOf('--disallowedTools') + 1).includes('Read(floorplan/index.html)'), 'the generated map page is off limits');
  // none of the person's MCP servers: the empty config arrives as one argument, exactly, on every platform
  assert.ok(first.args.includes('--strict-mcp-config'), 'only the MCP servers given here');
  assert.equal(first.args[first.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.deepEqual(JSON.parse(first.args[first.args.indexOf('--mcp-config') + 1]), { mcpServers: {} });
  assert.ok(second.args.includes('--strict-mcp-config') && second.args.includes('--mcp-config'), 'follow-ups too');
  assert.equal(first.input, 'How do refunds work?');
  assert.equal(second.args[second.args.indexOf('--resume') + 1], 'test-session');
});

test('a person with many MCP servers still gets answers: Claude Code is started with none of them', async () => {
  const s = await serve({ FAKE_MANY_MCP: '1', FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  const events = await ask(s, 'How do refunds work?');
  assert.deepEqual(pick(events, 'failure'), []);
  assert.equal(pick(events, 'answer')[0]?.title, 'Refunds');
  // the same for the other kinds of request: a new guided flow
  const flow = await fetch(s.base + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-floorplan-token': s.token }, body: JSON.stringify({ question: 'Show checkout', mode: 'flow' }) });
  assert.doesNotMatch(await flow.text(), /Prompt is too long/);
  for (const call of s.calls()) assert.equal(call.args[call.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
});

test('--engine picks one CLI and never falls back to the other', async () => {
  const s = await serve({ FLOORPLAN_ENGINE: 'codex', FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  assert.equal(s.page.cli, false);
  assert.equal(s.page.want, 'codex');
  const [failure] = pick(await ask(s, 'Anything?'), 'failure');
  assert.equal(failure.code, 'cli_missing');
  assert.match(failure.message, /Codex not found/);
});

// Windows: a newer npm install of Claude Code has the real program at <npm>/node_modules/@anthropic-ai/claude-code/bin/claude.exe, no cli.js, and only
// shell shims beside it (the extensionless "claude" that `where claude` lists first, and claude.cmd), which can't be spawned. The server must use the real program.
test('on Windows, a Claude Code npm install with only bin/claude.exe is found and run (not the shell shim)', { skip: process.platform !== 'win32' }, async () => {
  const npm = path.join(root, 'fake-npm');
  const pkg = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(npm, 'claude'), '#!/bin/sh\n'); // the shim: a text file that can't be run
  const fakeExe = path.join(pkg, 'claude.exe');
  fs.copyFileSync(process.execPath, fakeExe); // a program that answers --version (a copy, not a link: a link can't be removed afterwards on some Windows runners)
  fs.chmodSync(fakeExe, 0o666); // the copy keeps Node's read-only flag, which stops the folder being cleaned up
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(npm, 'claude'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  assert.equal(s.page.engine, 'claude');
  assert.equal(s.page.version, process.version);
});

test('a council runs four read-only experts at once, then a summary with no tools that reads only their answers', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  const events = await ask(s, 'Add refunds by card', undefined, 'council');
  const final = pick(events, 'answer').find((a) => a.council);
  assert.deepEqual(Object.keys(final.roles), ['programmer', 'analyst', 'risks', 'tester']);
  assert.equal(final.roles.risks.title, 'risk manager');
  assert.equal(final.summary.title, 'Summary');
  // each expert's answer is sent as soon as it's ready, tagged with its role
  assert.deepEqual(pick(events, 'answer').filter((a) => a.role).map((a) => a.role).sort(), ['analyst', 'programmer', 'risks', 'tester']);
  const calls = s.calls();
  assert.equal(calls.length, 5);
  const summary = calls.find((c) => c.args[c.args.indexOf('--tools') + 1] === '');
  assert.ok(!summary.args.includes('--allowedTools'), 'the summary may use nothing');
  assert.equal(summary.args[summary.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.match(summary.input, /## Programmer\nThe programmer view/);
  assert.match(summary.input, /## Tester\nThe tester view/);
  for (const c of calls.filter((c) => c !== summary)) {
    assert.equal(c.input, 'Add refunds by card');
    assert.ok(!c.args[c.args.indexOf('--tools') + 1].includes('Edit'), 'experts only read');
    assert.doesNotMatch(c.args[c.args.indexOf('--append-system-prompt') + 1], /view of/, "experts don't see each other's answers");
  }
});

test('a council keeps going when an expert or the summary fails, and fails only when every expert does', async () => {
  const one = await serve({ FAKE_FAIL: 'You are the tester', FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  let final = pick(await ask(one, 'Add refunds', undefined, 'council'), 'answer').find((a) => a.council);
  assert.equal(final.roles.tester.error, 'Something went wrong');
  assert.equal(final.roles.programmer.title, 'programmer');
  assert.equal(final.summary.title, 'Summary');
  assert.match(one.calls().at(-1).input, /## Tester\n\(no answer: Something went wrong\)/);

  const summary = await serve({ FAKE_FAIL: 'You have no tools', FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  final = pick(await ask(summary, 'Add refunds', undefined, 'council'), 'answer').find((a) => a.council);
  assert.equal(final.summary.error, 'Something went wrong');
  assert.equal(Object.values(final.roles).filter((r) => r.title).length, 4);

  const all = await serve({ FAKE_FAIL: 'Focus on', FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  const events = await ask(all, 'Add refunds', undefined, 'council');
  assert.equal(pick(events, 'answer').length, 0);
  assert.ok(pick(events, 'failure').some((f) => !f.role), 'one failure for the whole council');
  assert.equal(all.calls().length, 4, 'no summary of nothing');
});

test('a council needs Claude Code: on Codex it is refused', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(root, 'no-such-cli'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
  const events = await ask(s, 'Add refunds', undefined, 'council');
  assert.match(pick(events, 'failure')[0].message, /Claude Code/);
  assert.equal(pick(events, 'answer').length, 0);
});

test("a change planned from a council carries the experts' answers whole", async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  const request = 'Add refunds\n\n' + '## Programmer\n' + 'x'.repeat(9000);
  await ask(s, request, undefined, 'propose');
  assert.equal(s.calls()[0].input, request);
});

test('a proposed change may look at git only through the checked wrapper, and not start a branch', async () => {
  const s = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  await ask(s, 'Add refunds', undefined, 'propose');
  const { args } = s.calls()[0];
  assert.ok(args[args.indexOf('--tools') + 1].split(',').includes('Bash'));
  const allowed = args.slice(args.indexOf('--allowedTools') + 1);
  assert.ok(allowed.includes('Bash(node floorplan/git.mjs look:*)'), allowed.join(' '));
  assert.ok(!allowed.some((r) => /^Bash\(git|git\.mjs (branch|change)/.test(r)), 'no rule on git itself, no branch before approval');
});

test('an approved proposal can still be applied after the map server restarts', async () => {
  const first = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  const [p] = pick(await ask(first, 'Add refunds', undefined, 'propose'), 'answer');
  assert.equal(p.edits.length, 1);
  servers.at(-1).kill();
  const again = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
  const events = await ask(again, 'Add refunds', p.session, 'apply');
  assert.deepEqual(pick(events, 'failure'), []);
  const { args } = again.calls()[0];
  assert.ok(args.some((a) => a.startsWith('Edit(/') && a.endsWith('shop-api/routes/orders.js)')), 'Edit only the approved file');
  assert.match(pick(await ask(again, 'Add refunds', p.session, 'apply'), 'failure')[0].message, /no longer known/, 'one Apply per proposal');
});
