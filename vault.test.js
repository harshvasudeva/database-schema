const { describe, expect, test, beforeEach, afterEach } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

describe('vault', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbx-vault-'));
    process.env.DATA_DIR = dir;
  });
  afterEach(() => {
    delete process.env.DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('setup, lock, unlock, persist connections', async () => {
    delete require.cache[require.resolve('./vault')];
    const { vault } = require('./vault');
    await vault.setup('super-secret-password');
    expect(vault.exists()).toBe(true);
    const saved = vault.add({
      name: 'pg',
      type: 'postgres',
      host: 'h',
      port: 5432,
      user: 'u',
      password: 'hidden-pass',
      database: 'db',
    });
    expect(saved.password).toBeUndefined();
    expect(vault.get(saved.id).password).toBe('hidden-pass');
    vault.lock();
    expect(vault.unlocked).toBe(false);
    await vault.unlock('super-secret-password');
    expect(vault.listPublic().length).toBe(1);
    expect(vault.get(saved.id).password).toBe('hidden-pass');
    await expect(vault.unlock('wrong-password')).rejects.toThrow();
  });

  test('wipe deletes the vault file', async () => {
    delete require.cache[require.resolve('./vault')];
    const { vault } = require('./vault');
    await vault.setup('super-secret-password');
    vault.add({
      name: 'pg', type: 'postgres', host: 'h', port: 5432, user: 'u', password: 'x', database: 'db',
    });
    expect(vault.exists()).toBe(true);
    vault.wipe();
    expect(vault.exists()).toBe(false);
    expect(vault.unlocked).toBe(false);
  });
});
