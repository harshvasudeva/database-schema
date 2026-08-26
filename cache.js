const fs = require('node:fs');
const path = require('node:path');
const { ensureDataDir, dataDir } = require('./paths');

function cacheRoot() {
  return path.join(dataDir(), 'cache');
}

function safeSeg(value) {
  return String(value || '_').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
}

function entryPath(connectionId, dbName, kind) {
  return path.join(cacheRoot(), safeSeg(connectionId), safeSeg(dbName || '_'), `${safeSeg(kind)}.json`);
}

function read(connectionId, dbName, kind) {
  const file = entryPath(connectionId, dbName, kind);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function write(connectionId, dbName, kind, data) {
  const file = entryPath(connectionId, dbName, kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const wrapped = {
    cachedAt: new Date().toISOString(),
    connectionId,
    db: dbName || null,
    kind,
    data,
  };
  fs.writeFileSync(file, JSON.stringify(wrapped));
  return wrapped;
}

function rmDir(dir) {
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir, { recursive: true, force: true });
}

function clear(connectionId, dbName) {
  ensureDataDir();
  if (!connectionId) {
    rmDir(cacheRoot());
    fs.mkdirSync(cacheRoot(), { recursive: true });
    return { cleared: 'all' };
  }
  if (!dbName) {
    rmDir(path.join(cacheRoot(), safeSeg(connectionId)));
    return { cleared: 'connection', connectionId };
  }
  rmDir(path.join(cacheRoot(), safeSeg(connectionId), safeSeg(dbName)));
  return { cleared: 'database', connectionId, db: dbName };
}

function stats(connectionId) {
  const root = cacheRoot();
  if (!fs.existsSync(root)) return { entries: 0, bytes: 0 };
  let entries = 0;
  let bytes = 0;
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.endsWith('.json')) {
        entries += 1;
        bytes += st.size;
      }
    }
  };
  walk(connectionId ? path.join(root, safeSeg(connectionId)) : root);
  return { entries, bytes };
}

module.exports = { read, write, clear, stats };
