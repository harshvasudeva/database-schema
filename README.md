# DB Explorer

Standalone schema explorer for **Microsoft SQL Server** and **PostgreSQL**. Add as many connections as you need from the UI (10+ mixed engines is fine; cap is 50). Secrets never live in env files.

Connections are encrypted on disk with **Argon2id** (key derivation) + **AES-256-GCM**. Schemas load only when you open a connection, then a database, then a table. Results are cached until you **Sync** or **Clear cache**.

## Run

```bash
bun install
bun start
```

Open `http://localhost:3000`.

1. Create a master password (you will need it after every process restart).
2. **Add connection** — paste a connection string or fill host/user/password.
3. Click a connection to list its databases. Nothing else is fetched until you click.

## Connection strings

PostgreSQL:

```
postgresql://user:password@host:5432/dbname
```

SQL Server:

```
mssql://user:password@host:1433/dbname
```

```
Server=host,1433;Database=dbname;User Id=user;Password=password;TrustServerCertificate=True
```

## Build a standalone binary

```bash
bun install
bun run build
cd dist && ./db-explorer
```

The `dist/` folder is the app: the binary plus `public/`. Data (vault + cache) is written to `./data` next to where you run it, or set `DATA_DIR`.

Optional:

```bash
APP_PORT=3000 APP_BIND=0.0.0.0 ./db-explorer
```

## Deploy

Copy `dist/db-explorer` and `dist/public/` to the server (or run from the repo with `bun start`). Open the UI, set the master password, add databases. No `.env` database URLs required.

## Reset master password

On the unlock screen choose **Forgot password? Reset vault…**, or **Reset vault** from the connections page. Type `WIPE` and confirm. This **deletes the master password and every saved connection**. You add databases again after creating a new password.

## MCP

After the vault exists:

```bash
VAULT_PASSWORD='your-master-password' bun run mcp
```
