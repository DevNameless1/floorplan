// Jira: issues from floorplan/jira.json (graph.jira), each tied to the cards its commits touched. Adds a header
// button that lists them, a board per issue, and on a selected card the issues that touched it or anything inside.
(() => {
  const SC = window.Floorplan;
  const J = SC && SC.graph.jira;
  if (!J || !J.issues || !J.issues.length) return;
  const { h, hk } = SC;
  const issues = J.issues.map((i) => ({ ...i, ids: (i.ids || []).filter((id) => SC.exists(id)) }));

  SC.icons.jira = '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4z"/><path d="M13 16.5h7M16.5 13v7"/>';
  const style = document.createElement('style');
  style.textContent = `
    #btn-jira svg.i { color: var(--k-rpc); }
    #btn-jira .badge { background: var(--k-rpc); color: var(--on-recent-text); }
    .jr { padding: 10px 12px; border-radius: 14px; background: var(--well); margin-bottom: 6px; }
    .jr-h { display: flex; gap: 8px; align-items: center; font-size: 12px; }
    .jr-k { font-weight: 600; color: var(--text); text-decoration: none; }
    .jr-k:hover { text-decoration: underline; }
    .jr-st { border-radius: 999px; padding: 2px 8px; font-size: 11px; font-weight: 600; background: color-mix(in srgb, var(--text-3) 15%, transparent); color: var(--text-2); }
    .jr-st.indeterminate { background: color-mix(in srgb, var(--k-rpc) 18%, transparent); color: var(--k-rpc); }
    .jr-st.done { background: color-mix(in srgb, var(--recent) 16%, transparent); color: var(--recent); }
    .jr-s { margin-top: 5px; font-size: 13px; line-height: 1.45; color: var(--text); }
    .jr-m { margin-top: 4px; font-size: 11.5px; color: var(--text-3); }
    .jr-c { margin-top: 6px; font-size: 12px; color: var(--text-2); }
    .jr .btn { margin-top: 8px; height: 28px; padding: 0 10px; font-size: 12px; gap: 6px; }
    .jr-b { display: flex; flex-wrap: wrap; gap: 0 6px; }
    .jr-q { width: 100%; margin-top: 10px; height: 34px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--line, rgba(127,127,127,.25)); background: var(--well); color: var(--text); font: inherit; font-size: 13px; }
    .jr-f { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .jr-f .btn { height: 28px; padding: 0 10px; font-size: 12px; }
    .jr-f .btn.on { background: var(--k-rpc); color: var(--on-recent-text); }
  `;
  document.head.appendChild(style);

  const row = (i) => `<div class="jr"><div class="jr-h">${i.url ? `<a class="jr-k" href="${h(i.url)}" data-jira-url="${h(i.url)}">${h(i.key)}</a>` : `<span class="jr-k">${h(i.key)}</span>`}<span class="jr-st ${h(i.cat)}">${h(i.status || '?')}</span></div>
    <div class="jr-s">${h(i.summary)}</div>
    <div class="jr-m">${[i.type, i.assignee || 'Unassigned', i.updated ? i.updated.slice(0, 10) : ''].filter(Boolean).map(h).join(' · ')}</div>
    ${byKey ? (byKey.get(i.key) || []).slice(0, 5).map((c) => `<div class="jr-c">${h(c.name)} · ${h(c.title || c.subject)} · ${h(c.at.slice(0, 10))}</div>`).join('') || `<div class="jr-c">No changes mention ${h(i.key)} in the last month</div>` : ''}
    <div class="jr-b">${i.ids.length ? `<button class="btn soft" data-jira="${h(i.key)}">${SC.iconI('jira')}Show ${SC.plural(i.ids.length, 'card')}</button>` : ''}
    ${live ? `<button class="btn soft" data-find="${h(i.key)}" title="The agent reads the last 60 days of changes and picks the ones that belong to this issue">${SC.iconI('jira')}Find commits</button>
    <button class="btn soft" data-check="spec" data-key="${h(i.key)}" title="The agent finds this issue's spec in Confluence, compares the two and quotes the spec word for word">${SC.iconI('jira')}Check against Confluence</button>
    <button class="btn soft" data-check="speccode" data-key="${h(i.key)}" title="The agent compares this issue's Confluence spec with the code, quoting the spec word for word">${SC.iconI('jira')}Confluence vs code</button>` : ''}</div></div>`;
  // commits that name the issue key, read live from git by the map server (only when there is one)
  const live = !SC.exported && !!window.FLOORPLAN_SERVER?.cli;
  let byKey = null;
  const loadKeys = () => live && !byKey ? SC.serverGet('/api/activity?period=month').then((d) => {
    byKey = new Map();
    for (const c of d.commits) for (const k of c.keys) byKey.set(k, [...(byKey.get(k) || []), c]);
  }).catch(() => {}) : Promise.resolve();
  const bind = (el) => {
    el.querySelectorAll('[data-find]').forEach((x) => x.addEventListener('click', () => {
      const i = issues.find((y) => y.key === x.dataset.find);
      SC.askAs(`Find commits for ${i.key}`, 'commits', { issue: { key: i.key, summary: i.summary, assignee: i.assignee, status: i.status } });
    }));
    el.querySelectorAll('[data-check]').forEach((x) => x.addEventListener('click', () => {
      const i = issues.find((y) => y.key === x.dataset.key);
      const shown = x.dataset.check === 'spec' ? `Check ${i.key} against Confluence` : `Compare ${i.key}'s Confluence spec with the code`;
      SC.askAs(shown, x.dataset.check, { issue: { key: i.key, summary: i.summary, assignee: i.assignee, status: i.status } });
    }));
    el.querySelectorAll('[data-jira]').forEach((x) => x.addEventListener('click', () => show(x.dataset.jira)));
    // the viewer's opener: falls back to showing the address when the page can't open windows
    el.querySelectorAll('[data-jira-url]').forEach((x) => x.addEventListener('click', (e) => { e.preventDefault(); SC.openWindow(x.dataset.jiraUrl); }));
  };
  // every issue, with a search and a status filter; the overview keeps to the ones tied to code
  let q = '', st = 'all', who = '';
  // people by how many issues they hold, most first; "-" is nobody
  const PEOPLE = [...issues.reduce((m, i) => m.set(i.assignee || '-', (m.get(i.assignee || '-') || 0) + 1), new Map())]
    .sort((a, b) => (a[0] === '-') - (b[0] === '-') || b[1] - a[1] || a[0].localeCompare(b[0]));
  const STATES = [['all', 'All'], ['new', 'To do'], ['indeterminate', 'In progress'], ['done', 'Done']];
  const rows = () => {
    const m = issues.filter((i) => (st === 'all' || i.cat === st) && (!who || (i.assignee || '-') === who) && (!q || `${i.key} ${i.summary} ${i.assignee}`.toLowerCase().includes(q)));
    return m.length ? m.map(row).join('') : '<div class="jr-m">No issues match.</div>';
  };
  const list = () => `<div class="sec"><h3>Jira <span class="c">${issues.length}</span></h3>
    <input class="jr-q" type="search" placeholder="Search by key, title or person" value="${h(q)}" aria-label="Search Jira issues">
    <select class="jr-q jr-who" aria-label="Assignee"><option value="">Everyone</option>${PEOPLE.map(([n, c]) => `<option value="${h(n)}"${n === who ? ' selected' : ''}>${n === '-' ? 'Unassigned' : h(n)} (${c})</option>`).join('')}</select>
    <div class="jr-f">${STATES.map(([k, l]) => `<button class="btn soft${st === k ? ' on' : ''}" data-st="${k}">${l} ${k === 'all' ? issues.length : issues.filter((i) => i.cat === k).length}</button>`).join('')}</div>
    <div class="jr-list" style="margin-top:10px">${rows()}</div></div>`;
  const bindList = (el) => {
    bind(el);
    const out = el.querySelector('.jr-list');
    const redraw = () => { out.innerHTML = rows(); bind(out); };
    el.querySelector('.jr-who')?.addEventListener('change', (e) => { who = e.target.value; redraw(); });
    el.querySelector('.jr-q')?.addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); redraw(); });
    el.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => {
      st = b.dataset.st;
      el.querySelectorAll('[data-st]').forEach((x) => x.classList.toggle('on', x === b));
      redraw();
    }));
  };
  const openList = () => { SC.showPanel(list(), bindList); if (live && !byKey) loadKeys().then(() => SC.showPanel(list(), bindList)); };

  function show(key) {
    const i = issues.find((x) => x.key === key);
    if (!i) return;
    SC.showBoard({ kind: 'Jira', icon: 'jira', title: `${i.key} · ${i.summary}`, question: `${i.status}${i.assignee ? ` · ${i.assignee}` : ''}`, items: i.ids.map((id) => ({ id, note: i.key })) });
  }

  const btn = SC.addHeaderButton({ id: 'btn-jira', label: 'Jira', icon: 'jira', title: 'Jira issues and the code they touched', onClick: openList });
  const b = document.createElement('span');
  b.className = 'badge';
  b.textContent = String(issues.filter((i) => i.cat !== 'done').length || issues.length);
  btn.appendChild(b);

  SC.addPanelSection('overview', () => {
    const linked = issues.filter((i) => i.ids.length);
    const shown = (linked.length ? linked : issues.filter((i) => i.cat !== 'done')).slice(0, 8);
    return {
      top: true,
      html: `<div class="sec"><h3>Jira <span class="c">${issues.length}</span></h3><div style="margin-top:10px">${shown.map(row).join('')}</div>
        ${issues.length > shown.length ? `<button class="btn soft" data-jira-all>${SC.iconI('jira')}All ${issues.length} issues</button>` : ''}</div>`,
      bind: (el) => { bind(el); el.querySelector('[data-jira-all]')?.addEventListener('click', openList); },
    };
  });

  // a card: the issues that touched it; a part: the issues that touched anything inside it
  SC.addPanelSection('item', (id) => {
    const key = id.startsWith('m:') ? 'f:' + id.slice(2) : id;
    const mine = issues.filter((i) => i.ids.some((x) => x === key || SC.chain(x).includes(key)));
    if (!mine.length) return '';
    return { html: `<div class="sec"><h3>Jira <span class="c">${mine.length}</span></h3>${mine.map(row).join('')}</div>`, bind };
  });

  window.FloorplanJira = { show, issues };
})();
