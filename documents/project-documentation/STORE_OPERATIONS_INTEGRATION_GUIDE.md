# BSC Textiles Store Operations — Integration & Deployment Guide (Phases 1–10)

## 1. Database Migration List

All schema changes are additive, non-destructive, and numbered sequentially after `073`:

| Migration | Description |
| :--- | :--- |
| `074_store_org_structure_and_role_mapping.sql` | Store-scoped `departments` (`location_id`, `floor_id`), `mall_floors.supervisor_employee_id`, `mall_sections` (`location_id`, `supervisor_employee_id`), `employees.assigned_supervisor_id`, `employee_department_access`, `supervisor_assignments`, Davanagere/Shivamogga/Belagavi defaults, and operational designations. |
| `075_department_attendance_workflow.sql` | Extends `attendance_corrections` (`requested_status`, `requested_by`) and adds `attendance_submissions` while reusing the `attendance` master table. |
| `076_department_stock_management.sql` | Links `stock_items` to `department_id`; creates `department_stock_daily` and `department_stock_transactions` keeping Opening Stock Balance and Stock Opened strictly separate. |
| `077_role_wise_sop_management.sql` | Creates `role_sop_templates` and `role_sop_submissions` with seeded templates for all 15 operational role categories. |
| `078_store_task_deadlines_and_eod.sql` | Extends `tasks` (`location_id`, `section_id`, `assigned_date`, `acknowledged_at`, `photo_evidence_url`) and creates `task_deadline_extensions` and `task_history`. |
| `079_department_issues_and_queries.sql` | Extends `issues` (`section_id`, `attachment_url`) and creates `department_queries` and `department_query_replies`. |
| `080_department_eod_reports.sql` | Creates `department_eod_reports` and `department_eod_revisions` for locked, auditable End-of-Day reports. |
| `081_whatsapp_eod_sharing.sql` | Creates `whatsapp_eod_recipients`, `whatsapp_eod_deliveries`, and `whatsapp_eod_retry_logs` for official WhatsApp Business Cloud API sharing. |

---

## 2. API Documentation

- **Store Organization (`/api/store-org`)**:
  - `GET /locations`, `GET/POST/PATCH/DELETE /floors`, `GET/POST/PATCH/DELETE /departments`, `GET/POST/PATCH/DELETE /sections`
  - `GET/POST /roles`, `GET/POST/DELETE /supervisors`, `GET /employees`, `PUT /employees/:id/mapping`, `GET /hierarchy`
- **Department Attendance (`/api/department-attendance`)**:
  - `GET /register`, `POST /mark`, `POST /submit`, `GET/POST /corrections`, `POST /corrections/:id/review`, `GET /history`, `GET /management-summary`
- **Department Stock (`/api/department-stock`)**:
  - `GET /dashboard`, `GET /daily`, `POST /opening`, `POST /inward`, `POST /opened`, `POST /outward`, `POST /damaged`, `POST /correction`, `POST /daily/:id/verify`, `GET /transactions`, `GET /reports`, `GET /export/excel`, `GET /export/pdf`
- **Role-Wise SOP (`/api/role-sop`)**:
  - `GET/POST/PATCH/DELETE /templates`, `GET /dashboard`, `POST /execute`, `GET /monitor`, `POST /submissions/:id/verify`
- **Store Tasks (`/api/store-tasks`)**:
  - `POST /assign`, `GET /list`, `GET /eod-summary`, `POST /check-deadlines`, `GET /:id/history`, `POST /:id/update`, `POST /:id/extension`, `POST /extensions/:extId/review`, `POST /:id/verify`
- **Department Issues & Queries (`/api/department-issues`)**:
  - `GET/POST /issues`, `PATCH /issues/:id/status`, `GET/POST /queries`, `GET /queries/:id`, `POST /queries/:id/reply`, `GET /dashboard`
- **Department EOD (`/api/department-eod`)**:
  - `GET /collect`, `POST /generate`, `POST /:id/submit`, `POST /:id/review`, `GET /history`, `GET /:id/pdf`
- **Consolidated EOD (`/api/consolidated-eod`)**:
  - `GET /dashboard`, `GET /department/:departmentId`, `GET /pdf`
- **WhatsApp EOD Sharing (`/api/whatsapp-eod`)**:
  - `GET/POST/DELETE /recipients`, `POST /share/consolidated`, `POST /share/department`, `GET /deliveries`, `POST /deliveries/:id/retry`, `GET /secure-pdf/:token`

---

## 3. Frontend Page List

| Route | Component | Purpose |
| :--- | :--- | :--- |
| `/admin/store-structure` | `StoreStructureAdmin.tsx` | Floors, Departments, Sections, Roles, Supervisor Assignment, Employee Mapping, Hierarchy View |
| `/department-attendance` | `DepartmentAttendance.tsx` | Auto-scoped Supervisor Attendance Register, Bulk Present, Corrections, History, Management Summary |
| `/department-stock` | `DepartmentStock.tsx` | Daily Stock Ledger (Opening vs Stock Opened), Transactions, Reports, Excel & PDF Exports |
| `/role-sop` | `RoleSopManagement.tsx` | Role-Wise SOP Execution Dashboard, Manager Monitoring, Admin SOP Template Configuration |
| `/store-tasks` | `StoreTasks.tsx` | Task Assignment, Progress/Extensions, History, EOD Task Summary |
| `/department-issues` | `DepartmentIssues.tsx` | Department Issues, Escalation Highlights, Queries Q&A, EOD Unresolved View |
| `/department-eod` | `DepartmentEod.tsx` | Auto-collected Department EOD Generation, Validation, Submission, History & PDF |
| `/consolidated-eod` | `ConsolidatedEodDashboard.tsx` | Store Manager & Executive Consolidated EOD Dashboard, Missing Reports, Store Comparison |
| `/whatsapp-eod` | `WhatsAppEodSharing.tsx` | WhatsApp Cloud API EOD Sharing, Recipient Management, Delivery Tracking & Retries |

---

## 4. Permission Matrix (Hierarchical Scope)

- **Section Supervisor** (`saree_section_supervisor`, `kids_supervisor`, `ladies_supervisor`, `mens_supervisor`, `billing_supervisor`, `cashier_supervisor`, etc.): Assigned section(s) only.
- **Department Head** (`saree_department_head`, `department_head`): All sections in assigned department(s).
- **Floor Supervisor** (`ground_floor_supervisor`, `first_floor_supervisor`): Assigned floor(s).
- **Floor Operations Manager** (`floor_operations_manager`): Authorized floor(s) & department(s).
- **Assistant Store Manager / Store Manager**: Entire assigned store (`location_id`).
- **Super Admin / Senior Management**: All authorized locations (`Davanagere`, `Shivamogga`, `Belagavi`).

All scope checks are enforced server-side in `backend/src/lib/scope.ts` (`allowedLocationIds`, `structuralScope`, `assertLocationAccess`, `assertFloorAccess`, `assertDepartmentAccess`, `assertSectionAccess`).

---

## 5. Deployment Instructions

1. Configure environment variables in `.env` (including `DATABASE_URL`, `JWT_SECRET`, and optional WhatsApp Cloud API variables `WHATSAPP_API_VERSION`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_CLOUD_API_TOKEN`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`).
2. Install dependencies: `npm ci`
3. Run database migrations: `npm run db:migrate` (applies `074`–`081` idempotently; `syncRbac()` runs on server boot).
4. Run TypeScript checks & production build: `npm run typecheck && npm run build`
5. Start the server: `npm start`

---

## 6. Backup & Rollback Procedure

- **Pre-deployment Backup**:
  ```bash
  mysqldump -u <user> -p --single-transaction --routines --triggers <database_name> > backup_pre_phase1_10.sql
  ```
- **Rollback**:
  - Restore from `backup_pre_phase1_10.sql` if a full revert is required, or remove the additive tables (`whatsapp_eod_*`, `department_eod_*`, `department_queries*`, `task_history`, `task_deadline_extensions`, `role_sop_*`, `department_stock_*`, `supervisor_assignments`, `employee_department_access`) and remove their `schema_migrations` entries (`074`–`081`).
