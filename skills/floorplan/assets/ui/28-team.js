// Team: what each person committed in the last day, week or month, read live from git by the map server (which
// fetches every repo first). Written for people who aren't developers: product part names, no hashes, and an
// "Explain in plain words" summary by the agent on request.
(() => {
  const SC = window.Floorplan;
  if (!SC || SC.exported || !window.FLOORPLAN_SERVER?.cli) return;
  const { h } = SC;
  const PERIODS = { day: 'Day', week: 'Week', month: 'Month' };
  const LAST = { day: 'day', week: 'week', month: 'month' };
  const jiraBase = SC.graph.jira?.base || '';
  let period = 'week', data = null, open = new Set();

  SC.icons.team = '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2A5 5 0 0 1 21 19"/>';
  const style = document.createElement('style');
  style.textContent = `
    .tm-sw { display: inline-flex; gap: 2px; padding: 3px; border-radius: 999px; background: rgba(var(--ink), .06); }
    .tm-sw button { border: 0; background: none; color: var(--text-3); font: inherit; font-size: 12.5px; height: 26px; padding: 0 12px; border-radius: 999px; cursor: pointer; }
    .tm-sw button.on { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgba(0, 0, 0, .18); }
    .tm-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 10px 0; }
    .tm-bar .btn { height: 28px; padding: 0 10px; font-size: 12px; gap: 6px; }
    .tm-p { padding: 10px 12px; border-radius: 14px; background: var(--well); margin-bottom: 6px; }
    .tm-n { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; font-weight: 600; color: var(--text); }
    .tm-n span { color: var(--text-3); font-weight: 500; }
    .tm-parts { margin-top: 4px; font-size: 11.5px; color: var(--text-3); }
    .tm-c { margin-top: 6px; font-size: 12.5px; line-height: 1.45; color: var(--text); }
    .tm-c small { display: block; color: var(--text-3); font-size: 11px; }
    .tm-c a { color: inherit; font-weight: 600; }
    .tm-p .btn { margin-top: 8px; height: 28px; padding: 0 10px; font-size: 12px; gap: 6px; }
    .tm-note { font-size: 12px; color: var(--text-3); margin: 6px 0; }
  `;
  document.head.appendChild(style);

  const fileId = (f) => 'f:' + f;
  // the product part a file belongs to, by its plain name on the map
  const partOf = (f) => { const id = fileId(f); if (!SC.exists(id)) return null; const n = SC.chain(id).find((x) => x.startsWith('n:')); return n ? SC.info(n).name : null; };
  const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const keyLink = (k) => jiraBase ? `<a href="${h(`${jiraBase}/browse/${k}`)}" data-jira-url="${h(`${jiraBase}/browse/${k}`)}">${h(k)}</a>` : h(k);

  function person(p) {
    const mine = data.commits.filter((c) => c.email === p.email);
    const parts = [...new Set(mine.flatMap((c) => c.files.map(partOf)).filter(Boolean))];
    const ids = [...new Set(mine.flatMap((c) => c.files.map(fileId)).filter((id) => SC.exists(id)))];
    const shown = open.has(p.email) ? mine : mine.slice(0, 10);
    return `<div class="tm-p"><div class="tm-n">${h(p.name)}<span>${SC.plural(p.count, 'change')}</span></div>
      ${parts.length ? `<div class="tm-parts">Worked on: ${parts.slice(0, 6).map(h).join(', ')}${parts.length > 6 ? ` and ${parts.length - 6} more` : ''}</div>` : ''}
      ${shown.map((c) => `<div class="tm-c">${c.keys.length ? c.keys.map(keyLink).join(' ') + ' ' : ''}${h(c.title || c.subject)}<small>${when(c.at)} · ${h(partOf(c.files[0] || '') || c.repo)}</small></div>`).join('')}
      ${mine.length > shown.length ? `<button class="btn soft" data-more="${h(p.email)}">Show all ${mine.length}</button>` : ''}
      ${ids.length ? `<button class="btn soft" data-cards="${h(p.email)}">${SC.iconI('team')}Show ${SC.plural(ids.length, 'card')}</button>` : ''}</div>`;
  }

  function html() {
    const sw = `<span class="tm-sw" role="group" aria-label="Period">${Object.entries(PERIODS).map(([k, v]) => `<button type="button" data-period="${k}" class="${k === period ? 'on' : ''}" aria-pressed="${k === period}">${v}</button>`).join('')}</span>`;
    const bar = `<div class="tm-bar">${sw}<button class="btn soft" data-refresh title="Get the newest changes from the server">Refresh</button>${data?.commits.length ? `<button class="btn soft" data-explain title="The agent explains this period in plain words">${SC.iconI('team')}Explain in plain words</button>` : ''}</div>`;
    if (!data) return `<div class="sec"><h3>What the team did</h3>${bar}<p class="tm-note">Getting the newest changes…</p></div>`;
    if (data.error) return `<div class="sec"><h3>What the team did</h3>${bar}<p class="tm-note">${h(data.error)}</p></div>`;
    const stale = data.stale?.length ? `<p class="tm-note" title="${h(data.stale.join(', '))}">Couldn’t get the newest changes for ${SC.plural(data.stale.length, 'project')} (no access to the git server?). Showing what this computer already has.</p>` : '';
    const body = data.people.length ? data.people.map(person).join('') : `<p class="tm-note">No changes in the last ${LAST[period]}.</p>`;
    return `<div class="sec"><h3>What the team did <span class="c">${data.commits.length}</span></h3>${bar}${stale}${body}</div>`;
  }

  function bind(el) {
    el.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => load(b.dataset.period)));
    el.querySelector('[data-refresh]')?.addEventListener('click', () => load(period, true));
    el.querySelector('[data-explain]')?.addEventListener('click', () => SC.askAs(`What did the team do in the last ${LAST[period]}?`, 'team', { period, lang: pickLang() }));
    el.querySelectorAll('[data-more]').forEach((b) => b.addEventListener('click', () => { open.add(b.dataset.more); show(); }));
    el.querySelectorAll('[data-cards]').forEach((b) => b.addEventListener('click', () => {
      const p = data.people.find((x) => x.email === b.dataset.cards);
      const mine = data.commits.filter((c) => c.email === p.email);
      const ids = [...new Set(mine.flatMap((c) => c.files.map(fileId)).filter((id) => SC.exists(id)))];
      SC.showBoard({ kind: 'Team', icon: 'team', title: p.name, question: `Changes in the last ${LAST[period]}`, items: ids.map((id) => ({ id, note: mine.find((c) => c.files.some((f) => fileId(f) === id))?.title || '' })) });
    }));
    el.querySelectorAll('[data-jira-url]').forEach((x) => x.addEventListener('click', (e) => { e.preventDefault(); SC.openWindow(x.dataset.jiraUrl); }));
  }

  // Russian or Uzbek when the browser lists either at all, since the team and its managers read those first
  const pickLang = () => { const l = (navigator.languages || [navigator.language || 'en']).map((x) => x.slice(0, 2)); return l.find((x) => x === 'ru' || x === 'uz') || l[0] || 'en'; };
  const show = () => SC.showPanel(html(), bind);
  function load(p, refresh) {
    period = p; data = null; open = new Set(); show();
    SC.serverGet(`/api/activity?period=${p}${refresh ? '&refresh=1' : ''}`)
      .then((d) => { if (d.period === period) { data = d; show(); } })
      .catch((e) => { data = { error: `Couldn’t read the changes: ${e.message}` }; show(); });
  }

  SC.addHeaderButton({ id: 'btn-team', label: 'Team', icon: 'team', title: 'What the team did in the last day, week or month', onClick: () => load(period) });
})();
