require('dotenv').config();
const sql = require('mssql');
const { Pool } = require('pg');

// ── MSSQL helpers ──────────────────────────────────────────────────────────

function getMssqlConfig(database = 'master') {
  return {
    server:   process.env.HOST,
    port:     parseInt(process.env.PORT) || 1433,
    user:     process.env.DB_USER,
    password: process.env.PASS,
    database,
    pool: { min: 0, max: 5, idleTimeoutMillis: 30000 },
    options: {
      encrypt:                true,
      trustServerCertificate: true,
      connectTimeout:         15000,
      requestTimeout:         15000,
    },
  };
}

const mssqlPools = new Map();
const mssqlConnecting = new Map();

async function getMssqlPool(database) {
  const key = database || 'master';
  const existing = mssqlPools.get(key);
  if (existing && existing.connected) return existing;
  if (mssqlConnecting.has(key)) return mssqlConnecting.get(key);

  const pending = (async () => {
    if (existing) {
      mssqlPools.delete(key);
      try { await existing.close(); } catch { /* ignore */ }
    }
    const pool = new sql.ConnectionPool(getMssqlConfig(key));
    pool.on('error', (err) => {
      console.error(`MSSQL pool [${key}] error: ${err.message}`);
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

async function mssqlQuery(database, queryFn) {
  const pool = await getMssqlPool(database);
  return queryFn(pool);
}

// ── PostgreSQL helpers ────────────────────────────────────────────────────
// Multiple Postgres connections are supported: the default one from
// POSTGRES_URL/POSTGRES_PASSWORD (registered as "postgres"), plus any
// additional named connections from POSTGRES_CONNECTIONS, a JSON object like:
//   POSTGRES_CONNECTIONS={"test":{"url":"postgresql://user@host:5432/db","password":"..."}}
// Named connections are addressed as "postgres:<name>" (e.g. "postgres:test").

function unquote(val) {
  return (val || '').replace(/^["']|["']$/g, '');
}

function parseNamedPgConnections() {
  const raw = unquote(process.env.POSTGRES_CONNECTIONS).trim();
  if (!raw) return {};
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (err) {
    console.error(`Invalid POSTGRES_CONNECTIONS JSON: ${err.message}`);
    return {};
  }
  const registry = {};
  for (const [name, cfg] of Object.entries(obj)) {
    const url = unquote(cfg && cfg.url);
    if (!url) continue;
    registry[`postgres:${name}`] = { url, password: unquote(cfg.password) };
  }
  return registry;
}

function getPgConnectionRegistry() {
  const registry = {};
  const defaultUrl = unquote(process.env.POSTGRES_URL);
  if (defaultUrl) {
    registry.postgres = { url: defaultUrl, password: unquote(process.env.POSTGRES_PASSWORD) };
  }
  Object.assign(registry, parseNamedPgConnections());
  return registry;
}

function getPgConfig(connKey, database) {
  const registry = getPgConnectionRegistry();
  const conn = registry[connKey || 'postgres'];
  if (!conn) return null;

  const parsed = new URL(conn.url);
  if (conn.password) parsed.password = conn.password;
  if (database) parsed.pathname = `/${database}`;

  return { connectionString: parsed.toString(), connectionTimeoutMillis: 15000, ssl: { rejectUnauthorized: false } };
}

function getPgDefaultDb(connKey) {
  const registry = getPgConnectionRegistry();
  const conn = registry[connKey || 'postgres'];
  if (!conn) return null;
  const parsed = new URL(conn.url);
  return parsed.pathname.slice(1) || 'postgres';
}

const pgPools = new Map();
const pgConnecting = new Map();

async function getPgPool(connKey, database) {
  const dbName = database || getPgDefaultDb(connKey);
  const key = `${connKey || 'postgres'}::${dbName}`;
  const existing = pgPools.get(key);
  if (existing) return existing;
  if (pgConnecting.has(key)) return pgConnecting.get(key);

  const pending = (async () => {
    const config = getPgConfig(connKey, dbName);
    if (!config) throw new Error(`Postgres connection "${connKey}" is not configured`);
    const pool = new Pool({
      ...config,
      max: 5,
      idleTimeoutMillis: 30000,
    });
    pool.on('error', (err) => {
      console.error(`PG pool [${key}] error: ${err.message}`);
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

async function pgQuery(connKey, database, queryFn) {
  const pool = await getPgPool(connKey, database);
  const client = await pool.connect();
  try {
    return await queryFn(client);
  } finally {
    client.release();
  }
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

// ── Available DB types ────────────────────────────────────────────────────

function getAvailableDbTypes() {
  const types = [];
  if (process.env.HOST && process.env.DB_USER) types.push('mssql');
  types.push(...Object.keys(getPgConnectionRegistry()));
  return types;
}

function getDefaultDbType() {
  const types = getAvailableDbTypes();
  return types[0] || 'mssql';
}

function normalizeDbType(dbType) {
  if (!dbType) return getDefaultDbType();
  const t = dbType.toLowerCase();
  if (t === 'mssql') return 'mssql';
  if (t === 'pg' || t === 'postgres' || t === 'postgresql') return 'postgres';
  if (t.startsWith('postgres:') || t.startsWith('pg:')) {
    const name = t.slice(t.indexOf(':') + 1);
    const key = `postgres:${name}`;
    if (getPgConnectionRegistry()[key]) return key;
  }
  return 'mssql';
}

const IDENT_MAX = 128;

function isValidIdent(name) {
  if (typeof name !== 'string') return false;
  if (name.length === 0 || name.length > IDENT_MAX) return false;
  if (/[\x00-\x1f\x7f]/.test(name)) return false;
  return true;
}

function assertIdent(name, label) {
  if (!isValidIdent(name)) {
    const err = new Error(`Invalid ${label}`);
    err.status = 400;
    err.name = 'ValidationError';
    throw err;
  }
  return name;
}

// ── list_databases ─────────────────────────────────────────────────────────

async function listDatabases(dbType) {
  const type = normalizeDbType(dbType);

  if (type === 'mssql') {
    return mssqlQuery('master', async (pool) => {
      const result = await pool.request().query(
        `SELECT name FROM sys.databases WHERE state_desc = 'ONLINE' ORDER BY name`
      );
      return { databases: result.recordset.map(r => r.name) };
    });
  }

  if (type.startsWith('postgres')) {
    return pgQuery(type, null, async (client) => {
      const result = await client.query(
        `SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname`
      );
      return { databases: result.rows.map(r => r.datname) };
    });
  }
}

// ── list_tables ───────────────────────────────────────────────────────────

async function listTables(dbType, db, includeViews) {
  assertIdent(db, 'database name');
  const type = normalizeDbType(dbType);
  const withViews = !!includeViews;

  if (type === 'mssql') {
    return mssqlQuery(db, async (pool) => {
      const typeFilter = withViews
        ? `TABLE_TYPE IN ('BASE TABLE', 'VIEW')`
        : `TABLE_TYPE = 'BASE TABLE'`;
      const result = await pool.request().query(
        `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
         FROM INFORMATION_SCHEMA.TABLES
         WHERE ${typeFilter}
         ORDER BY TABLE_SCHEMA, TABLE_NAME`
      );
      const tables = result.recordset.map(r => ({
        schema:   r.TABLE_SCHEMA,
        table:    r.TABLE_NAME,
        type:     r.TABLE_TYPE,
        fullName: `${r.TABLE_SCHEMA}.${r.TABLE_NAME}`,
      }));
      return { tables };
    });
  }

  if (type.startsWith('postgres')) {
    return pgQuery(type, db, async (client) => {
      const typeFilter = withViews
        ? `table_type IN ('BASE TABLE', 'VIEW')`
        : `table_type = 'BASE TABLE'`;
      const result = await client.query(
        `SELECT table_schema, table_name, table_type
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
           AND ${typeFilter}
         ORDER BY table_schema, table_name`
      );
      const tables = result.rows.map(r => ({
        schema:   r.table_schema,
        table:    r.table_name,
        type:     r.table_type === 'BASE TABLE' ? 'BASE TABLE' : 'VIEW',
        fullName: `${r.table_schema}.${r.table_name}`,
      }));
      return { tables };
    });
  }
}

// ── get_columns ────────────────────────────────────────────────────────────

async function getColumns(dbType, db, table, schema) {
  assertIdent(db, 'database name');
  assertIdent(table, 'table name');
  const type = normalizeDbType(dbType);
  const schemaName = schema || (type === 'mssql' ? 'dbo' : 'public');
  assertIdent(schemaName, 'schema name');

  if (type === 'mssql') {
    return mssqlQuery(db, async (pool) => {
      const result = await pool.request()
        .input('tableName',  sql.NVarChar, table)
        .input('schemaName', sql.NVarChar, schemaName)
        .query(`
          SELECT
            c.COLUMN_NAME,
            c.DATA_TYPE,
            c.CHARACTER_MAXIMUM_LENGTH,
            c.IS_NULLABLE,
            c.COLUMN_DEFAULT,
            c.ORDINAL_POSITION,
            CASE WHEN kcu.COLUMN_NAME IS NOT NULL THEN 'YES' ELSE 'NO' END AS IS_PRIMARY_KEY
          FROM INFORMATION_SCHEMA.COLUMNS c
          LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
            ON c.TABLE_NAME  = kcu.TABLE_NAME
            AND c.COLUMN_NAME = kcu.COLUMN_NAME
            AND c.TABLE_SCHEMA = kcu.TABLE_SCHEMA
            AND EXISTS (
              SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
              WHERE tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
                AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
            )
          WHERE c.TABLE_NAME = @tableName AND c.TABLE_SCHEMA = @schemaName
          ORDER BY c.ORDINAL_POSITION
        `);
      return { columns: result.recordset };
    });
  }

  if (type.startsWith('postgres')) {
    return pgQuery(type, db, async (client) => {
      const result = await client.query(
        `SELECT
          c.column_name AS "COLUMN_NAME",
          c.data_type AS "DATA_TYPE",
          c.character_maximum_length AS "CHARACTER_MAXIMUM_LENGTH",
          c.is_nullable AS "IS_NULLABLE",
          c.column_default AS "COLUMN_DEFAULT",
          c.ordinal_position AS "ORDINAL_POSITION",
          CASE WHEN kcu.column_name IS NOT NULL THEN 'YES' ELSE 'NO' END AS "IS_PRIMARY_KEY"
        FROM information_schema.columns c
        LEFT JOIN information_schema.key_column_usage kcu
          ON c.table_name = kcu.table_name
          AND c.column_name = kcu.column_name
          AND c.table_schema = kcu.table_schema
          AND EXISTS (
            SELECT 1 FROM information_schema.table_constraints tc
            WHERE tc.constraint_name = kcu.constraint_name
              AND tc.constraint_type = 'PRIMARY KEY'
          )
        WHERE c.table_name = $1 AND c.table_schema = $2
        ORDER BY c.ordinal_position`,
        [table, schemaName]
      );
      return { columns: result.rows };
    });
  }
}

// ── get_schema ────────────────────────────────────────────────────────────

async function getSchema(dbType, db, includeViews) {
  assertIdent(db, 'database name');
  const type = normalizeDbType(dbType);
  const withViews = !!includeViews;

  let tables = [];
  if (type === 'mssql') {
    tables = await mssqlQuery(db, async (pool) => {
      const typeFilter = withViews
        ? `t.TABLE_TYPE IN ('BASE TABLE', 'VIEW')`
        : `t.TABLE_TYPE = 'BASE TABLE'`;
      const result = await pool.request().query(`
        SELECT
          c.TABLE_SCHEMA, c.TABLE_NAME, t.TABLE_TYPE, c.ORDINAL_POSITION,
          c.COLUMN_NAME, c.DATA_TYPE, c.CHARACTER_MAXIMUM_LENGTH,
          c.NUMERIC_PRECISION, c.NUMERIC_SCALE, c.IS_NULLABLE, c.COLUMN_DEFAULT,
          CASE WHEN kcu.COLUMN_NAME IS NOT NULL THEN 'YES' ELSE 'NO' END AS IS_PRIMARY_KEY
        FROM INFORMATION_SCHEMA.COLUMNS c
        INNER JOIN INFORMATION_SCHEMA.TABLES t
          ON c.TABLE_NAME = t.TABLE_NAME AND c.TABLE_SCHEMA = t.TABLE_SCHEMA
        LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
          ON  c.TABLE_NAME   = kcu.TABLE_NAME
          AND c.COLUMN_NAME  = kcu.COLUMN_NAME
          AND c.TABLE_SCHEMA = kcu.TABLE_SCHEMA
          AND EXISTS (
            SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
            WHERE tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
              AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
          )
        WHERE c.TABLE_CATALOG = DB_NAME() AND ${typeFilter}
        ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION
      `);

      const tablesMap = {};
      for (const row of result.recordset) {
        const key = `${row.TABLE_SCHEMA}.${row.TABLE_NAME}`;
        if (!tablesMap[key]) {
          tablesMap[key] = { schema: row.TABLE_SCHEMA, table: row.TABLE_NAME, type: row.TABLE_TYPE, columns: [] };
        }
        tablesMap[key].columns.push({
          name: row.COLUMN_NAME, type: row.DATA_TYPE,
          maxLen: row.CHARACTER_MAXIMUM_LENGTH, precision: row.NUMERIC_PRECISION,
          scale: row.NUMERIC_SCALE, nullable: row.IS_NULLABLE, default: row.COLUMN_DEFAULT,
          primaryKey: row.IS_PRIMARY_KEY, ordinal: row.ORDINAL_POSITION,
        });
      }
      return Object.values(tablesMap);
    });
  } else if (type.startsWith('postgres')) {
    tables = await pgQuery(type, db, async (client) => {
      const typeFilter = withViews
        ? `t.table_type IN ('BASE TABLE', 'VIEW')`
        : `t.table_type = 'BASE TABLE'`;
      const result = await client.query(`
        SELECT
          c.table_schema, c.table_name, t.table_type, c.ordinal_position,
          c.column_name, c.data_type, c.character_maximum_length,
          c.numeric_precision, c.numeric_scale, c.is_nullable, c.column_default,
          CASE WHEN kcu.column_name IS NOT NULL THEN 'YES' ELSE 'NO' END AS is_primary_key
        FROM information_schema.columns c
        INNER JOIN information_schema.tables t
          ON c.table_name = t.table_name AND c.table_schema = t.table_schema
        LEFT JOIN information_schema.key_column_usage kcu
          ON  c.table_name   = kcu.table_name
          AND c.column_name  = kcu.column_name
          AND c.table_schema = kcu.table_schema
          AND EXISTS (
            SELECT 1 FROM information_schema.table_constraints tc
            WHERE tc.constraint_name = kcu.constraint_name
              AND tc.constraint_type = 'PRIMARY KEY'
          )
        WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
          AND ${typeFilter}
        ORDER BY c.table_schema, c.table_name, c.ordinal_position
      `);

      const tablesMap = {};
      for (const row of result.rows) {
        const key = `${row.table_schema}.${row.table_name}`;
        if (!tablesMap[key]) {
          tablesMap[key] = { schema: row.table_schema, table: row.table_name, type: row.table_type === 'BASE TABLE' ? 'BASE TABLE' : 'VIEW', columns: [] };
        }
        tablesMap[key].columns.push({
          name: row.column_name, type: row.data_type,
          maxLen: row.character_maximum_length, precision: row.numeric_precision,
          scale: row.numeric_scale, nullable: row.is_nullable, default: row.column_default,
          primaryKey: row.is_primary_key, ordinal: row.ordinal_position,
        });
      }
      return Object.values(tablesMap);
    });
  }

  let relationships = [];
  try {
    relationships = await getRelationships(type, db);
  } catch (err) {
    console.error(`Failed to fetch relationships for [${db}]:`, err.message);
  }

  // Enrich columns with FK information
  const relMap = {};
  for (const rel of relationships) {
    const k = `${rel.fromSchema}.${rel.fromTable}.${rel.fromColumn}`;
    if (!relMap[k]) relMap[k] = [];
    relMap[k].push({
      schema: rel.toSchema,
      table: rel.toTable,
      column: rel.toColumn,
      name: rel.name,
    });
  }

  for (const t of tables) {
    for (const col of t.columns) {
      const k = `${t.schema}.${t.table}.${col.name}`;
      if (relMap[k] && relMap[k].length > 0) {
        col.primaryKey = col.primaryKey || 'NO';
        col.isForeignKey = 'YES';
        col.foreignKey = relMap[k][0];
        col.foreignKeys = relMap[k];
      } else {
        col.isForeignKey = 'NO';
      }
    }
  }

  return { db, tables, relationships };
}

// ── list_procedures ───────────────────────────────────────────────────────

async function listProcedures(dbType, db) {
  assertIdent(db, 'database name');
  const type = normalizeDbType(dbType);

  if (type === 'mssql') {
    return mssqlQuery(db, async (pool) => {
      const result = await pool.request().query(`
        SELECT
          ROUTINE_SCHEMA, ROUTINE_NAME, DATA_TYPE, CREATED, LAST_ALTERED
        FROM INFORMATION_SCHEMA.ROUTINES
        WHERE ROUTINE_TYPE = 'PROCEDURE'
        ORDER BY ROUTINE_SCHEMA, ROUTINE_NAME
      `);
      return { db, procedures: result.recordset };
    });
  }

  if (type.startsWith('postgres')) {
    return pgQuery(type, db, async (client) => {
      const result = await client.query(`
        SELECT
          n.nspname AS routine_schema,
          p.proname AS routine_name,
          pg_get_function_result(p.oid) AS data_type,
          p.proowner::regrole::text AS owner,
          p.prolang::regprocedure::text AS language
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY n.nspname, p.proname
      `);
      const procedures = result.rows.map(r => ({
        ROUTINE_SCHEMA: r.routine_schema,
        ROUTINE_NAME:  r.routine_name,
        DATA_TYPE:     r.data_type || null,
        CREATED:       null,
        LAST_ALTERED:  null,
      }));
      return { db, procedures };
    });
  }
}

// ── get_procedure ──────────────────────────────────────────────────────────

async function getProcedure(dbType, db, schema, name) {
  assertIdent(db, 'database name');
  assertIdent(schema, 'schema name');
  assertIdent(name, 'procedure name');
  const type = normalizeDbType(dbType);

  if (type === 'mssql') {
    return mssqlQuery(db, async (pool) => {
      const result = await pool.request()
        .input('schemaName', sql.NVarChar, schema)
        .input('procName',  sql.NVarChar, name)
        .query(`
          SELECT definition
          FROM sys.sql_modules m
          INNER JOIN sys.objects o ON m.object_id = o.object_id
          WHERE o.name = @procName AND SCHEMA_NAME(o.schema_id) = @schemaName
        `);
      if (result.recordset.length === 0) return null;
      return result.recordset[0].definition;
    });
  }

  if (type.startsWith('postgres')) {
    return pgQuery(type, db, async (client) => {
      const result = await client.query(
        `SELECT pg_get_functiondef(p.oid) AS definition
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = $1 AND p.proname = $2`,
        [schema, name]
      );
      if (result.rows.length === 0) return null;
      return result.rows[0].definition;
    });
  }
}

// ── get_relationships ───────────────────────────────────────────────────

async function getRelationships(dbType, db) {
  assertIdent(db, 'database name');
  const type = normalizeDbType(dbType);

  if (type === 'mssql') {
    return mssqlQuery(db, async (pool) => {
      const result = await pool.request().query(`
        SELECT
          fk.name AS constraint_name,
          schema_name(fk.schema_id) AS fk_schema,
          OBJECT_NAME(fk.parent_object_id) AS fk_table,
          col.name AS fk_column,
          schema_name(pk.schema_id) AS ref_schema,
          pk.name AS ref_table,
          ref_col.name AS ref_column
        FROM sys.foreign_keys fk
        INNER JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        INNER JOIN sys.tables tfk ON tfk.object_id = fkc.parent_object_id
        INNER JOIN sys.columns col ON col.object_id = fkc.parent_object_id AND col.column_id = fkc.parent_column_id
        INNER JOIN sys.tables pk ON pk.object_id = fkc.referenced_object_id
        INNER JOIN sys.columns ref_col ON ref_col.object_id = fkc.referenced_object_id AND ref_col.column_id = fkc.referenced_column_id
        ORDER BY fk.name, fkc.constraint_column_id
      `);
      return result.recordset.map(row => ({
        name: row.constraint_name,
        fromSchema: row.fk_schema,
        fromTable:  row.fk_table,
        fromColumn: row.fk_column,
        toSchema:   row.ref_schema,
        toTable:    row.ref_table,
        toColumn:   row.ref_column,
      }));
    });
  }

  if (type.startsWith('postgres')) {
    return pgQuery(type, db, async (client) => {
      const result = await client.query(`
        SELECT
          con.conname AS constraint_name,
          src_ns.nspname AS fk_schema,
          src_tbl.relname AS fk_table,
          src_att.attname AS fk_column,
          ref_ns.nspname AS ref_schema,
          ref_tbl.relname AS ref_table,
          ref_att.attname AS ref_column
        FROM pg_constraint con
        JOIN pg_class src_tbl ON con.conrelid = src_tbl.oid
        JOIN pg_namespace src_ns ON src_tbl.relnamespace = src_ns.oid
        JOIN pg_class ref_tbl ON con.confrelid = ref_tbl.oid
        JOIN pg_namespace ref_ns ON ref_tbl.relnamespace = ref_ns.oid
        JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS cols(src_attnum, ref_attnum, ord) ON true
        JOIN pg_attribute src_att ON src_att.attrelid = src_tbl.oid AND src_att.attnum = cols.src_attnum
        JOIN pg_attribute ref_att ON ref_att.attrelid = ref_tbl.oid AND ref_att.attnum = cols.ref_attnum
        WHERE con.contype = 'f'
          AND src_ns.nspname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY con.conname, cols.ord
      `);
      return result.rows.map(row => ({
        name: row.constraint_name,
        fromSchema: row.fk_schema,
        fromTable:  row.fk_table,
        fromColumn: row.fk_column,
        toSchema:   row.ref_schema,
        toTable:    row.ref_table,
        toColumn:   row.ref_column,
      }));
    });
  }
  return [];
}

// ── get_dbml ──────────────────────────────────────────────────────────────

async function getDbml(dbType, db, includeViews) {
  assertIdent(db, 'database name');
  const type = normalizeDbType(dbType);
  const schemaData = await getSchema(type, db, includeViews);
  return generateDBML(schemaData.tables, schemaData.relationships || [], type);
}

function generateDBML(tables, relationships, dbType) {
  const lines = [];
  const defaultSchema = dbType.startsWith('postgres') ? 'public' : 'dbo';

  for (const t of tables) {
    const tableRef = t.schema === defaultSchema
      ? `"${t.table}"`
      : `"${t.schema}"."${t.table}"`;

    if (t.type === 'VIEW') {
      lines.push(`Table ${tableRef} {`);
      lines.push(`  note: 'VIEW'`);
    } else {
      lines.push(`Table ${tableRef} {`);
    }

    for (const col of t.columns) {
      let dbmlType = mapDataType(col.type, col.maxLen, col.precision, col.scale);
      const colRef = `"${col.name}"`;
      let line = `  ${colRef} ${dbmlType}`;
      if (col.primaryKey === 'YES') line += ' [pk]';
      if (col.nullable === 'NO' && col.primaryKey !== 'YES') line += ' [not null]';
      if (col.default) {
        const def = col.default.replace(/^\(/, '').replace(/\)$/, '');
        line += ` [default: ${def}]`;
      }
      lines.push(line);
    }
    lines.push('}');
    lines.push('');
  }

  for (const rel of relationships) {
    const fromRef = rel.fromSchema === defaultSchema
      ? `"${rel.fromTable}"`
      : `"${rel.fromSchema}"."${rel.fromTable}"`;
    const toRef = rel.toSchema === defaultSchema
      ? `"${rel.toTable}"`
      : `"${rel.toSchema}"."${rel.toTable}"`;
    lines.push(`Ref: ${fromRef}."${rel.fromColumn}" > ${toRef}."${rel.toColumn}"`);
  }

  return lines.join('\n');
}

function mapDataType(sqlType, maxLen, precision, scale) {
  if (!sqlType) return 'unknown';
  const type = sqlType.toLowerCase();
  switch (type) {
    case 'char':
    case 'nchar':
      return maxLen === -1 ? `${type}(max)` : `${type}(${maxLen || 1})`;
    case 'varchar':
    case 'nvarchar':
    case 'character varying':
    case 'character':
      return maxLen === -1 ? `varchar(max)` : maxLen ? `varchar(${maxLen})` : 'varchar(255)';
    case 'decimal':
    case 'numeric':
      return precision ? `${type}(${precision}${scale ? `, ${scale}` : ''})` : type;
    case 'float':
    case 'double precision':
      return precision ? `float(${precision})` : type;
    case 'datetime2':
    case 'datetimeoffset':
    case 'time':
    case 'timestamp':
      return precision ? `${type}(${precision})` : type;
    case 'binary':
    case 'varbinary':
      return maxLen === -1 ? `${type}(max)` : maxLen ? `${type}(${maxLen})` : type;
    case 'integer':
    case 'int':
    case 'smallint':
    case 'bigint':
    case 'boolean':
    case 'bool':
    case 'text':
    case 'uuid':
    case 'json':
    case 'jsonb':
    case 'date':
    case 'timestamp without time zone':
    case 'timestamp with time zone':
    case 'timestamptz':
    case 'bytea':
      return type;
    default:
      return type;
  }
}

module.exports = {
  getAvailableDbTypes,
  getDefaultDbType,
  normalizeDbType,
  isValidIdent,
  listDatabases,
  listTables,
  getColumns,
  getSchema,
  listProcedures,
  getProcedure,
  getDbml,
  getRelationships,
  getMssqlConfig,
  getPgConfig,
  getPgDefaultDb,
  getPgConnectionRegistry,
  closeAllPools,
  sql,
};
