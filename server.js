require('dotenv').config();
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const db = require('./db');

const c = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  cyan:   '\x1b[36m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  blue:   '\x1b[34m',
  magenta:'\x1b[35m',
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
  const m = method.padEnd(6);
  console.log(`${ts()} ${c.blue}${c.bold}${m}${c.reset} ${c.bold}${route}${c.reset} ${c.gray}${extra || ''}${c.reset}`);
}

function fmtErr(err) {
  return err.message || String(err);
}

function parseDbType(val) {
  return db.normalizeDbType(val);
}

const APP_API_KEY = process.env.APP_API_KEY || '';
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && !APP_API_KEY) {
  console.error('ERROR: APP_API_KEY is required when NODE_ENV=production');
  console.error('Set it in .env: APP_API_KEY=your-secret-key-here');
  process.exit(1);
}

function keysEqual(provided, expected) {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function authenticateApp(req, res, next) {
  if (!APP_API_KEY) return next();
  const header = req.headers.authorization || req.headers['x-api-key'] || '';
  const provided = String(header).replace(/^Bearer\s+/i, '').trim();
  if (!provided) {
    return res.status(401).json({ error: 'Unauthorized: missing API key' });
  }
  if (!keysEqual(provided, APP_API_KEY)) {
    return res.status(403).json({ error: 'Forbidden: invalid API key' });
  }
  next();
}

function sendErr(res, err, context) {
  if (err && (err.status === 400 || err.name === 'ValidationError')) {
    logWarn(`${context} — ${fmtErr(err)}`);
    return res.status(400).json({ error: err.message });
  }
  logError(`${context} — ${fmtErr(err)}`);
  res.status(500).json({ error: 'Internal server error' });
}

const corsOrigin = (process.env.CORS_ORIGIN || '').trim();

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  // TLS is expected at a reverse proxy; do not pin HSTS from the Node process.
  hsts: false,
  crossOriginResourcePolicy: corsOrigin
    ? { policy: 'cross-origin' }
    : { policy: 'same-origin' },
}));

if (corsOrigin) {
  const allow = corsOrigin.split(',').map(s => s.trim()).filter(Boolean);
  app.use(cors({ origin: allow }));
}

app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/healthz', (req, res) => {
  res.json({ status: 'ok' });
});

app.get('/readyz', (req, res) => {
  const types = db.getAvailableDbTypes();
  if (!types.length) return res.status(503).json({ status: 'not ready', types: [] });
  res.json({ status: 'ok', types });
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, try again shortly' },
  validate: { xForwardedForHeader: false },
});
app.use('/api', apiLimiter);
app.use('/api', authenticateApp);

app.get('/api/db-types', (req, res) => {
  res.json({ types: db.getAvailableDbTypes(), default: db.getDefaultDbType() });
});

app.get('/api/databases', async (req, res) => {
  const dbType = parseDbType(req.query.dbType);
  logReq('GET', '/api/databases', `dbType=${dbType}`);
  try {
    const result = await db.listDatabases(dbType);
    logOk(`Returned ${result.databases.length} database(s)`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/databases failed');
  }
});

app.get('/api/tables', async (req, res) => {
  const { db: dbName, includeViews } = req.query;
  const dbType = parseDbType(req.query.dbType);
  const withViews = includeViews === 'true' || includeViews === '1';
  logReq('GET', '/api/tables', `dbType=${dbType} db=${dbName} includeViews=${withViews}`);
  if (!dbName) {
    logWarn('Missing db parameter');
    return res.status(400).json({ error: 'Missing db parameter' });
  }
  try {
    const result = await db.listTables(dbType, dbName, withViews);
    logOk(`Returned ${result.tables.length} table(s) from [${dbName}]`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, `/api/tables failed (db=${dbName})`);
  }
});

app.get('/api/columns', async (req, res) => {
  const { db: dbName, table, schema } = req.query;
  const dbType = parseDbType(req.query.dbType);
  const schemaName = schema || (dbType.startsWith('postgres') ? 'public' : 'dbo');
  logReq('GET', '/api/columns', `dbType=${dbType} db=${dbName} table=${schemaName}.${table}`);
  if (!dbName || !table) {
    logWarn('Missing db or table parameter');
    return res.status(400).json({ error: 'Missing db or table parameter' });
  }
  try {
    const result = await db.getColumns(dbType, dbName, table, schemaName);
    logOk(`Returned ${result.columns.length} column(s)`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, '/api/columns failed');
  }
});

app.get('/api/schema', async (req, res) => {
  const { db: dbName, includeViews } = req.query;
  const dbType = parseDbType(req.query.dbType);
  const withViews = includeViews === 'true' || includeViews === '1';
  logReq('GET', '/api/schema', `dbType=${dbType} db=${dbName} includeViews=${withViews}`);
  if (!dbName) {
    logWarn('Missing db parameter');
    return res.status(400).json({ error: 'Missing db parameter' });
  }
  try {
    const result = await db.getSchema(dbType, dbName, withViews);
    const relCount = result.relationships ? result.relationships.length : 0;
    logOk(`Full schema: ${result.tables.length} table(s), ${relCount} foreign key(s) from [${dbName}]`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, `/api/schema failed (db=${dbName})`);
  }
});

app.get('/api/relationships', async (req, res) => {
  const { db: dbName } = req.query;
  const dbType = parseDbType(req.query.dbType);
  logReq('GET', '/api/relationships', `dbType=${dbType} db=${dbName}`);
  if (!dbName) {
    logWarn('Missing db parameter');
    return res.status(400).json({ error: 'Missing db parameter' });
  }
  try {
    const relationships = await db.getRelationships(dbType, dbName);
    logOk(`Returned ${relationships.length} foreign key relationship(s) from [${dbName}]`);
    res.json({ db: dbName, relationships });
  } catch (err) {
    sendErr(res, err, `/api/relationships failed (db=${dbName})`);
  }
});

app.get('/api/procedures', async (req, res) => {
  const { db: dbName } = req.query;
  const dbType = parseDbType(req.query.dbType);
  logReq('GET', '/api/procedures', `dbType=${dbType} db=${dbName}`);
  if (!dbName) {
    logWarn('Missing db parameter');
    return res.status(400).json({ error: 'Missing db parameter' });
  }
  try {
    const result = await db.listProcedures(dbType, dbName);
    logOk(`Returned ${result.procedures.length} procedure(s) from [${dbName}]`);
    res.json(result);
  } catch (err) {
    sendErr(res, err, `/api/procedures failed (db=${dbName})`);
  }
});

app.get('/api/procedure_definition', async (req, res) => {
  const { db: dbName, schema, name } = req.query;
  const dbType = parseDbType(req.query.dbType);
  logReq('GET', '/api/procedure_definition', `dbType=${dbType} db=${dbName} schema=${schema} name=${name}`);
  if (!dbName || !schema || !name) {
    logWarn('Missing db, schema, or name parameter');
    return res.status(400).json({ error: 'Missing db, schema, or name parameter' });
  }
  try {
    const definition = await db.getProcedure(dbType, dbName, schema, name);
    if (definition === null) {
      logWarn(`Procedure ${schema}.${name} not found in [${dbName}]`);
      return res.status(404).json({ error: 'Procedure not found' });
    }
    logOk(`Returned definition for [${dbName}].[${schema}].[${name}]`);
    res.json({ definition });
  } catch (err) {
    sendErr(res, err, '/api/procedure_definition failed');
  }
});

app.get('/api/dbml', async (req, res) => {
  const { db: dbName, includeViews } = req.query;
  const dbType = parseDbType(req.query.dbType);
  const withViews = includeViews === 'true' || includeViews === '1';
  logReq('GET', '/api/dbml', `dbType=${dbType} db=${dbName} includeViews=${withViews}`);
  if (!dbName) {
    logWarn('Missing db parameter');
    return res.status(400).json({ error: 'Missing db parameter' });
  }
  try {
    const dbml = await db.getDbml(dbType, dbName, withViews);
    logOk(`DBML export from [${dbName}]`);
    res.type('text/plain').send(dbml);
  } catch (err) {
    sendErr(res, err, `/api/dbml failed (db=${dbName})`);
  }
});

const PORT = parseInt(process.env.APP_PORT, 10) || 3000;
const BIND = process.env.APP_BIND || '0.0.0.0';

const server = app.listen(PORT, BIND, () => {
  const types = db.getAvailableDbTypes();
  console.log('');
  console.log(`  ${c.bold}${c.cyan}DB Explorer${c.reset}  ${c.green}▶ http://${BIND}:${PORT}${c.reset}`);
  console.log(`  ${c.gray}DB Types:${c.reset} ${types.join(', ') || 'none configured'}`);
  console.log(`  ${c.gray}Auth    :${c.reset} ${APP_API_KEY ? 'API key required' : 'open (set APP_API_KEY to enable)'}`);
  if (types.includes('mssql')) {
    console.log(`  ${c.gray}MSSQL  :${c.reset} ${process.env.HOST}:${process.env.PORT || 1433} as ${process.env.DB_USER}`);
  }
  const pgRegistry = db.getPgConnectionRegistry();
  for (const [key, conn] of Object.entries(pgRegistry)) {
    const label = key === 'postgres' ? 'PG' : `PG (${key.slice('postgres:'.length)})`;
    try {
      const u = new URL(conn.url);
      console.log(`  ${c.gray}${label.padEnd(7)}:${c.reset} ${u.host}/${u.pathname.slice(1)} as ${u.username}`);
    } catch { console.log(`  ${c.gray}${label.padEnd(7)}:${c.reset} configured`); }
  }
  console.log('');
  logInfo('Waiting for requests…');
  console.log('');
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logInfo(`${signal} received, shutting down…`);
  server.close(async () => {
    try {
      await db.closeAllPools();
    } catch (err) {
      logError(`Error closing pools — ${fmtErr(err)}`);
    }
    process.exit(0);
  });
  setTimeout(() => {
    logError('Shutdown timed out, exiting');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
