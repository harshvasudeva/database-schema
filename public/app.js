/* global DbExplorerApi */
const state = {
  screen: 'unlock',
  connections: [],
  selectedConn: null,
  selectedDb: null,
  selectedTable: null,
  selectedSchema: null,
  selectedFullName: null,
  allDbs: [],
  allTables: [],
  includeViews: false,
  viewCount: 0,
  editingId: null,
};

const $ = (id) => document.getElementById(id);

function toast(msg, type = 'error') {
  const tc = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="toast-icon">${type === 'error' ? '⚠' : '✓'}</span><span class="toast-msg">${escHtml(msg)}</span>`;
  tc.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setStatus(online, label) {
  $('statusDot').className = `status-dot ${online ? 'online' : 'offline'}`;
  $('statusText').textContent = label;
}

function showScreen(name) {
  state.screen = name;
  $('screenUnlock').classList.toggle('active', name === 'unlock');
  $('screenHome').classList.toggle('active', name === 'home');
  $('screenBrowse').classList.toggle('active', name === 'browse');
  $('headerActions').style.display = name === 'unlock' ? 'none' : '';
}

function setBreadcrumb() {
  const conn = state.selectedConn;
  $('bcConnSep').style.display = conn ? '' : 'none';
  $('bcConn').style.display = conn ? '' : 'none';
  $('bcConn').textContent = conn ? conn.name : '';
  $('bcDbSep').style.display = state.selectedDb ? '' : 'none';
  $('bcDb').style.display = state.selectedDb ? '' : 'none';
  $('bcDb').textContent = state.selectedDb || '';
  $('bcTableSep').style.display = state.selectedFullName ? '' : 'none';
  $('bcTable').style.display = state.selectedFullName ? '' : 'none';
  $('bcTable').textContent = state.selectedFullName || '';
}

function qs(extra = {}) {
  const p = new URLSearchParams();
  if (state.selectedConn) p.set('connectionId', state.selectedConn.id);
  Object.entries(extra).forEach(([k, v]) => {
    if (v != null && v !== '') p.set(k, v);
  });
  const s = p.toString();
  return s ? `?${s}` : '';
}

function engineLabel(type) {
  return type === 'mssql' ? 'MSSQL' : 'Postgres';
}

/* ── Auth ── */
async function checkAuth() {
  const data = await DbExplorerApi.apiJson('/api/auth/status', { skipAuth: true });
  $('resetPanel').style.display = 'none';
  $('resetConfirm').value = '';
  $('resetError').textContent = '';
  $('masterPassword').required = true;
  if (!data.setup) {
    $('unlockTitle').textContent = 'Create master password';
    $('unlockHelp').textContent = 'This password encrypts connection secrets on disk (Argon2id + AES-256-GCM). It is not stored. You will need it after every restart.';
    $('unlockSubmit').textContent = 'Create vault';
    $('btnForgot').style.display = 'none';
    showScreen('unlock');
    setStatus(false, 'Setup');
    return;
  }
  if (!data.unlocked) {
    $('unlockTitle').textContent = 'Unlock';
    $('unlockHelp').textContent = 'Enter your master password to decrypt saved database connections.';
    $('unlockSubmit').textContent = 'Unlock';
    $('btnForgot').style.display = '';
    showScreen('unlock');
    setStatus(false, 'Locked');
    return;
  }
  setStatus(true, 'Unlocked');
  await loadHome();
}

$('unlockForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('unlockError').textContent = '';
  const password = $('masterPassword').value;
  const setup = $('unlockSubmit').textContent.includes('Create');
  try {
    await DbExplorerApi.apiJson(setup ? '/api/auth/setup' : '/api/auth/unlock', {
      method: 'POST',
      body: { password },
      skipAuth: true,
    });
    $('masterPassword').value = '';
    setStatus(true, 'Unlocked');
    await loadHome();
  } catch (err) {
    $('unlockError').textContent = err.message;
  }
});

$('btnLock').addEventListener('click', async () => {
  await DbExplorerApi.apiFetch('/api/auth/lock', { method: 'POST' });
  state.connections = [];
  state.selectedConn = null;
  await checkAuth();
});

window.addEventListener('dbx-locked', () => {
  if (state.screen !== 'unlock') checkAuth();
});

function openResetPanel() {
  $('btnForgot').style.display = 'none';
  $('resetPanel').style.display = '';
  $('resetConfirm').focus();
}

$('btnForgot').addEventListener('click', openResetPanel);
$('btnResetHome').addEventListener('click', () => {
  $('unlockTitle').textContent = 'Reset vault';
  $('unlockHelp').textContent = 'If you remember the password, you can still unlock instead of wiping.';
  $('unlockSubmit').textContent = 'Unlock';
  $('masterPassword').required = false;
  showScreen('unlock');
  $('headerActions').style.display = 'none';
  openResetPanel();
});

$('btnResetVault').addEventListener('click', async () => {
  $('resetError').textContent = '';
  const confirm = $('resetConfirm').value.trim();
  if (confirm !== 'WIPE') {
    $('resetError').textContent = 'Type WIPE in the box to confirm.';
    return;
  }
  if (!window.confirm('This deletes the master password and ALL saved database connections. Continue?')) {
    return;
  }
  try {
    await DbExplorerApi.apiJson('/api/auth/reset', {
      method: 'POST',
      body: { confirm: 'WIPE' },
      skipAuth: true,
    });
    state.connections = [];
    state.selectedConn = null;
    toast('Vault wiped. Create a new master password.', 'success');
    await checkAuth();
  } catch (err) {
    $('resetError').textContent = err.message;
  }
});

/* ── Home ── */
async function loadHome() {
  showScreen('home');
  state.selectedConn = null;
  state.selectedDb = null;
  state.selectedTable = null;
  setBreadcrumb();
  $('dbTypeBadge').textContent = 'Vault';
  const data = await DbExplorerApi.apiJson('/api/connections');
  state.connections = data.connections || [];
  renderConnections();
  try {
    const stats = await DbExplorerApi.apiJson('/api/cache');
    $('cacheStats').textContent = stats.entries ? `${stats.entries} cached` : '';
  } catch { $('cacheStats').textContent = ''; }
}

function renderConnections() {
  const grid = $('connGrid');
  const empty = $('connEmpty');
  if (!state.connections.length) {
    grid.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';
  grid.innerHTML = state.connections.map((c) => `
    <article class="conn-card" data-id="${escHtml(c.id)}">
      <div class="conn-card-top">
        <h3>${escHtml(c.name)}</h3>
        <span class="logo-badge${c.type === 'postgres' ? ' pg' : ''}">${engineLabel(c.type)}</span>
      </div>
      <div class="conn-meta">${escHtml(c.user)}@${escHtml(c.host)}:${escHtml(c.port)}/${escHtml(c.database || '')}</div>
      <div class="conn-card-actions">
        <button type="button" data-edit="${escHtml(c.id)}">Edit</button>
        <button type="button" data-del="${escHtml(c.id)}">Delete</button>
      </div>
    </article>`).join('');

  grid.querySelectorAll('.conn-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openConnection(card.dataset.id);
    });
  });
  grid.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); openConnModal(btn.dataset.edit); });
  });
  grid.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); deleteConn(btn.dataset.del); });
  });
}

async function openConnection(id, refresh = false) {
  const conn = state.connections.find((c) => c.id === id);
  if (!conn) return;
  state.selectedConn = conn;
  state.selectedDb = null;
  state.selectedTable = null;
  state.allDbs = [];
  state.allTables = [];
  $('dbTypeBadge').textContent = engineLabel(conn.type);
  $('dbTypeBadge').classList.toggle('pg', conn.type === 'postgres');
  showScreen('browse');
  setBreadcrumb();
  $('dbList').innerHTML = `<li class="list-loader"><span class="spinner"></span> Loading databases…</li>`;
  $('tableList').innerHTML = `<li class="list-empty"><p>Select a database to view its tables</p></li>`;
  $('schemaContainer').innerHTML = `<div class="list-empty"><p>Select a table to inspect its schema</p></div>`;
  $('dbCount').textContent = '–';
  $('tableCount').textContent = '–';
  $('colCount').textContent = '–';
  try {
    const data = await DbExplorerApi.apiJson(`/api/connections/${encodeURIComponent(id)}/databases${refresh ? '?refresh=1' : ''}`);
    state.allDbs = data.databases || [];
    setStatus(true, `${conn.name} · ${state.allDbs.length} db${state.allDbs.length === 1 ? '' : 's'}${data.cached ? ' · cached' : ''}`);
    renderDatabases(state.allDbs);
  } catch (err) {
    setStatus(false, err.message);
    $('dbList').innerHTML = `<li class="list-empty"><p>${escHtml(err.message)}</p></li>`;
    toast(err.message);
  }
}

function renderDatabases(list) {
  $('dbCount').textContent = list.length;
  if (!list.length) {
    $('dbList').innerHTML = `<li class="list-empty"><p>No databases</p></li>`;
    return;
  }
  $('dbList').innerHTML = list.map((name) => `
    <li class="db-item${state.selectedDb === name ? ' selected' : ''}" data-name="${escHtml(name)}" role="option" tabindex="0">
      <span class="item-label" title="${escHtml(name)}">${escHtml(name)}</span>
    </li>`).join('');
  $('dbList').querySelectorAll('.db-item').forEach((el) => {
    el.addEventListener('click', () => selectDatabase(el.dataset.name));
  });
}

async function selectDatabase(name, refresh = false) {
  state.selectedDb = name;
  state.selectedTable = null;
  state.selectedFullName = null;
  renderDatabases(filterList(state.allDbs, $('dbSearch').value));
  setBreadcrumb();
  $('schemaContainer').innerHTML = `<div class="list-empty"><p>Select a table to inspect its schema</p></div>`;
  $('colCount').textContent = '–';
  $('tableList').innerHTML = `<li class="list-loader"><span class="spinner"></span> Loading tables…</li>`;
  try {
    const data = await DbExplorerApi.apiJson(`/api/tables${qs({ db: name, includeViews: state.includeViews, refresh: refresh ? '1' : undefined })}`);
    state.allTables = data.tables || [];
    state.viewCount = state.allTables.filter((t) => t.type === 'VIEW').length;
    renderTables(state.allTables);
    if (state.viewCount > 0) {
      $('viewHint').textContent = `+${state.viewCount} view${state.viewCount === 1 ? '' : 's'}`;
      $('viewHint').style.display = '';
    } else $('viewHint').style.display = 'none';
  } catch (err) {
    $('tableList').innerHTML = `<li class="list-empty"><p>${escHtml(err.message)}</p></li>`;
    toast(err.message);
  }
}

function renderTables(list) {
  $('tableCount').textContent = list.length;
  if (!list.length) {
    $('tableList').innerHTML = `<li class="list-empty"><p>No tables found</p></li>`;
    return;
  }
  $('tableList').innerHTML = list.map((t) => `
    <li class="table-item${state.selectedTable === t.fullName ? ' selected' : ''}" data-table="${escHtml(t.table)}" data-schema="${escHtml(t.schema)}" data-full="${escHtml(t.fullName)}" tabindex="0">
      <span class="item-label" title="${escHtml(t.fullName)}">${escHtml(t.table)}</span>
      <span class="item-schema">${escHtml(t.schema)}</span>
      ${t.type === 'VIEW' ? '<span class="item-type-badge view">VIEW</span>' : ''}
    </li>`).join('');
  $('tableList').querySelectorAll('.table-item').forEach((el) => {
    el.addEventListener('click', () => selectTable(el.dataset.table, el.dataset.schema, el.dataset.full));
  });
}

async function selectTable(table, schema, fullName, refresh = false) {
  state.selectedTable = table;
  state.selectedSchema = schema;
  state.selectedFullName = fullName;
  renderTables(filterList(state.allTables, $('tableSearch').value, (t) => t.fullName + ' ' + t.table));
  setBreadcrumb();
  $('schemaContainer').innerHTML = `<div class="list-loader"><span class="spinner"></span> Loading schema…</div>`;
  try {
    const data = await DbExplorerApi.apiJson(`/api/columns${qs({ db: state.selectedDb, table, schema, refresh: refresh ? '1' : undefined })}`);
    renderColumns(data.columns || [], data.cached);
  } catch (err) {
    $('schemaContainer').innerHTML = `<div class="list-empty"><p>${escHtml(err.message)}</p></div>`;
    toast(err.message);
  }
}

function renderColumns(cols, cached) {
  $('colCount').textContent = cached ? `${cols.length} · cached` : cols.length;
  if (!cols.length) {
    $('schemaContainer').innerHTML = `<div class="list-empty"><p>No columns found</p></div>`;
    return;
  }
  const rows = cols.map((c) => {
    const lenStr = c.CHARACTER_MAXIMUM_LENGTH
      ? (c.CHARACTER_MAXIMUM_LENGTH === -1 ? 'MAX' : c.CHARACTER_MAXIMUM_LENGTH)
      : '';
    const isPk = c.IS_PRIMARY_KEY === 'YES';
    const defVal = c.COLUMN_DEFAULT ? escHtml(c.COLUMN_DEFAULT) : '<span style="opacity:.35">—</span>';
    return `<tr>
      <td class="col-name">${isPk ? '<span class="pk-badge">PK</span>' : ''}${escHtml(c.COLUMN_NAME)}</td>
      <td class="col-type">${escHtml(c.DATA_TYPE)}</td>
      <td class="col-len">${lenStr || '—'}</td>
      <td class="${c.IS_NULLABLE === 'NO' ? 'nullable-no' : 'nullable-yes'}">${c.IS_NULLABLE === 'NO' ? 'NOT NULL' : 'NULL'}</td>
      <td class="col-default">${defVal}</td>
    </tr>`;
  }).join('');
  $('schemaContainer').innerHTML = `<table class="schema-table" aria-label="Column schema">
    <thead><tr><th>Column</th><th>Data Type</th><th>Length</th><th>Nullable</th><th>Default</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function filterList(list, query, keyFn) {
  if (!query.trim()) return list;
  const q = query.toLowerCase();
  return list.filter((item) => (keyFn ? keyFn(item) : item).toLowerCase().includes(q));
}

$('dbSearch').addEventListener('input', () => renderDatabases(filterList(state.allDbs, $('dbSearch').value)));
$('tableSearch').addEventListener('input', () => {
  renderTables(filterList(state.allTables, $('tableSearch').value, (t) => t.fullName + ' ' + t.table));
});
$('includeViews').addEventListener('change', () => {
  state.includeViews = $('includeViews').checked;
  if (state.selectedDb) selectDatabase(state.selectedDb, true);
});

$('bcHome').addEventListener('click', () => loadHome());
$('bcConn').addEventListener('click', () => {
  if (state.selectedConn) openConnection(state.selectedConn.id);
});

$('btnSync').addEventListener('click', async () => {
  if (state.screen === 'home') {
    await DbExplorerApi.apiJson('/api/cache/clear', { method: 'POST', body: {} });
    toast('Cache cleared', 'success');
    await loadHome();
    return;
  }
  if (state.selectedTable) return selectTable(state.selectedTable, state.selectedSchema, state.selectedFullName, true);
  if (state.selectedDb) return selectDatabase(state.selectedDb, true);
  if (state.selectedConn) return openConnection(state.selectedConn.id, true);
});

$('btnClearCache').addEventListener('click', async () => {
  const body = {};
  if (state.selectedConn) body.connectionId = state.selectedConn.id;
  if (state.selectedDb) body.db = state.selectedDb;
  await DbExplorerApi.apiJson('/api/cache/clear', { method: 'POST', body });
  toast('Cache cleared', 'success');
  if (state.selectedConn && state.screen === 'browse') openConnection(state.selectedConn.id, true);
  else loadHome();
});

$('btnProcedures').addEventListener('click', (e) => {
  e.preventDefault();
  if (!state.selectedConn || !state.selectedDb) return toast('Select a database first');
  window.location.href = `/procedures.html${qs({ db: state.selectedDb })}`;
});
$('btnDiagram').addEventListener('click', (e) => {
  e.preventDefault();
  if (!state.selectedConn || !state.selectedDb) return toast('Select a database first');
  window.location.href = `/schema.html${qs({ db: state.selectedDb })}`;
});
$('btnGetSchema').addEventListener('click', (e) => {
  e.preventDefault();
  if (!state.selectedConn) return toast('Open a connection first');
  const extra = state.selectedDb ? { db: state.selectedDb } : {};
  window.location.href = `/schema.html${qs(extra)}`;
});

/* ── Add / edit connection ── */
function connPayload() {
  return {
    name: $('connName').value.trim(),
    type: $('connType').value,
    connectionString: $('connString').value.trim(),
    host: $('connHost').value.trim(),
    port: $('connPort').value.trim(),
    user: $('connUser').value.trim(),
    password: $('connPassword').value,
    database: $('connDatabase').value.trim(),
  };
}

function openConnModal(id) {
  state.editingId = id || null;
  $('connModalTitle').textContent = id ? 'Edit connection' : 'Add connection';
  $('connError').textContent = '';
  $('connForm').reset();
  if (id) {
    const c = state.connections.find((x) => x.id === id);
    if (c) {
      $('connName').value = c.name;
      $('connType').value = c.type;
      $('connHost').value = c.host;
      $('connPort').value = c.port;
      $('connUser').value = c.user;
      $('connDatabase').value = c.database || '';
      $('connPassword').placeholder = 'Leave blank to keep current';
    }
  } else {
    $('connPassword').placeholder = '';
  }
  $('connModal').classList.add('open');
}

function closeConnModal() {
  $('connModal').classList.remove('open');
  state.editingId = null;
}

$('btnAddConn').addEventListener('click', () => openConnModal());
$('btnCancelConn').addEventListener('click', closeConnModal);

// Close only if press AND release both happen on the dimmed backdrop.
// A click-only listener fires when a <select> option is chosen (mouseup lands
// on the overlay) and instantly closes the dialog while editing.
let backdropPress = false;
$('connModal').addEventListener('mousedown', (e) => {
  backdropPress = e.target === $('connModal');
});
$('connModal').addEventListener('mouseup', (e) => {
  if (backdropPress && e.target === $('connModal')) closeConnModal();
  backdropPress = false;
});
$('connForm').addEventListener('mousedown', (e) => e.stopPropagation());
$('connForm').addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('connModal').classList.contains('open')) closeConnModal();
});

$('btnTestConn').addEventListener('click', async () => {
  $('connError').textContent = '';
  try {
    const result = await DbExplorerApi.apiJson('/api/connections/test', { method: 'POST', body: connPayload() });
    toast(`Connected (${result.type} ${result.host}/${result.database})`, 'success');
  } catch (err) {
    $('connError').textContent = err.message;
  }
});

$('connForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('connError').textContent = '';
  try {
    const body = connPayload();
    if (state.editingId) {
      await DbExplorerApi.apiJson(`/api/connections/${encodeURIComponent(state.editingId)}`, { method: 'PUT', body });
    } else {
      await DbExplorerApi.apiJson('/api/connections', { method: 'POST', body });
    }
    closeConnModal();
    toast('Connection saved', 'success');
    await loadHome();
  } catch (err) {
    $('connError').textContent = err.message;
  }
});

async function deleteConn(id) {
  if (!confirm('Remove this connection? Secrets are deleted from the vault.')) return;
  await DbExplorerApi.apiJson(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
  toast('Connection removed', 'success');
  await loadHome();
}

checkAuth().catch((err) => {
  setStatus(false, 'Failed');
  toast(err.message);
});
