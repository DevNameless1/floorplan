// Keeping the map current from the map: an "Update floorplan" button, and a popup when code changed in any project
// since the map was built. The server pulls, redraws, and has Claude describe the new files; open tabs then reload.
(() => {
  const SC = window.Floorplan;
  const S = window.FLOORPLAN_SERVER;
  if (!SC || SC.exported || !S?.cli || !S.code) return;
  const { h } = SC;
  const LATER = 'floorplan:update-later:' + SC.graph.project.name;

  SC.icons.update = '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>';
  const style = document.createElement('style');
  style.textContent = `
    #fp-update { position: fixed; top: 64px; left: 50%; transform: translateX(-50%); z-index: 60; width: min(440px, calc(100vw - 24px)); padding: 14px 16px; border-radius: 18px; font-size: 13px; line-height: 1.45; color: var(--text); }
    #fp-update[hidden] { display: none; }
    #fp-update h4 { margin: 0 0 4px; font-size: 14px; }
    #fp-update .u-list { color: var(--text-3); font-size: 12px; margin: 2px 0 10px; }
    #fp-update .u-row { display: flex; gap: 8px; justify-content: flex-end; }
    #fp-update .btn { height: 30px; padding: 0 12px; font-size: 12.5px; }
    #fp-update .u-log { max-height: 140px; overflow: auto; color: var(--text-3); font-size: 12px; margin: 6px 0 10px; }
    #fp-update .u-log div:last-child { color: var(--text); }
    #fp-update .err { color: var(--bad, #e5484d); white-space: pre-wrap; }
  `;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.id = 'fp-update'; box.className = 'glass'; box.hidden = true;
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-live', 'polite');
  document.body.appendChild(box);

  let running = false, last = null;
  const sig = (changed) => changed.map((c) => `${c.repo}:${c.moved}:${c.behind}`).join('|');
  const names = (changed) => changed.slice(0, 5).map((c) => c.repo).join(', ') + (changed.length > 5 ? ` and ${changed.length - 5} more` : '');

  function offer(changed) {
    box.innerHTML = `<h4>The code changed in ${SC.plural(changed.length, 'project')}</h4>
      <div class="u-list">Since this map was made: ${h(names(changed))}</div>
      <div class="u-row"><button class="btn soft" data-later>Later</button><button class="btn" data-go>${SC.iconI('update')}Update floorplan</button></div>`;
    box.hidden = false;
    box.querySelector('[data-later]').onclick = () => { try { localStorage.setItem(LATER, sig(changed)); } catch {} box.hidden = true; };
    box.querySelector('[data-go]').onclick = run;
  }

  async function check() {
    if (running) return;
    try {
      const st = await SC.serverGet('/api/map-status');
      last = st.changed;
      // an update started before this tab (re)loaded: follow it; the server reloads tabs when it's done
      if (st.updating) {
        box.innerHTML = `<h4>Updating the floorplan</h4><div class="u-log">${st.log.map((l) => `<div>${h(l)}</div>`).join('')}</div>`;
        box.hidden = false;
        setTimeout(check, 3000);
        return;
      }
      let later = '';
      try { later = localStorage.getItem(LATER) || ''; } catch {}
      if (st.changed.length && sig(st.changed) !== later) offer(st.changed);
    } catch {}
  }

  async function run() {
    if (running) return;
    running = true;
    const lines = ['Starting'];
    const draw = (extra = '') => { box.innerHTML = `<h4>Updating the floorplan</h4><div class="u-log">${lines.map((l) => `<div>${h(l)}</div>`).join('')}</div>${extra}`; box.hidden = false; const log = box.querySelector('.u-log'); log.scrollTop = log.scrollHeight; };
    draw();
    try {
      const res = await fetch('/api/update-map', { method: 'POST', headers: { 'x-floorplan-token': S.token } });
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '', result = null, failure = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (\w+)/.exec(block)?.[1], data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] || 'null');
          if (ev === 'progress') { lines.push(data.text); draw(); }
          if (ev === 'answer') result = data;
          if (ev === 'failure') failure = data;
        }
      }
      if (failure) throw new Error(failure.message);
      const notes = [
        result.skipped?.length ? `Not updated: ${result.skipped.map((x) => `${x.repo} (${x.why})`).join(', ')}.` : '',
        result.missing ? `${SC.plural(result.missing, 'item')} still without a description.` : '',
      ].filter(Boolean);
      lines.push('Done. The map reloads in a moment.');
      draw(`${notes.map((n) => `<div class="u-list">${h(n)}</div>`).join('')}<div class="u-row"><button class="btn soft" data-close>Close</button></div>`);
    } catch (e) {
      draw(`<div class="err">${h(e.message || String(e))}</div><div class="u-row"><button class="btn soft" data-close>Close</button></div>`);
    } finally {
      running = false;
      box.querySelector('[data-close]')?.addEventListener('click', () => { box.hidden = true; });
    }
  }

  SC.addHeaderButton({ id: 'btn-update', label: 'Update floorplan', icon: 'update', menu: true, title: 'Get the newest code and redraw the map', onClick: () => (last?.length ? run() : check().then(() => { if (!last?.length) { box.innerHTML = '<h4>The map is up to date</h4><div class="u-list">No project changed since it was made. Update anyway?</div><div class="u-row"><button class="btn soft" data-later>Close</button><button class="btn" data-go>Update floorplan</button></div>'; box.hidden = false; box.querySelector('[data-later]').onclick = () => { box.hidden = true; }; box.querySelector('[data-go]').onclick = run; } })) });
  check();
  setInterval(check, 10 * 60e3);
})();
