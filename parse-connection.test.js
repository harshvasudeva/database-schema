const { describe, expect, test } = require('bun:test');
const { parseConnectionString, parseConnectionInput } = require('./parse-connection');

describe('parseConnectionString', () => {
  test('parses postgres URI', () => {
    const c = parseConnectionString('postgresql://alice:s3cret@db.internal:5433/analytics?sslmode=require');
    expect(c.type).toBe('postgres');
    expect(c.host).toBe('db.internal');
    expect(c.port).toBe(5433);
    expect(c.user).toBe('alice');
    expect(c.password).toBe('s3cret');
    expect(c.database).toBe('analytics');
    expect(c.ssl).toBe(true);
  });

  test('parses mssql URI', () => {
    const c = parseConnectionString('mssql://sa:p%40ss@10.0.0.8:1433/mydb');
    expect(c.type).toBe('mssql');
    expect(c.host).toBe('10.0.0.8');
    expect(c.port).toBe(1433);
    expect(c.user).toBe('sa');
    expect(c.password).toBe('p@ss');
    expect(c.database).toBe('mydb');
  });

  test('parses URI with encoded slash in password', () => {
    const c = parseConnectionString('postgresql://u:a%2Fb@host:5432/db');
    expect(c.password).toBe('a/b');
  });

  test('parses ADO.NET string', () => {
    const c = parseConnectionString('Server=sql01,1433;Database=app;User Id=sa;Password=x;TrustServerCertificate=True');
    expect(c.type).toBe('mssql');
    expect(c.host).toBe('sql01');
    expect(c.port).toBe(1433);
    expect(c.database).toBe('app');
    expect(c.user).toBe('sa');
    expect(c.password).toBe('x');
  });
});

describe('parseConnectionInput', () => {
  test('requires a name', () => {
    expect(() => parseConnectionInput({ type: 'postgres', host: 'h', user: 'u' })).toThrow();
  });

  test('accepts fields', () => {
    const c = parseConnectionInput({ name: 'pg1', type: 'postgres', host: 'h', user: 'u', password: 'p', database: 'd' });
    expect(c.name).toBe('pg1');
    expect(c.port).toBe(5432);
  });
});
