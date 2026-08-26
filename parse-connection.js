const MAX_NAME = 80;

function normalizeType(type) {
  const t = String(type || '').toLowerCase().trim();
  if (t === 'mssql' || t === 'sqlserver' || t === 'sql' || t === 'microsoft sql server') return 'mssql';
  if (t === 'pg' || t === 'postgres' || t === 'postgresql') return 'postgres';
  return '';
}

function inferTypeFromString(raw) {
  const s = String(raw || '').trim();
  if (/^(postgres(ql)?):\/\//i.test(s)) return 'postgres';
  if (/^(mssql|sqlserver):\/\//i.test(s)) return 'mssql';
  if (/Initial Catalog\s*=/i.test(s) || /User Id\s*=/i.test(s) || /TrustServerCertificate\s*=/i.test(s)) {
    return 'mssql';
  }
  if (/sslmode\s*=/i.test(s) && /host\s*=/i.test(s)) return 'postgres';
  return '';
}

function decodePwd(value) {
  if (value == null) return '';
  try { return decodeURIComponent(String(value)); } catch { return String(value); }
}

function parseUri(raw) {
  let s = raw.trim();
  s = s.replace(/^sqlserver:\/\//i, 'mssql://');
  const m = s.match(/^([a-z]+):\/\/(?:([^@/?#]*)@)?([^/?#:]+)(?::(\d+))?(\/[^?#]*)?(\?[^#]*)?/i);
  if (!m) {
    throw Object.assign(new Error('Could not parse connection URI'), { status: 400, name: 'ValidationError' });
  }
  const protocol = m[1].toLowerCase();
  const type = protocol === 'mssql' ? 'mssql' : 'postgres';
  const userinfo = m[2] || '';
  const colon = userinfo.indexOf(':');
  const user = colon >= 0 ? userinfo.slice(0, colon) : userinfo;
  const password = colon >= 0 ? userinfo.slice(colon + 1) : '';
  const host = m[3];
  const port = m[4] ? parseInt(m[4], 10) : (type === 'mssql' ? 1433 : 5432);
  const database = decodeURIComponent((m[5] || '/').replace(/^\//, '')) || '';
  const params = new URLSearchParams((m[6] || '').replace(/^\?/, ''));
  const sslMode = (params.get('sslmode') || params.get('ssl') || '').toLowerCase();
  const encrypt = params.get('encrypt');
  const trust = params.get('trustServerCertificate') || params.get('trustservercertificate');

  return {
    type,
    host,
    port,
    user: decodePwd(user),
    password: decodePwd(password),
    database: database || (type === 'mssql' ? 'master' : 'postgres'),
    ssl: !(sslMode === 'disable' || sslMode === 'false' || sslMode === '0'),
    encrypt: encrypt == null ? true : !['false', 'no', '0'].includes(String(encrypt).toLowerCase()),
    trustServerCertificate: trust == null ? true : !['false', 'no', '0'].includes(String(trust).toLowerCase()),
  };
}

function parseAdoNet(raw) {
  const map = {};
  for (const part of raw.split(';')) {
    const chunk = part.trim();
    if (!chunk) continue;
    const eq = chunk.indexOf('=');
    if (eq < 0) continue;
    const key = chunk.slice(0, eq).trim().toLowerCase();
    map[key] = chunk.slice(eq + 1).trim();
  }
  const server = map.server || map['data source'] || map.address || map.addr || '';
  let host = server;
  let port = 1433;
  const comma = server.lastIndexOf(',');
  if (comma > 0 && /^\d+$/.test(server.slice(comma + 1).trim())) {
    host = server.slice(0, comma).trim();
    port = parseInt(server.slice(comma + 1).trim(), 10);
  } else if (map.port) {
    port = parseInt(map.port, 10) || 1433;
  }
  host = host.replace(/^tcp:/i, '');
  const database = map.database || map['initial catalog'] || 'master';
  const user = map['user id'] || map.uid || map.user || map['user name'] || '';
  const password = map.password || map.pwd || '';
  const encrypt = map.encrypt;
  const trust = map.trustservercertificate;
  return {
    type: 'mssql',
    host,
    port,
    user,
    password,
    database,
    ssl: true,
    encrypt: encrypt == null ? true : !['false', 'no', '0'].includes(String(encrypt).toLowerCase()),
    trustServerCertificate: trust == null ? true : !['false', 'no', '0'].includes(String(trust).toLowerCase()),
  };
}

function parseLibpq(raw) {
  const map = {};
  for (const part of raw.trim().split(/\s+/)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    map[part.slice(0, eq).toLowerCase()] = part.slice(eq + 1);
  }
  const sslMode = (map.sslmode || '').toLowerCase();
  return {
    type: 'postgres',
    host: map.host || map.hostaddr || '127.0.0.1',
    port: parseInt(map.port, 10) || 5432,
    user: map.user || '',
    password: map.password || '',
    database: map.dbname || map.database || 'postgres',
    ssl: !(sslMode === 'disable'),
    encrypt: true,
    trustServerCertificate: true,
  };
}

function parseConnectionString(raw, hintedType) {
  const s = String(raw || '').trim();
  if (!s) throw Object.assign(new Error('Connection string is empty'), { status: 400, name: 'ValidationError' });

  if (/^(postgres(ql)?|mssql|sqlserver):\/\//i.test(s)) return parseUri(s);
  if (/[=;]/.test(s) && /(server|data source|initial catalog|user id)\s*=/i.test(s)) return parseAdoNet(s);
  if (/\bhost\s*=/.test(s) && /\b(dbname|user)\s*=/.test(s)) return parseLibpq(s);

  const type = normalizeType(hintedType) || inferTypeFromString(s);
  if (type === 'postgres' && s.includes('://')) return parseUri(s.replace(/^[^:]+:\/\//, 'postgresql://'));
  if (type === 'mssql' && s.includes('://')) return parseUri(s.replace(/^[^:]+:\/\//, 'mssql://'));

  throw Object.assign(new Error('Unrecognized connection string. Use a URI (postgresql:// or mssql://) or a key=value string.'), {
    status: 400,
    name: 'ValidationError',
  });
}

function fromFields(input) {
  const type = normalizeType(input.type) || inferTypeFromString(input.connectionString);
  if (!type) {
    throw Object.assign(new Error('Choose MSSQL or PostgreSQL'), { status: 400, name: 'ValidationError' });
  }
  const host = String(input.host || '').trim();
  if (!host) {
    throw Object.assign(new Error('Host is required'), { status: 400, name: 'ValidationError' });
  }
  return {
    type,
    host,
    port: parseInt(input.port, 10) || (type === 'mssql' ? 1433 : 5432),
    user: String(input.user || '').trim(),
    password: input.password == null ? '' : String(input.password),
    database: String(input.database || '').trim() || (type === 'mssql' ? 'master' : 'postgres'),
    ssl: input.ssl !== false && input.ssl !== 'false',
    encrypt: input.encrypt !== false && input.encrypt !== 'false',
    trustServerCertificate: input.trustServerCertificate !== false && input.trustServerCertificate !== 'false',
  };
}

function parseConnectionInput(input) {
  const name = String(input.name || '').trim();
  if (!name || name.length > MAX_NAME) {
    throw Object.assign(new Error('Name is required (max 80 characters)'), { status: 400, name: 'ValidationError' });
  }

  let parsed;
  if (input.connectionString && String(input.connectionString).trim()) {
    parsed = parseConnectionString(input.connectionString, input.type);
    if (input.password) parsed.password = String(input.password);
    if (input.user && !parsed.user) parsed.user = String(input.user).trim();
    if (input.database && input.database !== parsed.database) {
      // explicit database field wins when provided alongside a URI
      if (String(input.database).trim()) parsed.database = String(input.database).trim();
    }
  } else {
    parsed = fromFields(input);
  }

  if (!parsed.host) {
    throw Object.assign(new Error('Could not determine host'), { status: 400, name: 'ValidationError' });
  }
  if (!parsed.user) {
    throw Object.assign(new Error('User is required'), { status: 400, name: 'ValidationError' });
  }

  return {
    name,
    type: parsed.type,
    host: parsed.host,
    port: parsed.port,
    user: parsed.user,
    password: parsed.password,
    database: parsed.database,
    ssl: parsed.ssl !== false,
    encrypt: parsed.encrypt !== false,
    trustServerCertificate: parsed.trustServerCertificate !== false,
  };
}

function publicConnection(conn) {
  if (!conn) return null;
  return {
    id: conn.id,
    name: conn.name,
    type: conn.type,
    host: conn.host,
    port: conn.port,
    user: conn.user,
    database: conn.database,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  };
}

module.exports = {
  MAX_NAME,
  normalizeType,
  parseConnectionString,
  parseConnectionInput,
  publicConnection,
};
