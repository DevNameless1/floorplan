# Update the map from the map

## Intent

The user, and their manager, who isn't a developer, should keep the map current without asking Claude Code in a
terminal. The map offers an **Update floorplan** button. When code changed in any project since the map was built, it
shows a popup that says so in plain words.

## Approaches

1. **Pull, then refresh, then an agent writes the new descriptions (picked by the user).** The map is complete
   afterwards. A big change takes minutes and uses tokens.
2. **Pull and refresh only.** This is fast and free, but new files stay undescribed. Rejected.

## Design

- **What counts as changed.** For each repo in `graph.meta.repos`, the map compares the commit it was built from
  (`head`) with the current `HEAD`. It also counts commits on the upstream that aren't pulled yet; the existing
  throttled `git fetch` brings those in. Uncommitted edits don't count.
- **`GET /api/map-status`** returns `{ changed: [{ repo, moved, behind }], builtAt }`.
- **`POST /api/update-map`** is a stream of progress, run one at a time:
  1. `git pull --ff-only` in each repo that is behind. A repo with uncommitted edits, or one that can't
     fast-forward, is skipped and named in the result.
  2. `refresh.mjs`.
  3. `describe.mjs`. If worksheets are left, a Claude agent fills them. It may only read the code and edit
     `floorplan/descriptions/*.json`, following the skill's writing guide. Then `build.mjs` runs.

  Open tabs reload when `index.html` changes.
- **Page.**
  - A header button, **Update floorplan**.
  - On load and every 10 minutes, the page asks `/api/map-status`. When something changed, a popup says "Code
    changed in N projects since this map was made" and names them, with **Update floorplan** and **Later**. Later
    hides it until the set of changes is different.
  - While the update runs, a progress sheet shows each step.
- Only with the Claude Code CLI: Codex has no edit permission rules to limit the agent to the descriptions. The
  button and popup don't appear on exported maps.

## Left to the builder

The popup's look, and the wording of the progress steps.
