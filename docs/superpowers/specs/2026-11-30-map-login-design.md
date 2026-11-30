# Sign-in with roles on the map

## Intent

The user hands the map to their manager. Everyone signs in with a login and password. The login decides the role:
**manager** or **developer**. The manager sees the map, Team, Jira, Ask, Council and Update. The manager doesn't see
code changes or the agent's tool settings.

## Decisions

- **Passwords are stored as scrypt hashes, not as RSA-encrypted values** (the user's choice, after the map was shown
  to be unable to verify an RSA-encrypted password without the private key).
- **The login is a separation of views, not a security boundary.** Everyone with the laptop has the code and the
  server on disk. The server still enforces the role, so a manager can't reach code changes through the API.

## Design

- **Accounts.**
  - They live in `floorplan/accounts.json`, next to the map: `{ "users": [{ "login", "role": "manager" | "developer", "hash": "scrypt$<N>$<r>$<p>$<salt hex>$<hash hex>" }] }`.
  - The installer carries the file.
  - Without the file, the map works as today, with no sign-in.
- **Adding an account.**
  - `node <skill>/scripts/accounts.mjs <root> add <login> <manager|developer>` asks for the password twice in the terminal, without echo. The person types it; it never appears in a command line or a file.
  - `remove <login>` deletes an account; `list` shows logins and roles.
- **Server.**
  - **Signed out.** Without a valid session cookie, `/` serves a small sign-in page that has no API token in it. Every `/api/*` request answers 401.
  - **Signing in.** `POST /login` checks the hash with `timingSafeEqual`. A failed attempt waits 1 s before it answers.
  - **Session.** On success the server sets `fp_session`: HttpOnly, SameSite=Strict, Path=/, 30 days. Sessions are kept in `floorplan/.cache/sessions.json` and survive a server restart.
  - **Signing out.** `POST /logout` ends the session.
  - **What a manager can't do.** The server refuses these with 403: the `change`, `propose` and `apply` ask modes, `POST /api/agent`, and `POST /api/plan/undo`.
- **Page.**
  - `FLOORPLAN_SERVER` carries `role` and `login`.
  - A manager doesn't get Change code, "Plan the change from this council" or the Agent settings button. They keep Ask, Council, Team, Jira, Find commits and Update floorplan.
  - The header shows the login and a **Sign out** button.

## Left to the builder

The sign-in page's look.
