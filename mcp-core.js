const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const db = require('./db');
const { vault } = require('./vault');

async function ensureVault() {
  if (vault.unlocked) return;
  const pw = process.env.VAULT_PASSWORD;
  if (!pw) throw new Error('Vault is locked. Unlock in the web UI or set VAULT_PASSWORD.');
  if (!vault.exists()) throw new Error('No vault yet. Open the web UI and create a master password first.');
  await vault.unlock(pw);
}

function connOrThrow(id) {
  const conn = vault.get(id);
  if (!conn) throw new Error('Connection not found. Call list_connections.');
  return conn;
}

function createMcpServer() {
  const server = new Server({
    name: 'db-explorer-mcp',
    version: '3.0.0'
  }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'list_connections',
        description: 'List saved database connections (no secrets).',
        inputSchema: { type: 'object', properties: {} }
      },
      {
        name: 'list_databases',
        description: 'List databases on a saved connection.',
        inputSchema: {
          type: 'object',
          properties: { connectionId: { type: 'string' } },
          required: ['connectionId']
        }
      },
      {
        name: 'list_tables',
        description: 'List tables in a database.',
        inputSchema: {
          type: 'object',
          properties: {
            connectionId: { type: 'string' },
            db: { type: 'string' },
            includeViews: { type: 'boolean' }
          },
          required: ['connectionId', 'db']
        }
      },
      {
        name: 'list_procedures',
        description: 'List stored procedures or functions.',
        inputSchema: {
          type: 'object',
          properties: { connectionId: { type: 'string' }, db: { type: 'string' } },
          required: ['connectionId', 'db']
        }
      },
      {
        name: 'get_procedure',
        description: 'Get procedure SQL source.',
        inputSchema: {
          type: 'object',
          properties: {
            connectionId: { type: 'string' },
            db: { type: 'string' },
            schema: { type: 'string' },
            name: { type: 'string' }
          },
          required: ['connectionId', 'db', 'schema', 'name']
        }
      },
      {
        name: 'get_schema',
        description: 'Full schema dump for a database.',
        inputSchema: {
          type: 'object',
          properties: {
            connectionId: { type: 'string' },
            db: { type: 'string' },
            includeViews: { type: 'boolean' }
          },
          required: ['connectionId', 'db']
        }
      }
    ]
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
      await ensureVault();
      if (name === 'list_connections') {
        return { content: [{ type: 'text', text: JSON.stringify({ connections: vault.listPublic() }, null, 2) }] };
      }
      const conn = args.connectionId ? connOrThrow(args.connectionId) : null;
      if (name === 'list_databases') {
        const result = await db.listDatabases(conn);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      if (name === 'list_tables') {
        const result = await db.listTables(conn, args.db, args.includeViews);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      if (name === 'list_procedures') {
        const result = await db.listProcedures(conn, args.db);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      if (name === 'get_procedure') {
        const definition = await db.getProcedure(conn, args.db, args.schema, args.name);
        if (definition == null) {
          return { content: [{ type: 'text', text: JSON.stringify({ error: 'Not found' }) }], isError: true };
        }
        return { content: [{ type: 'text', text: definition }] };
      }
      if (name === 'get_schema') {
        const result = await db.getSchema(conn, args.db, args.includeViews);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      }
      throw new Error(`Tool not found: ${name}`);
    } catch (error) {
      return { content: [{ type: 'text', text: `Error handling tool ${name}: ${error.message}` }], isError: true };
    }
  });

  return server;
}

module.exports = { createMcpServer };
