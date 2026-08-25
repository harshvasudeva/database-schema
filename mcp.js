#!/usr/bin/env node
require('dotenv').config();
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const db = require('./db');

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

async function run() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`DB Explorer MCP Server running on stdio (types: ${db.getAvailableDbTypes().join(', ')})`);
}
run().catch(console.error);
