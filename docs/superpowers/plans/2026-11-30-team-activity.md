# Team activity and Jira commits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The map shows what the team committed over a day, a week or a month, and links commits to Jira issues by
key or by the agent's judgment.

**Architecture:**
- The map server reads `git log` live for every repo in `graph.meta.repos`, at `GET /api/activity`.
- A new Ask mode, `commits`, puts the issue and the candidate commits in front of the read-only agent.
- On the page, a new UI module adds the Team panel, and the Jira module gains the "by key" commits and Find commits.

**Tech Stack:** Node (no new dependencies), the existing viewer UI-module API (`window.Floorplan`), node:test.

**Spec:** `docs/superpowers/specs/2026-11-30-team-activity-design.md`

## Global Constraints

- No new dependencies. Git is run with `execFileSync('git', [...])`, never a shell string.
- Periods are `day` = 1, `week` = 7 and `month` = 30 days. An unknown period means `week`.
- The response is capped at 2000 commits, newest first. Merge commits are excluded (`--no-merges`).
- Authors are merged by email, lowercased. The display name is the longest name seen for that email.
- Find commits sends at most 400 candidates from the last 60 days.
- Find commits runs only on a click.
- Team and Find commits appear only when `askEngine() === 'cli'`, never on an exported map.
- UI text is in American English.
- A code comment says why, never history.

- Before reading, `git fetch --all --prune` per repo (async, in parallel, 30 s timeout each, at most once per
  5 minutes unless `refresh=1`); log with `--all`. Never `git pull`.
- The audience is a non-developer manager: plain wording, part names instead of paths, prefixes like `feat(x):`
  stripped, no hashes on screen.

## Review Focus

1. A repo listed in meta.repos that's gone from disk, or isn't a git repo anymore → skip it, don't fail the request (Task 1 test).
2. A period with no commits → the Team panel says "No commits in the last day", not an empty box (Task 3, manual check).
3. A subject holding `|`, a tab or non-Latin text (Russian subjects) → it is parsed intact (Task 1 test uses a Cyrillic subject with `|`).
4. A Find commits prompt over the input cap → candidates are trimmed to fit, and the issue text stays (Task 2 test).
5. The same email under two names → one person (Task 1 test).

---

### Task 1: `GET /api/activity`

**Files:**
- Modify: `skills/floorplan/assets/serve.mjs`: add `readActivity` next to `productContext`, and the route next to `/api/flows`.
- Create: `tests/activity.test.mjs`

**Interfaces:**
- Produces:
  - `readActivity(days: number, limit = 2000): Commit[]` in serve.mjs.
  - `Commit = { repo: string, hash: string, at: string (ISO), name: string, email: string, subject: string, keys: string[], files: string[] }`.
  - `files` are paths from the map root (`<repo.path>/<file>`). `keys` holds the matches of `/\b[A-Z][A-Z0-9]+-\d+\b/g` in the subject.
  - `GET /api/activity?period=day|week|month` returns `{ period, days, commits: Commit[], people: [{ email, name, count }] }`. It needs the `x-floorplan-token` header like the other `/api/*` routes.

- [ ] **Step 1: Write the failing test.** In `tests/activity.test.mjs`:
  - Set up `shopApp()` from helpers.mjs, then `git init` with three commits:
    - Ann `<ann@x.io>`: `URB-12 add refunds`, touching `shop-api/routes/orders.js`.
    - Ann Lee `<ANN@x.io>`: `Возврат | fix`.
    - Bob `<bob@x.io>`: a commit dated 40 days ago (`GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE`).
  - Run scan.mjs and build.mjs.
  - Add a second repo entry that's missing on disk by editing `floorplan/graph.json` `meta.repos`, so the route must skip it.
  - Start the server the way ask.test.mjs's `serve()` does; copy the helper.

  Assertions:
  ```js
  const week = await get(s, '/api/activity?period=week');
  assert.equal(week.commits.length, 2);
  assert.deepEqual(week.people, [{ email: 'ann@x.io', name: 'Ann Lee', count: 2 }]);
  const refunds = week.commits.find((c) => c.keys[0] === 'URB-12');
  assert.ok(refunds.files.includes('shop-api/routes/orders.js'));
  assert.ok(week.commits.some((c) => c.subject === 'Возврат | fix'));
  assert.equal((await get(s, '/api/activity?period=month')).commits.length, 2); // Bob is 40 days back
  assert.equal((await fetch(s.base + '/api/activity?period=week')).status, 403); // no token
  ```
  (`get` adds the token header and parses the JSON.)
- [ ] **Step 2:** Run `node --test tests/activity.test.mjs`. Expected: FAIL (404).
- [ ] **Step 3: Implement.**
  - Run one `git log --no-merges --since=<days>.days --name-only --format=%x1e%H%x1f%aI%x1f%aN%x1f%aE%x1f%s` per repo.
  - Wrap each repo's call in try/catch, so a missing repo is skipped.
  - Split records on `\x1e` and fields on `\x1f`.
  - Use `%aN`/`%aE` so `.mailmap` applies.
- [ ] **Step 4:** Run `node --test tests/activity.test.mjs` (PASS), then `npm test` (all pass).
- [ ] **Step 5:** Commit `Map server: the team's commits per day, week or month`.

### Task 2: Ask mode `commits` (Find commits on the server)

**Files:**
- Modify: `skills/floorplan/assets/serve.mjs`:
  - `MODES` gets `commits`, built like `ask` plus `COMMITS_TEXT`, with `maxInput: 60000`;
  - `ask()` builds the question for `body.mode === 'commits'`.
- Test: `tests/activity.test.mjs`

**Interfaces:**
- Consumes: `readActivity` (Task 1).
- Produces: `POST /api/ask` accepts `{ mode: 'commits', issue: { key, summary, assignee, status } }`. The server replaces `body.question` with:
  - the issue;
  - `COMMITS_TEXT`, which says: pick the commits that belong to this issue; say why each one fits; label it as your judgment; show the touched files as cards; if none fit, say so;
  - one line per candidate, `hash7 · date · name · repo · subject · files(first 8)`.

  Candidates are `readActivity(60, 400)`. Lines are dropped from the end until the question fits in 60000 characters. Issue fields are each capped at 500 characters.

- [ ] **Step 1: Write the failing test.** Using fake-claude (`FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs')`, as in ask.test.mjs), post `{ mode: 'commits', issue: { key: 'URB-12', summary: 'Refunds', assignee: 'Ann' } }`, then assert:
  ```js
  const input = s.calls().at(-1).input;
  assert.match(input, /URB-12/); assert.match(input, /Refunds/);
  assert.match(input, /add refunds/); assert.match(input, /Возврат \| fix/);
  ```
  Then post a `summary` of 100000 characters and assert `s.calls().at(-1).input.length <= 60000 + 500` and that it still includes `URB-12`.
- [ ] **Step 2:** Run the test. Expected: FAIL. Without the `commits` mode the server answers as plain Ask, so `add refunds` is missing.
- [ ] **Step 3:** Implement as in Interfaces.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit `Map server: find the commits that belong to a Jira issue`.

### Task 3: Team panel and the Jira additions on the page

**Files:**
- Modify: `skills/floorplan/assets/viewer.html`:
  - `askViaCli(question, progress, mode, session, onRole, extra = {})` spreads `extra` into the body;
  - add `askAs(shown, mode, extra)`: the tail of `submitAsk` with these arguments, which shows progress, calls `askViaCli`, then `showAnswer`;
  - expose `askAs` and `serverGet(path) → Promise<json>` (fetch with the token) on `window.Floorplan`.
- Create: `skills/floorplan/assets/ui/28-team.js`
- Modify: `skills/floorplan/assets/ui/27-jira.js`

**Interfaces:**
- Consumes: `/api/activity` (Task 1), mode `commits` (Task 2), and `SC.addHeaderButton`, `SC.showPanel`, `SC.showBoard`, `SC.exists`, `SC.h`, `SC.plural`.
- Produces: nothing for later tasks.

- [ ] **Step 1: Team panel (`ui/28-team.js`).**
  - Return early unless `SC.askEngine() === 'cli' && !SC.exported`. The engine is detected async, so add the button after detection, or show it and hide the panel's content with "Asking is unavailable".
  - Header button `btn-team`, label "Team".
  - Panel: a Day / Week / Month switch (Week first), then one block per person, sorted by count:
    - name and count;
    - their latest 10 commits (subject, repo, date, issue keys as links when `graph.jira.base` is set), then "Show all N";
    - a "Show N cards" button opening `SC.showBoard({ kind: 'Team', title: name, items })`. `items` are the distinct `'f:' + file` ids that `SC.exists()`.
  - When a period has no commits: "No commits in the last day/week/month".
- [ ] **Step 2: Jira additions (`ui/27-jira.js`).**
  - Each issue row lists the commits whose `keys` include its key, from `/api/activity?period=month`, fetched once when the panel opens. Format: `name · subject · date`. When there are none: "No commits name URB-12".
  - Each row gets a **Find commits** button, shown only with the CLI engine. It calls `SC.askAs('Find commits for ' + key, 'commits', { issue: { key, summary, assignee, status } })`.
- [ ] **Step 3:** Run `npm test` (all pass).
- [ ] **Step 4: Check in the browser.**
  - Copy the assets into the installed plugin.
  - Rebuild `~/uyjoy`, restart its server, open it.
  - Team shows Rustam, Mirodil and the others for Week, with aliases merged where emails match.
  - Find commits on URB-336 returns an answer with cards.
- [ ] **Step 5:** Commit `Map: Team panel and Find commits on Jira issues`.
