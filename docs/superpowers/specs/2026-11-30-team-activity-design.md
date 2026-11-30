# Team activity and Jira commits on the map

## Intent

The user wants to see what the team did over a day, a week or a month, and who touched the code for a Jira issue.
The data comes from git. In the Uy-Joy repos, commits almost never name the issue key (one URB key in 60 days across
four repos), so a key alone can't link most work to an issue.

## Goals

- A **Team** button in the header opens a panel with a **Day / Week / Month** switch. It lists each person with their
  commit count, their commits (subject, repo, date) and the map parts they touched. Picking a person shows those
  parts on a board, the same way a Jira issue does today.
- Data is live: the map server reads `git log` across every repo when the panel opens. Rebuilding the map isn't
  needed.
- One person under several names counts once. Authors are merged by email; git's `.mailmap` applies through `%aN`/`%aE`.
- **Jira issue, approach 1:** commits whose subject or branch names the key show under the issue as "by key", with
  their authors.
- **Jira issue, approach 3:** a **Find commits** button on every issue asks the agent to pick the commits that belong
  to it. The agent gets the issue (key, summary, assignee, dates) and the candidate commits, and answers with the
  matching commits, why each fits, and the map cards they touched. Its result is labeled as the agent's judgment.

## Audience and freshness (added before the build)

- The panel is for the user's manager, who isn't a developer. Text is plain: map part names ("Escrow server"),
  not repo paths, and no hashes. Conventional-commit prefixes (`feat(eds):`) are stripped. A **Explain in plain
  words** button asks the agent to summarize the period for a non-developer (only on click).
- Before reading the log, the server brings every repo up to date. It uses `git fetch --all --prune`, not
  `git pull`: a pull rewrites working copies and stops on local edits, while a fetch gets the same new commits and
  touches nothing. The log covers every branch (`--all`), so pushed work that isn't merged yet counts too. Fetches
  run in parallel, each with a 30-second limit, at most once every 5 minutes. A repo that fails to fetch is still
  read and flagged as "may be out of date". A **Refresh** button forces a fetch.

## Non-goals

- Guessing by assignee and time window (approach 2): rejected, too many false matches.
- Lines-of-code stats, rankings or productivity scores.
- Writing anything to git or Jira.

## Anti-goals

- Commit data leaving the machine, other than the candidate list sent to the user's own Claude for Find commits.
- Find commits running by itself: it runs only when the user clicks the button.

## Approaches

1. **Live from the map server (picked).** `GET /api/activity?period=day|week|month` runs `git log` per repo and
   returns the commits. The data is always fresh. It costs one git call per repo per open, which is fast for 18 repos.
2. **Snapshot at build time.** Rejected: the data goes stale as soon as the map is built (the uyjoy map is days
   old).

## Design

- **Server.**
  - `GET /api/activity?period=` (token-checked like the other endpoints). Its commits come from `git log` with no
    merges and default periods of 1, 7 and 30 days. Each commit carries `{ repo, hash, at, name, email, subject,
    keys, files }`; files are relative to the map root, so the page can map them to cards. It is capped at 2000
    commits.
  - `POST /api/ask` mode `commits`, with `{ issue }`. The server adds the issue and the candidate commits to the
    prompt. Candidates are commits from the last 60 days (jira.json carries no creation date), up to 400, as `subject · author ·
    date · repo · files`. The agent tools are read-only, the same as Ask. The answer uses the Ask schema: text plus
    cards.
- **Page.** A new UI module `ui/28-team.js` adds the header button and the panel. The Jira module gets "by key"
  commits and the Find commits button. Find commits runs in the Ask sheet like any answer and is saved in history.
- Only the Claude/Codex CLI map gets Team and Find commits. An exported or Claude-app map has no server, so neither
  appears there.

## Left to the builder

- Panel layout and wording.
- How many commits to show per person before "show more".
