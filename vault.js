const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { argon2id } = require('@noble/hashes/argon2.js');
const { ensureDataDir, dataDir } = require('./paths');
const { publicConnection } = require('./parse-connection');

const MAX_CONNECTIONS = 50;
const KDF = { t: 3, m: 19456, p: 1, dkLen: 32 };

function vaultPath() {
  return path.join(dataDir(), 'vault.json');
}

function deriveKey(password, salt) {
  const hash = argon2id(Buffer.from(password, 'utf8'), salt, {
    t: KDF.t,
    m: KDF.m,
    p: KDF.p,
    dkLen: KDF.dkLen,
  });
  return Buffer.from(hash);
}

function encryptPayload(key, obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const pt = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  };
}

function decryptPayload(key, envelope) {
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ct = Buffer.from(envelope.ct, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString('utf8'));
}

class Vault {
  constructor() {
    this.unlocked = false;
    this.key = null;
    this.payload = { connections: [] };
  }

  exists() {
    return fs.existsSync(vaultPath());
  }

  _readFile() {
    try {
      return JSON.parse(fs.readFileSync(vaultPath(), 'utf8'));
    } catch {
      throw Object.assign(
        new Error('Vault file is unreadable. Reset the master password to start over.'),
        { status: 400, name: 'ValidationError' }
      );
    }
  }

  _writeFile(envelope) {
    ensureDataDir();
    const tmp = vaultPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(envelope, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, vaultPath());
    try { fs.chmodSync(vaultPath(), 0o600); } catch { /* ignore */ }
  }

  async setup(password) {
    if (this.exists()) {
      throw Object.assign(new Error('Vault already exists'), { status: 409, name: 'ValidationError' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      throw Object.assign(new Error('Master password must be at least 8 characters'), { status: 400, name: 'ValidationError' });
    }
    const salt = crypto.randomBytes(16);
    const key = deriveKey(password, salt);
    const payload = { connections: [] };
    const enc = encryptPayload(key, payload);
    this._writeFile({
      v: 1,
      kdf: { alg: 'argon2id', salt: salt.toString('base64'), t: KDF.t, m: KDF.m, p: KDF.p },
      ...enc,
    });
    this.key = key;
    this.payload = payload;
    this.unlocked = true;
    return { setup: true, unlocked: true };
  }

  async unlock(password) {
    if (!this.exists()) {
      throw Object.assign(new Error('Vault is not set up'), { status: 404, name: 'ValidationError' });
    }
    if (typeof password !== 'string' || !password) {
      throw Object.assign(new Error('Password required'), { status: 400, name: 'ValidationError' });
    }
    const file = this._readFile();
    const salt = Buffer.from(file.kdf.salt, 'base64');
    const key = deriveKey(password, salt);
    try {
      this.payload = decryptPayload(key, file);
    } catch {
      throw Object.assign(new Error('Incorrect password'), { status: 403, name: 'ValidationError' });
    }
    if (!this.payload.connections) this.payload.connections = [];
    this.key = key;
    this.unlocked = true;
    return { setup: true, unlocked: true };
  }

  lock() {
    this.unlocked = false;
    this.key = null;
    this.payload = { connections: [] };
  }

  wipe() {
    this.lock();
    const file = vaultPath();
    const tmp = file + '.tmp';
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch { /* ignore */ }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    return { setup: false, unlocked: false, wiped: true };
  }

  requireUnlocked() {
    if (!this.unlocked || !this.key) {
      throw Object.assign(new Error('Unlock the vault first'), { status: 401 });
    }
  }

  persist() {
    this.requireUnlocked();
    const file = this._readFile();
    const enc = encryptPayload(this.key, this.payload);
    this._writeFile({ v: file.v || 1, kdf: file.kdf, ...enc });
  }

  listPublic() {
    this.requireUnlocked();
    return this.payload.connections.map(publicConnection);
  }

  get(id) {
    this.requireUnlocked();
    return this.payload.connections.find(c => c.id === id) || null;
  }

  add(fields) {
    this.requireUnlocked();
    if (this.payload.connections.length >= MAX_CONNECTIONS) {
      throw Object.assign(new Error(`Maximum ${MAX_CONNECTIONS} connections`), { status: 400, name: 'ValidationError' });
    }
    const now = new Date().toISOString();
    const conn = {
      id: crypto.randomUUID(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    this.payload.connections.push(conn);
    this.persist();
    return publicConnection(conn);
  }

  update(id, fields) {
    this.requireUnlocked();
    const idx = this.payload.connections.findIndex(c => c.id === id);
    if (idx < 0) return null;
    const prev = this.payload.connections[idx];
    const next = {
      ...prev,
      ...fields,
      id: prev.id,
      createdAt: prev.createdAt,
      updatedAt: new Date().toISOString(),
    };
    if (!fields.password) next.password = prev.password;
    this.payload.connections[idx] = next;
    this.persist();
    return publicConnection(next);
  }

  remove(id) {
    this.requireUnlocked();
    const before = this.payload.connections.length;
    this.payload.connections = this.payload.connections.filter(c => c.id !== id);
    if (this.payload.connections.length === before) return false;
    this.persist();
    return true;
  }
}

const vault = new Vault();

module.exports = { vault, MAX_CONNECTIONS };
