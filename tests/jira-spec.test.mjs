// Jira on the map: every issue a JQL names (Jira pages through them), kept fresh by Update floorplan, and the two
// checks the agent runs from the Jira panel: the issue against its Confluence spec, and that spec against the code.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { REPO, shopApp, run, cleanup } from './helpers.mjs';

const FAKE = path.join(REPO, 'tests', 'fixtures', 'fake-cli');
let root, jira, jiraUrl, home;
const servers = [];
const seen = [];

before(async () => {
  root = shopApp();
  run('scan.mjs', root); run('build.mjs', root, '--no-claude-md', '--agent', 'claude');
  // a Jira with 250 issues that answers at most 100 per page, as Jira Server does
  jira = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push({ path: u.pathname, auth: req.headers.authorization });
    const at = +u.searchParams.get('startAt') || 0, max = Math.min(+u.searchParams.get('maxResults') || 50, 100);
    const issues = Array.from({ length: Math.max(0, Math.min(max, 250 - at)) }, (_, i) => ({ key: `URB-${at + i + 1}`, fields: { summary: `Task ${at + i + 1}`, status: { name: 'Open', statusCategory: { key: 'new' } }, updated: '2026-11-01T00:00:00.000+0000' } }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(u.pathname.endsWith('/search') ? { startAt: at, maxResults: max, total: 250, issues } : {}));
  });
  await new Promise((ok) => jira.listen(0, '127.0.0.1', ok));
  jiraUrl = `http://127.0.0.1:${jira.address().port}`;
  // the person's Claude Code config with an atlassian MCP server, as the map server reads it
  home = fs.mkdtempSync(path.join(root, 'home-'));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { atlassian: { type: 'stdio', command: 'true', env: { JIRA_URL: jiraUrl, JIRA_PERSONAL_TOKEN: 'jira-secret', CONFLUENCE_URL: jiraUrl, CONFLUENCE_PERSONAL_TOKEN: 'conf-secret' } } } }));
});
after(() => { for (const s of servers) s.kill(); jira.close(); cleanup(root); });

async function serve(env = {}) {
  const log = path.join(root, `fake-${servers.length}.log`);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [path.join(root, 'floorplan', 'serve.mjs'), '--no-open', '--port', String(port)], {
    cwd: root, env: { ...process.env, FLOORPLAN_NO_PROMPTS: '1', FLOORPLAN_ENGINE: '', FAKE_LOG: log, FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), CLAUDE_CONFIG_DIR: home, JIRA_URL: '', JIRA_TOKEN: '', JIRA_API_TOKEN: '', JIRA_PERSONAL_TOKEN: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  const base = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server didn't start: ${out}`)), 20000);
    server.stdout.on('data', (d) => { out += d; const m = /Floorplan: (http:\/\/\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const page = JSON.parse(/window\.FLOORPLAN_SERVER=(\{.*?\});/.exec(await (await fetch(base + '/')).text())[1]);
  return { base, token: page.token, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) };
}
const ask = async (s, body) => (await fetch(s.base + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-floorplan-token': s.token }, body: JSON.stringify(body) })).text();

test('jira.mjs takes every issue the JQL names, page by page, with the token the atlassian MCP server uses', async () => {
  // async: the fake Jira answers from this process
  const p = spawn(process.execPath, [path.join(REPO, 'skills', 'floorplan', 'scripts', 'jira.mjs'), root, '--jql', 'project = URB ORDER BY updated DESC'], { stdio: 'pipe', env: { ...process.env, JIRA_URL: jiraUrl, JIRA_PERSONAL_TOKEN: 'jira-secret', JIRA_TOKEN: '', JIRA_API_TOKEN: '' } });
  let err = ''; p.stderr.on('data', (d) => { err += d; });
  assert.equal(await new Promise((ok) => p.on('close', ok)), 0, err);
  const j = JSON.parse(fs.readFileSync(path.join(root, 'floorplan', 'jira.json'), 'utf8'));
  assert.equal(j.issues.length, 250);
  assert.equal(j.jql, 'project = URB ORDER BY updated DESC', 'kept so Update can ask again');
  assert.ok(seen.every((r) => r.auth === 'Bearer jira-secret'));
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'floorplan', 'jira.json'), 'utf8'), /jira-secret/);
});

test('the two Confluence checks run with the atlassian server, quote Confluence word for word and end with a summary', async () => {
  const s = await serve();
  const issue = { key: 'URB-7', summary: 'E-02-07 Trusted persons', status: 'Open', assignee: 'Ann' };
  for (const mode of ['spec', 'speccode']) {
    const out = await ask(s, { mode, issue });
    assert.doesNotMatch(out, /event: failure/, out.slice(0, 400));
    const c = s.calls().at(-1);
    const allowed = c.args.slice(c.args.indexOf('--allowedTools') + 1);
    assert.ok(allowed.includes('mcp__atlassian__confluence_get_page') && allowed.includes('mcp__atlassian__jira_get_issue'), allowed.join(' '));
    assert.ok(!allowed.some((a) => /create|update|delete|add_comment/.test(a)), 'read tools only');
    const system = c.args[c.args.indexOf('--append-system-prompt') + 1];
    assert.match(system, /word for word/i);
    assert.match(system, /Итог/);
    assert.match(c.input, /URB-7/);
    assert.equal(allowed.includes('Read'), mode === 'speccode', `${mode}: reads the code only when it compares with the code`);
    assert.doesNotMatch(c.args.join(' '), /jira-secret|conf-secret/, 'tokens stay in the private MCP file');
  }
});

test('without an atlassian MCP server the checks say what is missing', async () => {
  const empty = fs.mkdtempSync(path.join(root, 'home-'));
  fs.writeFileSync(path.join(empty, '.claude.json'), '{}');
  const s = await serve({ CLAUDE_CONFIG_DIR: empty });
  const out = await ask(s, { mode: 'spec', issue: { key: 'URB-7', summary: 'x' } });
  assert.match(out, /event: failure[\s\S]*atlassian/);
});

test('Update floorplan asks Jira again with the saved JQL, using the atlassian server’s address and token', async () => {
  seen.length = 0;
  const s = await serve();
  const r = await (await fetch(s.base + '/api/update-map', { method: 'POST', headers: { 'x-floorplan-token': s.token } })).text();
  assert.doesNotMatch(r, /event: failure/, r.slice(0, 600));
  assert.match(r, /Getting the Jira issues/);
  assert.ok(seen.some((x) => x.path.endsWith('/search') && x.auth === 'Bearer jira-secret'), 'Jira was asked with the atlassian server’s token');
});
