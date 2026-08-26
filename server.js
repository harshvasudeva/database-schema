const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const db = require('./db');
const { vault } = require('./vault');
const cache = require('./cache');
const { parseConnectionInput } = require('./parse-connection');
const { closePoolsFor, closeAllPools, testConnection } = require('./connect');
const { publicDir, ensureDataDir } = require('./paths');

const c = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  cyan:   '\x1b[36m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  blue:   '\x1b[34m',
  gray:   '\x1b[90m',
};

function ts() {
  return `${c.gray}[${new Date().toLocaleTimeString('en-GB', { hour12: false })}]${c.reset}`;
}
function logInfo(msg)    { console.log(`${ts()} ${c.cyan}ℹ${c.reset}  ${msg}`); }
function logOk(msg)      { console.log(`${ts()} ${c.green}✔${c.reset}  ${msg}`); }
function logWarn(msg)    { console.log(`${ts()} ${c.yellow}⚠${c.reset}  ${msg}`); }
function logError(msg)   { console.log(`${ts()} ${c.red}✖${c.reset}  ${msg}`); }
function logReq(method, route, extra) {
  console.log(`${ts()} ${c.blue}${c.bold}${method.padEnd(6)}${c.reset} ${c.bold}${route}${c.reset} ${c.gray}${extra || ''}${c.reset}`);
}
function fmtErr(err) { return err.message || String(err); }

function clientDriverError(err) {
  const msg = fmtErr(err);
  if (!msg || msg.length > 400) return null;
  const safe = [
    /pg_hba\.conf/i,
    /password authentication failed/i,
    /login failed/i,
    /ECONNREFUSED/i,
    /ETIMEDOUT/i,
    /ENOTFOUND/i,
    /timeout/i,
    /SSL connection/i,
    /SSL encryption/i,
    /self[- ]signed/i,
    /database ".*" does not exist/i,
    /permission denied/i,
    /HAS_DBACCESS/i,
    /cannot connect/i,
    /no pg_hba/i,
    /too many connections/i,
    /is not permitted to log in/i,
  ];
  if (safe.some((re) => re.test(msg))) return msg.replace(/\s+/g, ' ').trim();
  return null;
}

function sendErr(res, err, context) {
  if (err && (err.status === 400 || err.name === 'ValidationError')) {
    logWarn(`${context} — ${fmtErr(err)}`);
    return res.status(err.status || 400).json({ error: err.message });
  }
  if (err && err.status === 401) {
    return res.status(401).json({ error: 'Unlock required' });
  }
  if (err && err.status === 403) {
    return res.status(403).json({ error: err.message || 'Forbidden' });
  }
  if (err && err.status === 404) {
    return res.status(404).json({ error: err.message || 'Not found' });
  }
  if (err && err.status === 409) {
    return res.status(409).json({ error: err.message });
  }
  const driverMsg = clientDriverError(err);
  logError(`${context} — ${fmtErr(err)}`);
  if (driverMsg) {
    return res.status(502).json({ error: driverMsg });
  }
  res.status(500).json({ error: 'Internal server error' });
}

const sessions = new Map();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'dbx_session';

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function setSessionCookie(res, sid) {
  const secure = process.env.COOKIE_SECURE === '1' || process.env.COOKIE_SECURE === 'true';
  const parts = [
    `${COOKIE}=${sid}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

function createSession() {
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { createdAt: Date.now(), lastUsed: Date.now() });
  return sid;
}

function getSession(req) {
  const sid = parseCookies(req)[COOKIE];
  if (!sid) return null;
  const sess = sessions.get(sid);
  if (!sess) return null;
  if (Date.now() - sess.lastUsed > SESSION_TTL_MS) {
    sessions.delete(sid);
    return null;
  }
  sess.lastUsed = Date.now();
  return { sid, sess };
}

function requireUnlock(req, res, next) {
  if (!vault.unlocked) {
    return res.status(401).json({ error: 'Unlock required', setup: vault.exists() });
  }
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Unlock required', setup: true });
  }
  req.session = session;
  next();
}

async function cached(connectionId, dbName, kind, refresh, loader) {
  if (!refresh) {
    const hit = cache.read(connectionId, dbName, kind);
    if (hit) return { ...hit.data, cached: true, cachedAt: hit.cachedAt };
  }
  const data = await loader();
  const wrapped = cache.write(connectionId, dbName, kind, data);
  return { ...data, cached: false, cachedAt: wrapped.cachedAt };
}

function requireConn(req) {
  const id = req.params.id || req.query.connectionId || req.body && req.body.connectionId;
  if (!id) {
    const err = new Error('Missing connectionId');
    err.status = 400;
    err.name = 'ValidationError';
    throw err;
  }
  const conn = vault.get(id);
  if (!conn) {
    const err = new Error('Connection not found');
    err.status = 404;
    throw err;
  }
  return conn;
}

ensureDataDir();

const corsOrigin = (process.env.CORS_ORIGIN || '').trim();
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  hsts: false,
  crossOriginResourcePolicy: corsOrigin
    ? { policy: 'cross-origin' }
    : { policy: 'same-origin' },
}));
if (corsOrigin) {
  app.use(cors({ origin: corsOrigin.split(',').map(s => s.trim()).filter(Boolean), credentials: true }));
}
app.use(express.json({ limit: '256kb' }));
app.use(express.static(publicDir()));

app.get('/healthz', (req, res) => {
  res.json({ status: 'ok' });
});

app.get('/readyz', (req, res) => {
  res.json({
    status: 'ok',
    setup: vault.exists(),
    unlocked: vault.unlocked,
    engines: ['mssql', 'postgres'],
  });
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, try again shortly' },
  validate: { xForwardedForHeader: false },
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many unlock attempts' },
  validate: { xForwardedForHeader: false },
});

app.use('/api', apiLimiter);

app.get('/api/auth/status', (req, res) => {
  const session = getSession(req);
  res.json({
    setup: vault.exists(),
    unlocked: vault.unlocked && !!session,
    engines: ['mssql', 'postgres'],
    maxConnections: 50,
  });
});

app.post('/api/auth/setup', authLimiter, async (req, res) => {
  try {
    await vault.setup(req.body && req.body.password);
    const sid = createSession();
    setSessionCookie(res, sid);
    logOk('Vault created');
    res.json({ setup: true, unlocked: true });
  } catch (err) {
    sendErr(res, err, '/api/auth/setup');
  }
});

app.post('/api/auth/unlock', authLimiter, async (req, res) => {
  try {
    await vault.unlock(req.body && req.body.password);
    const sid = createSession();
    setSessionCookie(res, sid);
    logOk('Vault unlocked');
    res.json({ setup: true, unlocked: true });
  } catch (err) {
    sendErr(res, err, '/api/auth/unlock');
  }
});

app.post('/api/auth/lock', async (req, res) => {
  const session = getSession(req);
  if (session) sessions.delete(session.sid);
  if (sessions.size === 0) {
    vault.lock();
    try { await closeAllPools(); } catch { /* ignore */ }
  }
  clearSessionCookie(res);
  res.json({ unlocked: false });
});

app.post('/api/auth/reset', authLimiter, async (req, res) => {
  const confirm = String((req.body && req.body.confirm) || '').trim();
  if (confirm !== 'WIPE') {
    return res.status(400).json({
      error: 'Type WIPE to confirm. This permanently deletes the master password and every saved connection.',
    });
  }
  try {
    vault.wipe();
    cache.clear();
    sessions.clear();
    try { await closeAllPools(); } catch { /* ignore */ }
    clearSessionCookie(res);
    logWarn('Vault reset — all connections deleted');
    res.json({ setup: false, unlocked: false, wiped: true });
  } catch (err) {
    sendErr(res, err, '/api/auth/reset');
  }
});

app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/auth/')) return next();
  return requireUnlock(req, res, next);
});

app.get('/api/engines', (req, res) => {
  res.json({ engines: ['mssql', 'postgres'] });
});

app.get('/api/connections', (req, res) => {
  try {
    res.json({ connections: vault.listPublic() });
  } catch (err) {
    sendErr(res, err, '/api/connections');
  }
});

app.post('/api/connections/test', async (req, res) => {
  logReq('POST', '/api/connections/test');
  try {
    const body = req.body || {};
    const parsed = parseConnectionInput({ ...body, name: body.name || 'test' });
    await testConnection({ ...parsed, id: 'test' });
    res.json({ ok: true, type: parsed.type, host: parsed.host, database: parsed.database });
  } catch (err) {
    sendErr(res, err, '/api/connections/test');
  }
});

app.post('/api/connections', async (req, res) => {
  logReq('POST', '/api/connections');
  try {
    const parsed = parseConnectionInput(req.body || {});
    const saved = vault.add(parsed);
    logOk(`Saved connection ${saved.name} (${saved.type})`);
    res.status(201).json({ connection: saved });
  } catch (err) {
    sendErr(res, err, '/api/connections');
  }
});

app.put('/api/connections/:id', async (req, res) => {
  logReq('PUT', `/api/connections/${req.params.id}`);
  try {
    const existing = vault.get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Connection not found' });
    const body = req.body || {};
    const parsed = parseConnectionInput({
      name: body.name || existing.name,
      type: body.type || existing.type,
      connectionString: body.connectionString,
      host: body.host || existing.host,
      port: body.port || existing.port,
      user: body.user || existing.user,
      password: body.password || existing.password,
      database: body.database || existing.database,
    });
    const saved = vault.update(req.params.id, parsed);
    await closePoolsFor(req.params.id);
    cache.clear(req.params.id);
    res.json({ connection: saved });
  } catch (err) {
    sendErr(res, err, '/api/connections/:id');
  }
});

app.delete('/api/connections/:id', async (req, res) => {
  logReq('DELETE', `/api/connections/${req.params.id}`);
  try {
    const ok = vault.remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Connection not found' });
    await closePoolsFor(req.params.id);
    cache.clear(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    sendErr(res, err, '/api/connections/:id');
  }
});

app.get('/api/connections/:id/databases', async (req, res) => {
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  logReq('GET', `/api/connections/${req.params.id}/databases`, refresh ? 'refresh' : '');
  try {
    const conn = requireConn(req);
    const result = await cached(conn.id, '_server', 'databases_access', refresh, () => db.listDatabases(conn));
    logOk(`Returned ${result.databases.length} database(s) for ${conn.name}${result.cached ? ' (cache)' : ''}`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/databases');
  }
});

app.get('/api/tables', async (req, res) => {
  const { db: dbName, includeViews } = req.query;
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const withViews = includeViews === 'true' || includeViews === '1';
  logReq('GET', '/api/tables', `db=${dbName} views=${withViews}`);
  if (!dbName) return res.status(400).json({ error: 'Missing db parameter' });
  try {
    const conn = requireConn(req);
    const kind = withViews ? 'tables_views' : 'tables';
    const result = await cached(conn.id, dbName, kind, refresh, () => db.listTables(conn, dbName, withViews));
    logOk(`Returned ${result.tables.length} table(s) from [${dbName}]${result.cached ? ' (cache)' : ''}`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/tables');
  }
});

app.get('/api/columns', async (req, res) => {
  const { db: dbName, table, schema } = req.query;
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  if (!dbName || !table) return res.status(400).json({ error: 'Missing db or table parameter' });
  try {
    const conn = requireConn(req);
    const schemaName = schema || (conn.type === 'postgres' ? 'public' : 'dbo');
    logReq('GET', '/api/columns', `${schemaName}.${table}`);
    const kind = `columns_${schemaName}_${table}`;
    const result = await cached(conn.id, dbName, kind, refresh, () => db.getColumns(conn, dbName, table, schemaName));
    logOk(`Returned ${result.columns.length} column(s)${result.cached ? ' (cache)' : ''}`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/columns');
  }
});

app.get('/api/schema', async (req, res) => {
  const { db: dbName, includeViews } = req.query;
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const withViews = includeViews === 'true' || includeViews === '1';
  if (!dbName) return res.status(400).json({ error: 'Missing db parameter' });
  logReq('GET', '/api/schema', `db=${dbName}`);
  try {
    const conn = requireConn(req);
    const kind = withViews ? 'schema_views' : 'schema';
    const result = await cached(conn.id, dbName, kind, refresh, () => db.getSchema(conn, dbName, withViews));
    logOk(`Full schema: ${result.tables.length} table(s)${result.cached ? ' (cache)' : ''}`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/schema');
  }
});

app.get('/api/relationships', async (req, res) => {
  const { db: dbName } = req.query;
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  if (!dbName) return res.status(400).json({ error: 'Missing db parameter' });
  try {
    const conn = requireConn(req);
    const result = await cached(conn.id, dbName, 'relationships', refresh, async () => ({
      db: dbName,
      relationships: await db.getRelationships(conn, dbName),
    }));
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/relationships');
  }
});

app.get('/api/procedures', async (req, res) => {
  const { db: dbName } = req.query;
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  if (!dbName) return res.status(400).json({ error: 'Missing db parameter' });
  try {
    const conn = requireConn(req);
    const result = await cached(conn.id, dbName, 'procedures', refresh, () => db.listProcedures(conn, dbName));
    logOk(`Returned ${result.procedures.length} procedure(s)${result.cached ? ' (cache)' : ''}`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/procedures');
  }
});

app.get('/api/procedure_definition', async (req, res) => {
  const { db: dbName, schema, name } = req.query;
  if (!dbName || !schema || !name) {
    return res.status(400).json({ error: 'Missing db, schema, or name parameter' });
  }
  try {
    const conn = requireConn(req);
    const definition = await db.getProcedure(conn, dbName, schema, name);
    if (definition === null) return res.status(404).json({ error: 'Procedure not found' });
    res.json({ definition });
  } catch (err) {
    sendErr(res, err, '/api/procedure_definition');
  }
});

app.get('/api/dbml', async (req, res) => {
  const { db: dbName, includeViews } = req.query;
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const withViews = includeViews === 'true' || includeViews === '1';
  if (!dbName) return res.status(400).json({ error: 'Missing db parameter' });
  try {
    const conn = requireConn(req);
    const kind = withViews ? 'dbml_views' : 'dbml';
    const result = await cached(conn.id, dbName, kind, refresh, async () => ({
      dbml: await db.getDbml(conn, dbName, withViews),
    }));
    res.type('text/plain').send(result.dbml);
  } catch (err) {
    sendErr(res, err, '/api/dbml');
  }
});

app.get('/api/cache', (req, res) => {
  try {
    const connectionId = req.query.connectionId;
    res.json(cache.stats(connectionId));
  } catch (err) {
    sendErr(res, err, '/api/cache');
  }
});

app.post('/api/cache/clear', (req, res) => {
  try {
    const { connectionId, db: dbName } = req.body || {};
    const result = cache.clear(connectionId, dbName);
    logOk(`Cache cleared (${result.cleared})`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/cache/clear');
  }
});

app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON' });
  }
  return sendErr(res, err, req.path || 'middleware');
});

const PORT = parseInt(process.env.APP_PORT, 10) || 3000;
const BIND = process.env.APP_BIND || '0.0.0.0';

const server = app.listen(PORT, BIND, () => {
  console.log('');
  console.log(`  ${c.bold}${c.cyan}DB Explorer${c.reset}  ${c.green}▶ http://${BIND}:${PORT}${c.reset}`);
  console.log(`  ${c.gray}Engines :${c.reset} MSSQL, PostgreSQL`);
  console.log(`  ${c.gray}Vault   :${c.reset} ${vault.exists() ? 'present — unlock in the UI' : 'not set up — create a master password in the UI'}`);
  console.log(`  ${c.gray}Data    :${c.reset} ${require('./paths').dataDir()}`);
  console.log('');
  logInfo('Waiting for requests…');
  console.log('');
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logInfo(`${signal} received, shutting down…`);
  vault.lock();
  sessions.clear();
  server.close(async () => {
    try { await closeAllPools(); } catch (err) {
      logError(`Error closing pools — ${fmtErr(err)}`);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
