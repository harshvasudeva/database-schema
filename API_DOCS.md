# MSSQL DB Explorer REST API

This application serves a fully functional JSON REST API that can be consumed by frontend applications, external scripts, Python ORM builders, or AI/MCP agents (Model Context Protocol tools).

## Base URL
Local: `http://localhost:3000`

---

## Endpoints

### 1. Get Databases
Retrieves a list of all accessible online databases on the MSSQL server.

**Endpoint:** `GET /api/databases`

**Response:**
```json
{
  "databases": [
    "master",
    "mydb",
    "ReportServer"
  ]
}
```

### 2. Get Tables
Retrieves a list of all tables (and optionally views) for a specific database.

**Endpoint:** `GET /api/tables`

**Query Parameters:**
- `db` (required): Name of the database.
- `includeViews` (optional): Set to `true` or `1` to include views.

**Response:**
```json
{
  "tables": [
    {
      "schema": "dbo",
      "table": "users",
      "type": "BASE TABLE",
      "fullName": "dbo.users"
    }
  ]
}
```

### 3. Get Columns
Retrieves the structural schema (columns, types, lengths, primary keys) for a specific table.

**Endpoint:** `GET /api/columns`

**Query Parameters:**
- `db` (required): Name of the database.
- `table` (required): Name of the table.
- `schema` (optional): Schema of the table (defaults to `dbo`).

**Response:**
```json
{
  "columns": [
    {
      "COLUMN_NAME": "id",
      "DATA_TYPE": "int",
      "IS_PRIMARY_KEY": "YES",
      "IS_NULLABLE": "NO"
    }
  ]
}
```

### 4. Get Procedures List
Retrieves a list of all stored procedures in a given database.

**Endpoint:** `GET /api/procedures`

**Query Parameters:**
- `db` (required): Name of the database.

**Response:**
```json
{
  "db": "mydb",
  "procedures": [
    {
      "ROUTINE_SCHEMA": "dbo",
      "ROUTINE_NAME": "sp_GetUsers",
      "DATA_TYPE": null,
      "CREATED": "2023-01-01T12:00:00.000Z",
      "LAST_ALTERED": "2023-01-02T15:30:00.000Z"
    }
  ]
}
```

### 5. Get Procedure Definition
Retrieves the raw SQL source code for a specific stored procedure.

**Endpoint:** `GET /api/procedure_definition`

**Query Parameters:**
- `db` (required): Name of the database.
- `schema` (required): Schema name (e.g. `dbo`).
- `name` (required): Name of the stored procedure.

**Response:**
```json
{
  "definition": "CREATE PROCEDURE [dbo].[sp_GetUsers] AS\nBEGIN\n  SELECT * FROM users;\nEND"
}
```

### 6. Full Schema Dump
Retrieves the entirety of a database's tables and columns in a large nested JSON payload.

**Endpoint:** `GET /api/schema`

**Query Parameters:**
- `db` (required): Name of the database.
- `includeViews` (optional): `true` to include views.

### 7. DBML Export
Generates raw DBML (Database Markup Language) mapping tables, columns, and foreign key relationships.

**Endpoint:** `GET /api/dbml`
