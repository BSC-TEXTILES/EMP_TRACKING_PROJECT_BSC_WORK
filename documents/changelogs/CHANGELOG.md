# Changelog

## 2026-12-18 — Project Restructuring, Security & Stability Release
- **4-Folder Restructuring**: Consolidated all project assets into `frontend/`, `backend/`, `database/`, and `documents/`; moved `deploy/`, `scripts/`, `agent/`, `browser-extension/`, `tracking-agent/`, `storage/`, `tools/`, and `docs/` into their respective domain directories and removed temporary root artifacts.
- **User-Wise Module & ID Card Access**:
  - Enabled Manager access with location/role-level hierarchy enforcement.
  - Added Employee ID natural sorting, `Show` page-size selector, and pagination.
  - Fixed `ManageAccessModal` and shared `Modal` positioning via React `createPortal(..., document.body)` so modals are never trapped off-screen by `.page-enter`.
  - Fixed `assignedModuleCount` calculation for role-default employees.
- **Mall Operations & Error Resilience**:
  - Added idempotent `ensureStoreAuditSchema()` in `ensureMallSchema.ts` and `StoreAuditService.ts` for `/api/mall/checklist` and `/api/mall/audit-issues`.
  - Fixed `/locations` endpoint in `Issues.tsx` and raised `/api/presence/ping` rate limit to `300/min`.
  - Hardened `DailyReports.tsx` compliance arrays with null-safe fallbacks.
  - Filtered transient `502`/`503`/`504`, unauthenticated, and stale-chunk errors from automatic IT Support ticket creation.
  - Updated WebSocket upgrade error guard in `backend/src/realtime/io.ts` to cleanly close aborted sockets and suppress benign `ECONNRESET`/`EPIPE` debug noise.
