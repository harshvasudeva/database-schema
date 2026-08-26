#!/usr/bin/env bun
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { createMcpServer } = require('./mcp-core');
const { vault } = require('./vault');

async function run() {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`DB Explorer MCP (stdio) vault=${vault.exists() ? 'present' : 'missing'}`);
}
run().catch(console.error);
