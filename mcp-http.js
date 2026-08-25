#!/usr/bin/env node
require('dotenv').config();
const { randomUUID } = require('node:crypto');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');
const express = require('express');
const db = require('./db');

function createMcpServer() {
  const server = new Server({
    name: "db-explorer-mcp",
    version: "2.0.0"
  }, {
    capabilities: { tools: {} }
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "list_databases",
        description: "Retrieves a list of all accessible databases on the server. Supports both MSSQL and PostgreSQL.",
        inputSchema: {
          type: "object",
          properties: {
            dbType: { type: "string", description: "Database type. One of the available connection keys (see list_databases with no args, or server startup log) — typically 'mssql', 'postgres', or a named connection like 'postgres:test'. Defaults to the first available type." }
          }
        }
      },
      {
        name: "list_tables",
        description: "Retrieves a list of all tables for a specific database. Supports both MSSQL and PostgreSQL.",
        inputSchema: {
          type: "object",
          properties: {
            db: { type: "string", description: "Name of the database" },
            dbType: { type: "string", description: "Database type: 'mssql', 'postgres', or a named Postgres connection like 'postgres:test'" },
            includeViews: { type: "boolean", description: "Set to true to include views in the result" }
          },
          required: ["db"]
        }
      },
      {
        name: "list_procedures",
        description: "Retrieves a list of all stored procedures (MSSQL) or functions (PostgreSQL) in a database.",
        inputSchema: {
          type: "object",
          properties: {
            db: { type: "string", description: "Name of the database" },
            dbType: { type: "string", description: "Database type: 'mssql', 'postgres', or a named Postgres connection like 'postgres:test'" }
          },
          required: ["db"]
        }
      },
      {
        name: "get_procedure",
        description: "Retrieves the raw SQL source code for a specific stored procedure or function.",
        inputSchema: {
          type: "object",
          properties: {
            db: { type: "string", description: "Name of the database" },
            dbType: { type: "string", description: "Database type: 'mssql', 'postgres', or a named Postgres connection like 'postgres:test'" },
            schema: { type: "string", description: "Schema of the procedure (e.g., 'dbo' for MSSQL, 'public' for PostgreSQL)" },
            name: { type: "string", description: "Name of the procedure" }
          },
          required: ["db", "schema", "name"]
        }
      },
      {
        name: "get_schema",
        description: "Retrieves the entirety of a database's tables and columns. Supports both MSSQL and PostgreSQL.",
        inputSchema: {
          type: "object",
          properties: {
            db: { type: "string", description: "Name of the database" },
            dbType: { type: "string", description: "Database type: 'mssql', 'postgres', or a named Postgres connection like 'postgres:test'" },
            includeViews: { type: "boolean", description: "Set to true to include views in the result" }
          },
          required: ["db"]
        }
      }
    ]
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const dbType = db.normalizeDbType(args.dbType);

    try {
      if (name === "list_databases") {
        const result = await db.listDatabases(dbType);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      if (name === "list_tables") {
        const result = await db.listTables(dbType, args.db, args.includeViews);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      if (name === "list_procedures") {
        const result = await db.listProcedures(dbType, args.db);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      if (name === "get_procedure") {
        const definition = await db.getProcedure(dbType, args.db, args.schema, args.name);
        if (definition === null) {
          return { content: [{ type: "text", text: JSON.stringify({ error: `Procedure ${args.schema}.${args.name} not found.` }) }], isError: true };
        }
        return { content: [{ type: "text", text: definition }] };
      }

      if (name === "get_schema") {
        const result = await db.getSchema(dbType, args.db, args.includeViews);
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      }

      throw new Error(`Tool not found: ${name}`);
    } catch (error) {
      return { content: [{ type: "text", text: `Error handling tool ${name}: ${error.message}` }], isError: true };
    }
  });

  return server;
}

const API_KEY = process.env.MCP_API_KEY;
if (!API_KEY) {
  console.error('ERROR: MCP_API_KEY environment variable is required');
  console.error('Set it in .env file: MCP_API_KEY=your-secret-key-here');
  process.exit(1);
}

function authenticateApiKey(req, res, next) {
  const authHeader = req.headers['authorization'] || req.headers['Authorization'];
  if (!authHeader) {
    return res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: Missing Authorization header' },
      id: null
    });
  }
  const providedKey = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (providedKey !== API_KEY) {
    return res.status(403).json({
      jsonrpc: '2.0',
      error: { code: -32002, message: 'Forbidden: Invalid API key' },
      id: null
    });
  }
  next();
}

const app = express();
app.use(express.json());
const transports = {};

app.all('/mcp', authenticateApiKey, async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  let transport;

  if (sessionId && transports[sessionId]) {
    const existing = transports[sessionId];
    if (existing instanceof StreamableHTTPServerTransport) {
      transport = existing;
    } else {
      return res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: Session exists but uses a different transport protocol' },
        id: null
      });
    }
  } else if (!sessionId && req.method === 'POST' && isInitializeRequest(req.body)) {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        console.error(`[streamable-http] Session initialized: ${sid}`);
        transports[sid] = transport;
      }
    });
    transport.onclose = () => {
      const sid = transport.sessionId;
      if (sid && transports[sid]) {
        console.error(`[streamable-http] Session closed: ${sid}`);
        delete transports[sid];
      }
    };
    const server = createMcpServer();
    await server.connect(transport);
  } else {
    return res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Bad Request: No valid session ID provided' },
      id: null
    });
  }

  try {
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('[streamable-http] Error handling request:', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null
      });
    }
  }
});

app.get('/sse', authenticateApiKey, async (req, res) => {
  console.error('[sse] New SSE connection');
  const transport = new SSEServerTransport('/messages', res);
  transports[transport.sessionId] = transport;
  transport.onclose = () => {
    console.error(`[sse] Session closed: ${transport.sessionId}`);
    delete transports[transport.sessionId];
  };
  const server = createMcpServer();
  await server.connect(transport);
});

app.post('/messages', authenticateApiKey, async (req, res) => {
  const sessionId = req.query.sessionId;
  const transport = transports[sessionId];
  if (!transport) {
    return res.status(404).send('Session not found');
  }
  if (!(transport instanceof SSEServerTransport)) {
    return res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Bad Request: Session exists but uses a different transport protocol' },
      id: null
    });
  }
  try {
    await transport.handlePostMessage(req, res, req.body);
  } catch (error) {
    console.error('[sse] Error handling POST:', error);
    if (!res.headersSent) {
      res.status(500).send('Error handling request');
    }
  }
});

const MCP_PORT = parseInt(process.env.MCP_PORT) || 3001;

async function shutdownMcp() {
  console.error('Shutting down MCP HTTP server...');
  for (const sid in transports) {
    try {
      await transports[sid].close();
      delete transports[sid];
    } catch (e) {
      console.error(`Error closing transport ${sid}:`, e);
    }
  }
  try {
    await db.closeAllPools();
  } catch (e) {
    console.error('Error closing database pools:', e);
  }
  process.exit(0);
}

process.on('SIGINT', shutdownMcp);
process.on('SIGTERM', shutdownMcp);

app.listen(MCP_PORT, '0.0.0.0', () => {
  const types = db.getAvailableDbTypes();
  console.error('');
  console.error('  DB Explorer MCP Server (HTTP)');
  console.error(`  ▶ http://0.0.0.0:${MCP_PORT}`);
  console.error(`  DB Types: ${types.join(', ') || 'none configured'}`);
  console.error('');
  console.error('  Supported transports:');
  console.error(`    1. Streamable HTTP (2025-11-25) → /mcp  (GET/POST/DELETE)`);
  console.error(`    2. HTTP+SSE          (2024-11-05) → /sse  (GET) + /messages (POST)`);
  console.error('');
});
