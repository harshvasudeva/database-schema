# DB Explorer

Schema explorer for Microsoft SQL Server and PostgreSQL. Browse databases, tables, columns, stored procedures, and ER diagrams. Row data is not exposed — this is a metadata tool, not a query console.

Includes a REST API and MCP servers (stdio + HTTP) for AI assistants.

## Features

- **Database Browser**: Browse databases, tables, and views.
- **Schema Inspector**: Column types, lengths, primary keys, and defaults.
- **Interactive Diagrams**: Visualize structure with React Flow.
- **Stored Procedures**: List procedures and inspect SQL source.
- **REST API**: Schema-only endpoints (see `docs/` or `API_DOCS.md`).
- **MCP Integration**: Five schema tools for Claude, Cursor, and other MCP clients.

## Setup & Running

### 1. Prerequisites
- Node.js (v16+)
- Access to an MSSQL and/or PostgreSQL server

### 2. Configuration
Create a `.env` file from `.env.example`:
```env
HOST=your_mssql_host
PORT=1433
DB_USER=your_username
PASS=your_password
APP_PORT=3000
APP_API_KEY=your-app-api-key
```

`APP_API_KEY` is required when `NODE_ENV=production`. The UI prompts for it on first API call.

### 3. Installation
```bash
npm install
```

### 4. Running the Web App
```bash
npm start
```
Navigate to `http://localhost:3000`.

Production:
```bash
NODE_ENV=production APP_API_KEY=... npm start
```

Put a reverse proxy (HTTPS) in front. Optional: `APP_BIND`, `CORS_ORIGIN`, `TRUST_PROXY=1`.

### 5. Running the MCP Server
```bash
npm run mcp
```

HTTP MCP (requires `MCP_API_KEY`):
```bash
npm run mcp-http
```

## REST API Documentation
See `docs/` (Mintlify) or `API_DOCS.md`. Health checks: `GET /healthz`, `GET /readyz`.
