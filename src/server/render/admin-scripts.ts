// ─── Admin page inline scripts ───────────────────────────────────────────────
// Plain strings with no imports, so the dom test project can run them in
// happy-dom (src/client/__tests__/admin-scripts.test.ts). routes/admin.ts
// appends only the scripts a tab needs; each one no-ops when its markup is
// absent.

// Unsaved-changes guard, prepended to every tab's scripts. Editing a control
// marks its nearest [data-dirty-scope] with data-dirty; while any element
// carries it the browser asks before leaving (tab links, crumbs, reloads,
// closing). A successful save cleans only its own scope via
// wnAdmin.clean(el), so the reload that follows still asks when another
// card has unsaved edits.
export const DIRTY_SCRIPT = `
(function () {
  function scopeOf(el) { return el.closest('[data-dirty-scope]'); }
  function mark(e) { var s = scopeOf(e.target); if (s) s.setAttribute('data-dirty', ''); }
  document.addEventListener('input', mark);
  document.addEventListener('change', mark);
  window.addEventListener('beforeunload', function (e) {
    if (!document.querySelector('[data-dirty]')) return;
    e.preventDefault();
    e.returnValue = '';
  });
  window.wnAdmin = {
    clean: function (el) { var s = scopeOf(el); if (s) s.removeAttribute('data-dirty'); },
  };
})();
`

// Settings cards: every form.wn-admin-settings saves on its own, and its
// PUT /api/settings body carries ONLY that form's named controls (the API
// applies just the fields it receives). Checkboxes send booleans; inputs
// marked data-trim (slugs) are trimmed; everything else is sent raw.
export const SETTINGS_SCRIPT = `
(function () {
  document.querySelectorAll('form.wn-admin-settings').forEach(function (form) {
    var msg = form.querySelector('.wn-admin-status');
    function show(text) { if (msg) { msg.hidden = false; msg.textContent = text; } }
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var body = {};
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name) return;
        if (el.type === 'checkbox') body[el.name] = el.checked;
        else body[el.name] = el.hasAttribute('data-trim') ? el.value.trim() : el.value;
      });
      var res;
      try {
        res = await fetch('/api/settings', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch (err) {
        show('Save failed — network error.');
        return;
      }
      // Feedback first: a leave prompt (another card is dirty) may cancel
      // the reload, and the save did go through.
      if (res.ok) { show('Saved.'); window.wnAdmin.clean(form); window.location.reload(); return; }
      var detail = '';
      try { detail = (await res.json()).error || ''; } catch (err) { /* ignore */ }
      show(detail ? 'Save failed — ' + detail : 'Save failed — check the values and try again.');
    });
  });
})();
`

// Favicon controls are not a settings form (own buttons, own message line):
// an icon upload is a two-call flow, POST /api/media then a partial
// PUT /api/settings — the settings API only applies fields it receives.
export const ICON_SCRIPT = `
(function () {
  var uploadBtn = document.getElementById('wn-icon-upload');
  var removeBtn = document.getElementById('wn-icon-remove');
  var fileInput = document.getElementById('wn-icon-file');
  var msg = document.getElementById('wn-icon-msg');
  function show(text) { if (msg) { msg.hidden = false; msg.textContent = text; } }
  async function saveFavicon(patch) {
    var res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) { show('Saved.'); window.wnAdmin.clean(fileInput); window.location.reload(); return; }
    var detail = '';
    try { detail = (await res.json()).error || ''; } catch (err) { /* ignore */ }
    show('Save failed — ' + (detail || 'check the image and try again.'));
  }
  if (uploadBtn && fileInput) {
    uploadBtn.addEventListener('click', async function () {
      if (!fileInput.files || !fileInput.files[0]) { show('Choose an image first.'); return; }
      var form = new FormData();
      form.append('file', fileInput.files[0]);
      var res;
      try { res = await fetch('/api/media', { method: 'POST', body: form }); }
      catch (err) { show('Upload failed — network error.'); return; }
      if (!res.ok) {
        var detail = '';
        try { detail = (await res.json()).error || ''; } catch (err) { /* ignore */ }
        show('Upload failed — ' + (detail || res.status));
        return;
      }
      var uploaded = await res.json();
      await saveFavicon({ faviconMediaId: uploaded.id });
    });
  }
  if (removeBtn) {
    removeBtn.addEventListener('click', function () { saveFavicon({ faviconMediaId: null }); });
  }
})();
`

// Per-row role save: own button, own message line (favicon pattern) so a
// failed demotion (409 last admin, 403 revoked rights) never buries the rest
// of the table. Every user-controlled string was escaped server-side.
export const USERS_SCRIPT = `
(function () {
  document.querySelectorAll('tr[data-sub]').forEach(function (row) {
    var btn = row.querySelector('.wn-user-save');
    var sel = row.querySelector('select');
    var msg = row.querySelector('.wn-user-msg');
    if (!btn || !sel || !msg) return;
    btn.addEventListener('click', async function () {
      msg.hidden = false;
      msg.textContent = 'Saving…';
      var res;
      try {
        res = await fetch('/api/users/role', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sub: row.dataset.sub, role: sel.value }),
        });
      } catch (err) {
        msg.textContent = 'Save failed — network error.';
        return;
      }
      if (res.ok) {
        window.wnAdmin.clean(row);
        msg.textContent = 'Saved.';
        return;
      }
      var detail = '';
      try { detail = (await res.json()).error || ''; } catch (err) { /* ignore */ }
      msg.textContent = 'Save failed — ' + (detail || res.status);
    });
  });
})();
`

// OAuth clients & MCP connections: every row has its own buttons and message
// line (users/themes pattern). A new or rotated secret is shown once in a
// panel; "Done" reloads so the table reflects the change.
export const OAUTH_SCRIPT = `
(function () {
  async function call(url, body) {
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      var data = null;
      try { data = await res.json(); } catch (err) { /* 204 */ }
      return { ok: res.ok, status: res.status, data: data };
    } catch (err) {
      return { ok: false, status: 'network error', data: null };
    }
  }
  function show(msg, text) { msg.hidden = false; msg.textContent = text; }
  function failure(r) { return (r.data && r.data.error) || r.status; }
  var panel = document.getElementById('wn-oauth-secret-panel');
  function reveal(id, secret) {
    document.getElementById('wn-oauth-new-id').textContent = id;
    document.getElementById('wn-oauth-secret').textContent = secret;
    panel.hidden = false;
  }
  var done = document.getElementById('wn-oauth-secret-done');
  if (done) done.addEventListener('click', function () { location.reload(); });

  var create = document.getElementById('wn-oauth-create');
  if (create) create.addEventListener('click', async function () {
    var msg = document.getElementById('wn-oauth-create-msg');
    var type = document.getElementById('wn-oauth-type').value;
    var body = { type: type, name: document.getElementById('wn-oauth-name').value };
    if (type === 'machine') {
      body.surface = document.getElementById('wn-oauth-surface').value;
      body.role = document.getElementById('wn-oauth-role').value;
    } else {
      body.redirectUris = document.getElementById('wn-oauth-redirects').value
        .split('\\n').map(function (s) { return s.trim(); }).filter(Boolean);
    }
    show(msg, 'Creating…');
    var r = await call('/api/oauth-clients', body);
    if (!r.ok) { show(msg, 'Create failed — ' + failure(r)); return; }
    window.wnAdmin.clean(create);
    if (r.data.secret) { show(msg, 'Created.'); reveal(r.data.client.id, r.data.secret); }
    else location.reload();
  });

  var CONFIRM = {
    delete: 'Delete this client? Its tokens and connections stop working at once.',
    rotate: 'Rotate the secret? The current secret stops working at once.',
    block: 'Block this app? Its connections end at once and it cannot connect again.',
  };
  document.querySelectorAll('tr[data-client-id]').forEach(function (row) {
    var msg = row.querySelector('.wn-oauth-msg');
    var id = row.dataset.clientId;
    row.querySelectorAll('button[data-action]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var action = btn.dataset.action;
        if (CONFIRM[action] && !confirm(CONFIRM[action])) return;
        show(msg, 'Working…');
        var r = action === 'rotate' ? await call('/api/oauth-clients/rotate', { id: id })
          : action === 'delete' ? await call('/api/oauth-clients/delete', { id: id })
          : await call('/api/oauth-clients/block', { id: id, blocked: action === 'block' });
        if (!r.ok) { show(msg, 'Failed — ' + failure(r)); return; }
        if (action === 'rotate') { show(msg, 'Rotated.'); reveal(id, r.data.secret); }
        else location.reload();
      });
    });
  });

  document.querySelectorAll('tr[data-grant-id]').forEach(function (row) {
    var msg = row.querySelector('.wn-oauth-msg');
    var btn = row.querySelector('button[data-action="revoke"]');
    if (!btn || !msg) return;
    btn.addEventListener('click', async function () {
      if (!confirm('Revoke this connection? The app loses access at once.')) return;
      show(msg, 'Revoking…');
      var r = await call('/api/oauth-grants/revoke', { id: Number(row.dataset.grantId) });
      if (!r.ok) { show(msg, 'Failed — ' + failure(r)); return; }
      location.reload();
    });
  });
})();
`

// Theme gallery: one block per theme, each with its own buttons and message
// line (favicon/users pattern) so a failed save (400 invalid CSS, 409 name
// taken / delete-active) never buries the rest of the gallery. Writes hit
// /api/themes; activation is a partial PUT /api/settings.
export const THEMES_SCRIPT = `
(function () {
  async function call(method, url, body) {
    var res = await fetch(url, {
      method: method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    var detail = '';
    if (!res.ok) { try { detail = (await res.json()).error || ''; } catch (err) { /* ignore */ } }
    return { ok: res.ok, status: res.status, detail: detail };
  }
  function bind(msg) {
    function show(text) { msg.hidden = false; msg.textContent = text; }
    // opts.cleanOnOk: a successful save/create/delete leaves nothing unsaved
    // in this block; activate/deactivate keep its pending edits guarded.
    async function run(method, url, body, opts) {
      show('Working…');
      var r;
      try { r = await call(method, url, body); }
      catch (err) { show('Request failed — network error.'); return; }
      if (r.ok) {
        show('Done.');
        if (opts && opts.cleanOnOk) window.wnAdmin.clean(msg);
        window.location.reload();
        return;
      }
      show('Failed — ' + (r.detail || r.status));
    }
    return run;
  }
  function fields(root) {
    return {
      name: root.querySelector('[name=themeName]').value,
      description: root.querySelector('[name=themeDescription]').value,
      css: root.querySelector('[name=themeCss]').value,
    };
  }
  document.querySelectorAll('[data-theme-id]').forEach(function (root) {
    var id = root.dataset.themeId;
    var msg = root.querySelector('.wn-theme-msg');
    var run = bind(msg);
    root.querySelector('.wn-theme-save').addEventListener('click', function () {
      run('PUT', '/api/themes/' + id, fields(root), { cleanOnOk: true });
    });
    var activate = root.querySelector('.wn-theme-activate');
    if (activate) activate.addEventListener('click', function () {
      run('PUT', '/api/settings', { activeThemeId: Number(id) });
    });
    var deactivate = root.querySelector('.wn-theme-deactivate');
    if (deactivate) deactivate.addEventListener('click', function () {
      run('PUT', '/api/settings', { activeThemeId: null });
    });
    root.querySelector('.wn-theme-delete').addEventListener('click', function () {
      if (!window.confirm('Delete this theme?')) return;
      run('DELETE', '/api/themes/' + id, undefined, { cleanOnOk: true });
    });
  });
  var fresh = document.getElementById('wn-theme-new');
  if (fresh) {
    var freshMsg = fresh.querySelector('.wn-theme-msg');
    var freshRun = bind(freshMsg);
    fresh.querySelector('.wn-theme-create').addEventListener('click', function () {
      freshRun('POST', '/api/themes', fields(fresh), { cleanOnOk: true });
    });
  }
})();
`
