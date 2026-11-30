// The team's commits on the map: serve.mjs reads git log across the map's repos for a day, week or month,
// merges people by email, and for a Jira issue hands the agent the candidate commits to pick from.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { REPO, shopApp, makeProject, run, cleanup } from './helpers.mjs';

const FAKE = path.join(REPO, 'tests', 'fixtures', 'fake-cli');
let root;
const servers = [];

async function serve(env = {}, at = root) {
  const log = path.join(at, `fake-${servers.length}.log`);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [path.join(at, 'floorplan', 'serve.mjs'), '--port', String(port), '--no-open'], {
    cwd: at, env: { ...process.env, FLOORPLAN_NO_PROMPTS: '1', FLOORPLAN_ENGINE: '', FAKE_LOG: log, FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  const base = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server didn't start: ${out}`)), 20000);
    server.stdout.on('data', (d) => { out += d; const m = /Floorplan: (http:\/\/\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } });
    server.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
  });
  const html = await (await fetch(base + '/')).text();
  const m = /window\.FLOORPLAN_SERVER=(\{.*?\});/.exec(html);
  const page = m ? JSON.parse(m[1]) : {}; // a map with accounts shows its sign-in page instead
  return { base, token: page.token, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}
const get = async (s, p) => (await fetch(s.base + p, { headers: { 'x-floorplan-token': s.token } })).json();
async function ask(s, body) {
  const r = await fetch(s.base + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-floorplan-token': s.token }, body: JSON.stringify(body) });
  return r.text();
}

function commit(repo, file, msg, name, email, when, at = root) {
  const cwd = path.join(at, repo);
  fs.appendFileSync(path.join(cwd, file), `\n// ${msg}\n`);
  execFileSync('git', ['add', '-A'], { cwd });
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, ...(when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}) };
  execFileSync('git', ['commit', '-q', '-m', msg], { cwd, env });
}

before(() => {
  root = shopApp();
  const old = new Date(Date.now() - 20 * 864e5).toISOString();
  commit('shop-api', 'server.js', 'chore: start', 'Bob', 'bob@x.io', old);
  commit('shop-api', 'routes/orders.js', 'feat(refunds): URB-12 add refunds', 'Ann', 'ann@x.io');
  commit('shop-web', 'package.json', 'Возврат | fix', 'Ann Lee', 'ANN@x.io');
  run('scan.mjs', root); run('build.mjs', root, '--no-claude-md', '--agent', 'claude');
  // a repo that was mapped once and is gone now
  const g = path.join(root, 'floorplan', 'graph.json');
  const graph = JSON.parse(fs.readFileSync(g, 'utf8'));
  graph.meta.repos.push({ path: 'gone-repo', name: 'gone-repo' });
  fs.writeFileSync(g, JSON.stringify(graph));
});
after(async () => { for (const s of servers) s.kill(); cleanup(root); });

test('the team for a period: commits, files from the map root, people merged by email, gone repos skipped', async () => {
  const s = await serve();
  const week = await get(s, '/api/activity?period=week');
  assert.equal(week.commits.length, 2);
  assert.deepEqual(week.people, [{ email: 'ann@x.io', name: 'Ann Lee', count: 2 }]);
  const refunds = week.commits.find((c) => c.keys[0] === 'URB-12');
  assert.ok(refunds.files.includes('shop-api/routes/orders.js'));
  assert.equal(refunds.title, 'URB-12 add refunds', 'the conventional-commit prefix is stripped for people who are not developers');
  assert.ok(week.commits.some((c) => c.subject === 'Возврат | fix'));
  assert.equal((await get(s, '/api/activity?period=month')).commits.length, 3);
  assert.equal((await get(s, '/api/activity?period=nonsense')).days, 7);
  assert.equal((await fetch(s.base + '/api/activity?period=week')).status, 403);
});

test('Find commits hands the agent the issue and the candidate commits, trimmed to fit', async () => {
  const s = await serve();
  await ask(s, { mode: 'commits', issue: { key: 'URB-12', summary: 'Refunds', assignee: 'Ann', status: 'In Progress' } });
  let input = s.calls().at(-1).input;
  assert.match(input, /URB-12/); assert.match(input, /Refunds/);
  assert.match(input, /add refunds/); assert.match(input, /Возврат \| fix/);
  await ask(s, { mode: 'commits', issue: { key: 'URB-12', summary: 'x'.repeat(50000) } });
  input = s.calls().at(-1).input;
  assert.ok(input.length <= 60500 && !input.includes('x'.repeat(501)), `input is ${input.length} characters`);
  assert.match(input, /URB-12/);
});

test('Explain in plain words: the period’s commits go to the agent in the page’s language', async () => {
  const s = await serve();
  await ask(s, { mode: 'team', period: 'week', lang: 'ru' });
  const input = s.calls().at(-1).input;
  assert.match(input, /Answer in Russian/); assert.match(input, /add refunds/); assert.doesNotMatch(input, /chore: start/);
});

test('people.mailmap next to the map joins one person’s different emails across repos', async () => {
  fs.writeFileSync(path.join(root, 'floorplan', 'people.mailmap'), 'Ann Lee <ann@x.io> Bob <bob@x.io>\n');
  try {
    const s = await serve();
    const month = await get(s, '/api/activity?period=month');
    assert.deepEqual(month.people, [{ email: 'ann@x.io', name: 'Ann Lee', count: 3 }]);
  } finally { fs.rmSync(path.join(root, 'floorplan', 'people.mailmap')); }
});

test('a cherry-picked or rebased copy and a stash are not counted again', async () => {
  const cwd = path.join(root, 'shop-api');
  const git = (...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_COMMITTER_NAME: 'C', GIT_COMMITTER_EMAIL: 'c@x.io' } });
  const main = git('rev-parse', '--abbrev-ref', 'HEAD').toString().trim();
  const refunds = git('log', '--format=%H', '--grep', 'URB-12').toString().trim();
  git('checkout', '-q', '-b', 'backport', git('rev-list', '--max-parents=0', 'HEAD').toString().trim());
  git('cherry-pick', refunds);
  git('checkout', '-q', main);
  fs.appendFileSync(path.join(cwd, 'server.js'), '\n// wip\n');
  git('stash');
  try {
    const s = await serve();
    const week = await get(s, '/api/activity?period=week');
    assert.equal(week.commits.length, 2);
  } finally { git('stash', 'drop'); git('branch', '-q', '-D', 'backport'); }
});

test('Find commits puts the commits that name the issue first', async () => {
  const s = await serve();
  await ask(s, { mode: 'commits', issue: { key: 'URB-12', summary: 'Refunds' } });
  const list = s.calls().at(-1).input.split('Candidate commits')[1];
  assert.ok(list.indexOf('add refunds') < list.indexOf('Возврат'), 'the commit naming URB-12 comes first');
});

test('a map of one repo at the root gives paths without ./', async () => {
  const one = makeProject({ 'package.json': '{"name":"one"}', 'src/app.js': 'export const a = 1;\n' }, { repos: ['.'], arch: { project: { name: 'One', summary: 'One repo.' }, nodes: [{ id: 'app', label: 'App', kind: 'service', summary: 'The app.', paths: ['src', 'package.json'] }] } });
  try {
    commit('.', 'src/app.js', 'feat: first', 'Ann', 'ann@x.io', undefined, one);
    run('scan.mjs', one); run('build.mjs', one, '--no-claude-md', '--agent', 'claude');
    const s = await serve({}, one);
    const week = await get(s, '/api/activity?period=week');
    const files = week.commits.flatMap((c) => c.files);
    assert.ok(files.includes('src/app.js') && !files.some((f) => f.startsWith('./')), files.join(', '));
  } finally { cleanup(one); }
});

test('the map tells when code moved since it was built, and Update pulls, redraws and has the agent describe only the descriptions', async () => {
  const s = await serve();
  assert.deepEqual((await get(s, '/api/map-status')).changed, []);
  commit('shop-api', 'routes/orders.js', 'feat: cancel orders', 'Ann', 'ann@x.io');
  fs.writeFileSync(path.join(root, 'shop-api', 'routes', 'cancel.js'), 'export const cancel = () => 1;\n');
  commit('shop-api', 'routes/cancel.js', 'feat: cancel route', 'Ann', 'ann@x.io');
  const st = await get(s, '/api/map-status');
  assert.deepEqual(st.changed.map((c) => [c.repo, c.moved]), [['shop-api', true]]);
  const r = await fetch(s.base + '/api/update-map', { method: 'POST', headers: { 'x-floorplan-token': s.token } });
  const events = (await r.text()).split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (\w+)/.exec(b)[1], data: JSON.parse(/^data: (.*)$/m.exec(b)[1]) }));
  const failure = events.find((e) => e.event === 'failure');
  assert.equal((await get(s, '/api/map-status')).updating, false);
  assert.equal(failure, undefined, failure?.data.message);
  assert.ok(events.some((e) => e.event === 'progress' && /Writing descriptions/.test(e.data.text)));
  const graph = JSON.parse(fs.readFileSync(path.join(root, 'floorplan', 'graph.json'), 'utf8'));
  assert.ok(graph.files.some((f) => f.p === 'shop-api/routes/cancel.js'), 'the new file is on the map');
  const agent = s.calls().at(-1).args;
  const allowed = agent.slice(agent.indexOf('--allowedTools') + 1);
  assert.ok(allowed.some((a) => /^Edit\(\/\/.*\/floorplan\/descriptions\/\*\*\)$/.test(a)), allowed.join(' '));
  assert.ok(!allowed.some((a) => ['Edit', 'Write', 'Read', 'Grep', 'Glob'].includes(a) || a.startsWith('Bash')), 'no unscoped tool');
  assert.ok(allowed.includes('Read(./**)'));
  assert.ok(agent.includes('Read(floorplan/.cache/server.json)'), 'the server token stays out of reach');
  assert.equal((await get(s, '/api/map-status')).changed.length, 0, 'after the update nothing is pending');
});

test('with accounts the map asks to sign in, and a manager can read but not change code or agent settings', async () => {
  const acc = path.join(root, 'floorplan', 'accounts.json');
  const add = (login, role, pw) => execFileSync(process.execPath, [path.join(REPO, 'skills', 'floorplan', 'scripts', 'accounts.mjs'), root, 'add', login, role], { input: `${pw}\n${pw}\n` });
  add('boss', 'manager', 'boss-pass-1'); add('dev', 'developer', 'dev-pass-12');
  assert.doesNotMatch(fs.readFileSync(acc, 'utf8'), /boss-pass-1|dev-pass-12/, 'only hashes are stored');
  try {
    const s = await serve();
    const home = await (await fetch(s.base + '/')).text();
    assert.match(home, /Sign in to the map/);
    assert.doesNotMatch(home, /FLOORPLAN_SERVER/, 'no API token before sign-in');
    assert.equal((await fetch(s.base + '/api/activity', { headers: { 'x-floorplan-token': 'x' } })).status, 401);
    const { token } = JSON.parse(fs.readFileSync(path.join(root, 'floorplan', '.cache', 'server.json'), 'utf8'));
    assert.equal((await fetch(s.base + '/api/status', { headers: { 'x-floorplan-token': token } })).status, 200, 'open.mjs checks the server with the token from server.json');
    assert.equal((await fetch(s.base + '/api/activity', { headers: { 'x-floorplan-token': token } })).status, 401, 'the token alone opens nothing else');
    for (const f of ['/.cache/sessions.json', '/.cache/server.json', '/accounts.json', '/graph.json']) assert.equal((await fetch(s.base + f)).status, 404, `${f} before sign-in`);
    const login = (l, p) => fetch(s.base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ login: l, password: p }) });
    assert.equal((await login('boss', 'wrong')).status, 401);
    const ok = await login('boss', 'boss-pass-1');
    assert.equal(ok.status, 303);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.match(ok.headers.get('set-cookie'), /HttpOnly/);
    const page = await (await fetch(s.base + '/', { headers: { cookie } })).text();
    if (!/FLOORPLAN_SERVER=/.test(page)) throw new Error('cookie ' + cookie + ' page: ' + page.slice(0, 300));
    const S = JSON.parse(/window\.FLOORPLAN_SERVER=(\{.*?\});/.exec(page)[1]);
    assert.equal(S.role, 'manager'); assert.equal(S.login, 'boss');
    for (const f of ['/.cache/sessions.json', '/.cache/server.json', '/accounts.json', '/ACCOUNTS.json', '/.CACHE/sessions.json']) assert.equal((await fetch(s.base + f, { headers: { cookie } })).status, 404, `${f} even signed in`);
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'floorplan', '.cache', 'sessions.json'), 'utf8'), new RegExp(cookie.split('=')[1]), 'only hashes of session ids on disk');
    const h = { cookie, 'x-floorplan-token': S.token, 'content-type': 'application/json' };
    assert.equal((await fetch(s.base + '/api/activity?period=week', { headers: h })).status, 200, 'Team works for a manager');
    assert.equal((await fetch(s.base + '/api/agent', { method: 'POST', headers: h, body: '{}' })).status, 403);
    const change = await (await fetch(s.base + '/api/ask', { method: 'POST', headers: h, body: JSON.stringify({ mode: 'change', question: 'x' }) })).text();
    assert.match(change, /event: failure[\s\S]*forbidden/);
    const devCookie = (await login('dev', 'dev-pass-12')).headers.get('set-cookie').split(';')[0];
    const devS = JSON.parse(/window\.FLOORPLAN_SERVER=(\{.*?\});/.exec(await (await fetch(s.base + '/', { headers: { cookie: devCookie } })).text())[1]);
    assert.equal(devS.role, 'developer');
    await fetch(s.base + '/logout', { method: 'POST', redirect: 'manual', headers: { cookie } });
    assert.match(await (await fetch(s.base + '/', { headers: { cookie } })).text(), /Sign in to the map/, 'signed out');
  } finally { fs.rmSync(acc, { force: true }); }
});

test('Update first updates Floorplan itself when it runs from the plugin cache, then works with the newest version', async () => {
  const cache = fs.mkdtempSync(path.join(root, 'plugins-'));
  const at = (v) => path.join(cache, 'plugins', 'cache', 'fpmk', 'floorplan', v, 'skills');
  for (const v of ['0.9.0', '0.10.0']) { fs.mkdirSync(at(v), { recursive: true }); fs.symlinkSync(path.join(REPO, 'skills', 'floorplan'), path.join(at(v), 'floorplan')); }
  const skillJson = path.join(root, 'floorplan', '.cache', 'skill.json');
  const s = await serve();
  fs.writeFileSync(skillJson, JSON.stringify({ dir: path.join(at('0.9.0'), 'floorplan') }));
  const r = await fetch(s.base + '/api/update-map', { method: 'POST', headers: { 'x-floorplan-token': s.token } });
  const text = await r.text();
  assert.doesNotMatch(text, /event: failure/, text.slice(0, 500));
  const cmds = s.calls().map((c) => c.args.join(' '));
  assert.ok(cmds.includes('plugin marketplace update fpmk'), cmds.join('\n'));
  assert.ok(cmds.includes('plugin update floorplan@fpmk'), cmds.join('\n'));
  assert.match(text, /Floorplan updated to 0\.10\.0/, 'picks the newest version by number, not by name');
  fs.rmSync(cache, { recursive: true, force: true });
});
