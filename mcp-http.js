#!/usr/bin/env bun
const { randomUUID } = require('node:crypto');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');
const express = require('express');
const { createMcpServer } = require('./mcp-core');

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
    await require('./connect').closeAllPools();
  } catch (e) {
    console.error('Error closing database pools:', e);
  }
  process.exit(0);
}

process.on('SIGINT', shutdownMcp);
process.on('SIGTERM', shutdownMcp);

app.listen(MCP_PORT, '0.0.0.0', () => {
  console.error('');
  console.error('  DB Explorer MCP Server (HTTP)');
  console.error(`  ▶ http://0.0.0.0:${MCP_PORT}`);
  console.error('');
  console.error('  Supported transports:');
  console.error(`    1. Streamable HTTP (2025-11-25) → /mcp  (GET/POST/DELETE)`);
  console.error(`    2. HTTP+SSE          (2024-11-05) → /sse  (GET) + /messages (POST)`);
  console.error('');
});
