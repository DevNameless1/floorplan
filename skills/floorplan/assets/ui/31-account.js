// Who is signed in, and Sign out: only on a map with accounts (floorplan/accounts.json).
(() => {
  const SC = window.Floorplan;
  const S = window.FLOORPLAN_SERVER;
  if (!SC || SC.exported || !S?.login) return;
  SC.icons.account = '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>';
  SC.addHeaderButton({ id: 'btn-account', menu: true, label: `${S.login} · Sign out`, icon: 'account', title: `Signed in as ${S.login} (${S.role})`,
    onClick: () => fetch('/logout', { method: 'POST' }).finally(() => location.reload()) });
})();
