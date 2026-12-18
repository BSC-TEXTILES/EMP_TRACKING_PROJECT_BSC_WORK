# BSC Textiles Workforce & Mall Management — Project Structure

The repository is organized into **four primary directories** at the root:

1. **`frontend/`** — React 19 + TypeScript + Vite SPA and Capacitor Android/iOS mobile wrapper (`src/components/`, `src/pages/`, `src/contexts/`, `src/lib/`, `public/`, `tools/`).
2. **`backend/`** — Node.js + Express + TypeScript REST & Socket.IO API (`src/routes/`, `src/services/`, `src/middleware/`, `src/db/`, `src/realtime/`, `src/jobs/`, `src/lib/`, `integrations/` for `agent`, `browser-extension`, `tracking-agent`, `config/deploy/`, `storage/`, `tests/`).
3. **`database/`** — MySQL 8 schema, ordered SQL migrations (`migrations/001`–`069`), seed scripts (`seeds/`), `schema/`, `procedures/`, `indexes/`, and `backups/`.
4. **`documents/`** — Project documentation, API docs, database docs, architecture, security reports, user manuals, deployment guides, testing reports, and changelogs.

## Root Entrypoints
- `package.json` — NPM workspaces (`frontend`, `backend`) and scripts (`dev`, `build`, `start`, `typecheck`, `test`, `db:migrate`, `db:seed`).
- `server.js` / `index.js` — Production Node.js entrypoint loading `backend/dist/index.js` with diagnostic fallback.
