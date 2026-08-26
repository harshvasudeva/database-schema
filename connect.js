const sql = require('mssql');
const { Pool } = require('pg');

const mssqlPools = new Map();
const mssqlConnecting = new Map();
const pgPools = new Map();
const pgConnecting = new Map();

function connType(conn) {
  if (!conn || !conn.type) {
    const err = new Error('Invalid connection');
    err.status = 400;
    err.name = 'ValidationError';
    throw err;
  }
  return conn.type === 'mssql' ? 'mssql' : 'postgres';
}

function poolKey(conn, database) {
  return `${conn.id}::${conn.type}::${database || conn.database || 'default'}`;
}

function getMssqlConfig(conn, database) {
  return {
    server: conn.host,
    port: parseInt(conn.port, 10) || 1433,
    user: conn.user,
    password: conn.password,
    database: database || conn.database || 'master',
    pool: { min: 0, max: 4, idleTimeoutMillis: 30000 },
    options: {
      encrypt: conn.encrypt !== false,
      trustServerCertificate: conn.trustServerCertificate !== false,
      connectTimeout: 15000,
      requestTimeout: 20000,
    },
  };
}

function getPgPoolConfig(conn, database) {
  return {
    host: conn.host,
    port: parseInt(conn.port, 10) || 5432,
    user: conn.user,
    password: conn.password || '',
    database: database || conn.database || 'postgres',
    connectionTimeoutMillis: 15000,
    ssl: conn.ssl === false ? false : { rejectUnauthorized: false },
    max: 4,
    idleTimeoutMillis: 30000,
  };
}

async function getMssqlPool(conn, database) {
  const dbName = database || conn.database || 'master';
  const key = poolKey(conn, dbName);
  const existing = mssqlPools.get(key);
  if (existing && existing.connected) return existing;
  if (mssqlConnecting.has(key)) return mssqlConnecting.get(key);

  const pending = (async () => {
    if (existing) {
      mssqlPools.delete(key);
      try { await existing.close(); } catch { /* ignore */ }
    }
    const pool = new sql.ConnectionPool(getMssqlConfig(conn, dbName));
    pool.on('error', (err) => {
      console.error(`MSSQL pool [${conn.name}/${dbName}] error: ${err.message}`);
      mssqlPools.delete(key);
    });
    await pool.connect();
    mssqlPools.set(key, pool);
    return pool;
  })();

  mssqlConnecting.set(key, pending);
  try {
    return await pending;
  } finally {
    mssqlConnecting.delete(key);
  }
}

async function getPgPool(conn, database) {
  const dbName = database || conn.database || 'postgres';
  const key = poolKey(conn, dbName);
  const existing = pgPools.get(key);
  if (existing) return existing;
  if (pgConnecting.has(key)) return pgConnecting.get(key);

  const pending = (async () => {
    const pool = new Pool(getPgPoolConfig(conn, dbName));
    pool.on('error', (err) => {
      console.error(`PG pool [${conn.name}/${dbName}] error: ${err.message}`);
      pgPools.delete(key);
    });
    pgPools.set(key, pool);
    return pool;
  })();

  pgConnecting.set(key, pending);
  try {
    return await pending;
  } finally {
    pgConnecting.delete(key);
  }
}

async function mssqlQuery(conn, database, queryFn) {
  const pool = await getMssqlPool(conn, database);
  return queryFn(pool);
}

async function pgQuery(conn, database, queryFn) {
  const pool = await getPgPool(conn, database);
  const client = await pool.connect();
  try {
    return await queryFn(client);
  } finally {
    client.release();
  }
}

async function testConnection(conn) {
  if (connType(conn) === 'mssql') {
    const pool = new sql.ConnectionPool(getMssqlConfig(conn, conn.database || 'master'));
    try {
      await pool.connect();
      await pool.request().query('SELECT 1 AS ok');
      return { ok: true, type: 'mssql' };
    } finally {
      try { await pool.close(); } catch { /* ignore */ }
    }
  }
  const pool = new Pool(getPgPoolConfig(conn, conn.database || 'postgres'));
  try {
    await pool.query('SELECT 1 AS ok');
    return { ok: true, type: 'postgres' };
  } finally {
    try { await pool.end(); } catch { /* ignore */ }
  }
}

async function closePoolsFor(connectionId) {
  const prefix = `${connectionId}::`;
  const closers = [];
  for (const [key, pool] of mssqlPools) {
    if (!key.startsWith(prefix)) continue;
    mssqlPools.delete(key);
    closers.push(pool.close().catch(() => {}));
  }
  for (const [key, pool] of pgPools) {
    if (!key.startsWith(prefix)) continue;
    pgPools.delete(key);
    closers.push(pool.end().catch(() => {}));
  }
  await Promise.all(closers);
}

async function closeAllPools() {
  const closers = [];
  for (const [key, pool] of mssqlPools) {
    mssqlPools.delete(key);
    closers.push(pool.close().catch(() => {}));
  }
  for (const [key, pool] of pgPools) {
    pgPools.delete(key);
    closers.push(pool.end().catch(() => {}));
  }
  await Promise.all(closers);
}

module.exports = {
  sql,
  connType,
  mssqlQuery,
  pgQuery,
  testConnection,
  closePoolsFor,
  closeAllPools,
};
