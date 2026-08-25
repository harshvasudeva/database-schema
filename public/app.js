/* global state */
const state = {
  selectedDb: null,
  selectedTable: null,
  selectedSchema: null,
  selectedFullName: null,
  allDbs: [],
  allTables: [],
  includeViews: false,
  viewCount: 0,
  dbType: 'mssql',
};

/* ── DOM refs ── */
const dbList      = document.getElementById('dbList');
const tableList   = document.getElementById('tableList');
const schemaContainer = document.getElementById('schemaContainer');
const dbSearch    = document.getElementById('dbSearch');
const tableSearch = document.getElementById('tableSearch');
const dbCount     = document.getElementById('dbCount');
const tableCount  = document.getElementById('tableCount');
const colCount    = document.getElementById('colCount');
const statusDot   = document.getElementById('statusDot');
const statusText  = document.getElementById('statusText');
const includeViewsCheckbox = document.getElementById('includeViews');
const viewHint    = document.getElementById('viewHint');
const dbTypeBadge = document.getElementById('dbTypeBadge');
const dbTypeToggle = document.getElementById('dbTypeToggle');

/* ── DB type labels ── */
function dbTypeLabel(type) {
  if (type === 'mssql') return 'MSSQL';
  if (type === 'postgres') return 'Postgres';
  if (type.startsWith('postgres:')) return `PG: ${type.slice('postgres:'.length)}`;
  return type;
}
function dbTypeBadgeText(type) {
  if (type === 'mssql') return 'MSSQL';
  if (type.startsWith('postgres:')) return `PG:${type.slice('postgres:'.length)}`;
  return 'PG';
}

/* ── Breadcrumb ── */
const bcDb       = document.getElementById('bcDb');
const bcDbSep    = document.getElementById('bcDbSep');
const bcTable    = document.getElementById('bcTable');
const bcTableSep = document.getElementById('bcTableSep');

function setBreadcrumb(db, table) {
  if (db) {
    bcDbSep.style.display = '';
    bcDb.style.display = '';
    bcDb.textContent = db;
    bcDb.classList.toggle('active', !table);
  } else {
    bcDbSep.style.display = 'none';
    bcDb.style.display = 'none';
  }
  if (table) {
    bcTableSep.style.display = '';
    bcTable.style.display = '';
    bcTable.textContent = table;
    bcTable.classList.add('active');
  } else {
    bcTableSep.style.display = 'none';
    bcTable.style.display = 'none';
  }
}

/* ── Toast ── */
function toast(msg, type = 'error') {
  const tc = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="toast-icon">${type === 'error' ? '⚠' : '✓'}</span><span class="toast-msg">${msg}</span>`;
  tc.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

/* ── Connection status ── */
function setStatus(online, label) {
  statusDot.className = `status-dot ${online ? 'online' : 'offline'}`;
  statusText.textContent = label;
}

/* ── SVG icons ── */
const dbIcon = `<svg class="item-icon" viewBox="0 0 16 16" fill="none"><ellipse cx="8" cy="4" rx="5" ry="2" stroke="currentColor" stroke-width="1.2"/><path d="M3 4v3c0 1.105 2.239 2 5 2s5-.895 5-2V4" stroke="currentColor" stroke-width="1.2"/><path d="M3 7v3c0 1.105 2.239 2 5 2s5-.895 5-2V7" stroke="currentColor" stroke-width="1.2"/></svg>`;
const tableIcon = `<svg class="item-icon" viewBox="0 0 16 16" fill="none"><rect x="2" y="2" width="12" height="12" rx="1.5" stroke="currentColor" stroke-width="1.2"/><path d="M2 6h12M6 6v8" stroke="currentColor" stroke-width="1.2"/></svg>`;

/* ── DB Type toggle ── */
function renderDbTypeToggle(types) {
  dbTypeToggle.innerHTML = types.map(type =>
    `<button class="db-type-btn${type === state.dbType ? ' active' : ''}" data-type="${type}">${dbTypeLabel(type)}</button>`
  ).join('');
  dbTypeToggle.querySelectorAll('.db-type-btn').forEach(btn => {
    btn.addEventListener('click', () => setDbType(btn.dataset.type));
  });
}

function setDbType(type) {
  state.dbType = type;
  dbTypeBadge.textContent = dbTypeBadgeText(type);
  dbTypeBadge.classList.toggle('pg', type !== 'mssql');
  dbTypeToggle.querySelectorAll('.db-type-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.type === type);
  });

  state.selectedDb = null;
  state.selectedTable = null;
  state.allDbs = [];
  state.allTables = [];
  setBreadcrumb(null, null);
  tableList.innerHTML = `<li class="list-empty"><p>Select a database to view its tables</p></li>`;
  tableCount.textContent = '–';
  schemaContainer.innerHTML = `<div class="list-empty"><svg viewBox="0 0 48 48" fill="none"><path d="M8 12h10v24H8zM20 12h20v8H20zM20 24h20v4H20zM20 32h20v4H20z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg><p>Select a table to inspect its schema</p></div>`;
  colCount.textContent = '–';
  loadDatabases();
}

/* ── API helper ── */
function apiUrl(path) {
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}dbType=${encodeURIComponent(state.dbType)}`;
}

/* ── Load Databases ── */
async function loadDatabases() {
  dbList.innerHTML = `<li class="list-loader"><span class="spinner"></span> Loading databases…</li>`;
  try {
    const res = await DbExplorerApi.apiFetch(apiUrl('/api/databases'));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unknown error');

    state.allDbs = data.databases;
    setStatus(true, `Connected (${state.dbType}) · ${state.allDbs.length} db${state.allDbs.length !== 1 ? 's' : ''}`);
    renderDatabases(state.allDbs);
  } catch (err) {
    setStatus(false, `${state.dbType} connection failed`);
    dbList.innerHTML = `<li class="list-empty"><svg viewBox="0 0 48 48" fill="none"><circle cx="24" cy="24" r="20" stroke="currentColor" stroke-width="2"/><path d="M16 16l16 16M32 16L16 32" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><p>${err.message}</p></li>`;
    toast(`Failed to connect: ${err.message}`);
  }
}

function renderDatabases(list) {
  dbCount.textContent = list.length;
  if (!list.length) {
    dbList.innerHTML = `<li class="list-empty"><p>No databases found</p></li>`;
    return;
  }
  dbList.innerHTML = list.map(name => `
    <li class="db-item${state.selectedDb === name ? ' selected' : ''}" data-name="${escHtml(name)}" role="option" aria-selected="${state.selectedDb === name}" tabindex="0">
      ${dbIcon}
      <span class="item-label" title="${escHtml(name)}">${escHtml(name)}</span>
    </li>`).join('');

  dbList.querySelectorAll('.db-item').forEach(el => {
    el.addEventListener('click', () => selectDatabase(el.dataset.name));
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') selectDatabase(el.dataset.name); });
  });
}

/* ── Select Database ── */
async function selectDatabase(name) {
  if (state.selectedDb === name) return;
  state.selectedDb = name;
  state.selectedTable = null;

  renderDatabases(filterList(state.allDbs, dbSearch.value));
  setBreadcrumb(name, null);
  colCount.textContent = '–';
  schemaContainer.innerHTML = `<div class="list-empty"><svg viewBox="0 0 48 48" fill="none"><rect x="8" y="10" width="32" height="28" rx="4" stroke="currentColor" stroke-width="2"/><path d="M8 18h32M18 18v20" stroke="currentColor" stroke-width="2"/></svg><p>Select a table to inspect its schema</p></div>`;
  await loadTables(name);
}

/* ── Load Tables ── */
async function loadTables(db) {
  tableList.innerHTML = `<li class="list-loader"><span class="spinner"></span> Loading tables…</li>`;
  tableCount.textContent = '–';
  try {
    const res = await DbExplorerApi.apiFetch(apiUrl(`/api/tables?db=${encodeURIComponent(db)}&includeViews=${state.includeViews}`));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unknown error');

    state.allTables = data.tables;
    state.viewCount = data.tables.filter(t => t.type === 'VIEW').length;
    renderTables(state.allTables);
    updateViewHint();
  } catch (err) {
    tableList.innerHTML = `<li class="list-empty"><p>${err.message}</p></li>`;
    toast(`Failed to load tables: ${err.message}`);
  }
}

function updateViewHint() {
  if (state.viewCount > 0) {
    viewHint.textContent = `+${state.viewCount} view${state.viewCount !== 1 ? 's' : ''}`;
    viewHint.style.display = '';
  } else {
    viewHint.style.display = 'none';
  }
}

function renderTables(list) {
  tableCount.textContent = list.length;
  if (!list.length) {
    tableList.innerHTML = `<li class="list-empty"><p>No tables found in this database</p></li>`;
    return;
  }
  tableList.innerHTML = list.map(t => `
    <li class="table-item${state.selectedTable === t.fullName ? ' selected' : ''}" data-table="${escHtml(t.table)}" data-schema="${escHtml(t.schema)}" data-full="${escHtml(t.fullName)}" role="option" aria-selected="${state.selectedTable === t.fullName}" tabindex="0">
      ${tableIcon}
      <span class="item-label" title="${escHtml(t.fullName)}">${escHtml(t.table)}</span>
      <span class="item-schema">${escHtml(t.schema)}</span>
      ${t.type === 'VIEW' ? '<span class="item-type-badge view">VIEW</span>' : ''}
    </li>`).join('');

  tableList.querySelectorAll('.table-item').forEach(el => {
    el.addEventListener('click', () => selectTable(el.dataset.table, el.dataset.schema, el.dataset.full));
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') selectTable(el.dataset.table, el.dataset.schema, el.dataset.full); });
  });
}

/* ── Select Table ── */
async function selectTable(table, schema, fullName) {
  if (state.selectedTable === fullName) return;
  state.selectedTable = table;
  state.selectedSchema = schema;
  state.selectedFullName = fullName;
  renderTables(filterList(state.allTables, tableSearch.value, t => t.fullName + ' ' + t.table));
  setBreadcrumb(state.selectedDb, fullName);
  await loadColumns(state.selectedDb, table, schema);
}

/* ── Load Columns ── */
async function loadColumns(db, table, schema) {
  schemaContainer.innerHTML = `<div class="list-loader"><span class="spinner"></span> Loading schema…</div>`;
  colCount.textContent = '–';
  try {
    const res = await DbExplorerApi.apiFetch(apiUrl(`/api/columns?db=${encodeURIComponent(db)}&table=${encodeURIComponent(table)}&schema=${encodeURIComponent(schema)}`));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unknown error');

    renderColumns(data.columns);
  } catch (err) {
    schemaContainer.innerHTML = `<div class="list-empty"><p>${err.message}</p></div>`;
    toast(`Failed to load schema: ${err.message}`);
  }
}

function renderColumns(cols) {
  colCount.textContent = cols.length;
  if (!cols.length) {
    schemaContainer.innerHTML = `<div class="list-empty"><p>No columns found</p></div>`;
    return;
  }

  const rows = cols.map(c => {
    const lenStr = c.CHARACTER_MAXIMUM_LENGTH
      ? (c.CHARACTER_MAXIMUM_LENGTH === -1 ? 'MAX' : c.CHARACTER_MAXIMUM_LENGTH)
      : '';
    const isPk = c.IS_PRIMARY_KEY === 'YES';
    const defVal = c.COLUMN_DEFAULT ? escHtml(c.COLUMN_DEFAULT) : '<span style="opacity:.35">—</span>';
    return `
      <tr>
        <td class="col-name">
          ${isPk ? '<span class="pk-badge">PK</span>' : ''}
          ${escHtml(c.COLUMN_NAME)}
        </td>
        <td class="col-type">${escHtml(c.DATA_TYPE)}</td>
        <td class="col-len">${lenStr || '—'}</td>
        <td class="${c.IS_NULLABLE === 'NO' ? 'nullable-no' : 'nullable-yes'}">${c.IS_NULLABLE === 'NO' ? 'NOT NULL' : 'NULL'}</td>
        <td class="col-default">${defVal}</td>
      </tr>`;
  }).join('');

  schemaContainer.innerHTML = `
    <table class="schema-table" aria-label="Column schema">
      <thead>
        <tr>
          <th>Column</th>
          <th>Data Type</th>
          <th>Length</th>
          <th>Nullable</th>
          <th>Default</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/* ── Search / Filter ── */
function filterList(list, query, keyFn) {
  if (!query.trim()) return list;
  const q = query.toLowerCase();
  return list.filter(item => (keyFn ? keyFn(item) : item).toLowerCase().includes(q));
}

dbSearch.addEventListener('input', () => {
  renderDatabases(filterList(state.allDbs, dbSearch.value));
});

tableSearch.addEventListener('input', () => {
  renderTables(filterList(state.allTables, tableSearch.value, t => t.fullName + ' ' + t.table));
});

includeViewsCheckbox.addEventListener('change', () => {
  state.includeViews = includeViewsCheckbox.checked;
  if (state.selectedDb) {
    state.selectedTable = null;
    schemaContainer.innerHTML = `<div class="list-empty"><svg viewBox="0 0 48 48" fill="none"><rect x="8" y="10" width="32" height="28" rx="4" stroke="currentColor" stroke-width="2"/><path d="M8 18h32M18 18v20" stroke="currentColor" stroke-width="2"/></svg><p>Select a table to inspect its schema</p></div>`;
    colCount.textContent = '–';
    setBreadcrumb(state.selectedDb, null);
    loadTables(state.selectedDb);
  }
});

/* ── Helpers ── */
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ── Init: detect available db types ── */
async function init() {
  try {
    const res = await DbExplorerApi.apiFetch('/api/db-types');
    const data = await res.json();
    if (data.types && data.types.length > 1) {
      state.dbType = data.default || data.types[0];
      renderDbTypeToggle(data.types);
      dbTypeToggle.style.display = '';
      dbTypeBadge.textContent = dbTypeBadgeText(state.dbType);
      dbTypeBadge.classList.toggle('pg', state.dbType !== 'mssql');
    } else if (data.types && data.types.length === 1) {
      state.dbType = data.types[0];
      dbTypeBadge.textContent = dbTypeBadgeText(state.dbType);
      dbTypeBadge.classList.toggle('pg', state.dbType !== 'mssql');
    }
  } catch {
    state.dbType = 'mssql';
  }
  loadDatabases();
}

init();

/* ── Procedures button ──*/
const btnProcedures = document.getElementById('btnProcedures');
btnProcedures.addEventListener('click', (e) => {
  e.preventDefault();
  if (!state.selectedDb) {
    toast('Please select a database first', 'error');
    return;
  }
  window.location.href = `/procedures.html?db=${encodeURIComponent(state.selectedDb)}&dbType=${encodeURIComponent(state.dbType)}`;
});

/* ── Diagram button ──*/
const btnDiagram = document.getElementById('btnDiagram');
btnDiagram.addEventListener('click', (e) => {
  e.preventDefault();
  if (!state.selectedDb) {
    toast('Please select a database first', 'error');
    return;
  }
  window.location.href = `/schema-diagram.html?db=${encodeURIComponent(state.selectedDb)}&dbType=${encodeURIComponent(state.dbType)}`;
});

const btnGetSchema = document.getElementById('btnGetSchema');
btnGetSchema.addEventListener('click', (e) => {
  e.preventDefault();
  const dbParam = state.selectedDb ? `&db=${encodeURIComponent(state.selectedDb)}` : '';
  window.location.href = `/schema.html?dbType=${encodeURIComponent(state.dbType)}${dbParam}`;
});
