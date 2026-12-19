# BSC Textiles — Cinematic 3D QR Experience

## What this adds

Scanning a BSC QR code opens `/qr/:code`, a public, mobile-first BSC Textiles website built inside the existing HRMS frontend and backend. No app or login is needed.

- Cinematic opening: dark-to-light brand scene with the original BSC logo (`/icon.svg`), "BSC Textiles — Complete Family Store" and "88 Years of Legacy Since 1938", then an animated store entrance with opening doors.
- Skip control on every opening scene, direct-link support (`/qr/:code/collections`, `/qr/:code/stores/BEL`, etc.), reduced-motion support and 2D fallback.
- Optional follow invitation for configured official social pages. Nothing is auto-followed or collected.
- Full website sections: home, collections (10 category pages), 3D store, about, three store locations with details, follow page and footer.
- Interactive 3D store (`frontend/src/components/public/StoreScene3D.tsx`): lazy-loaded Three.js scene with opening doors, shelves, clickable collection displays, rotate, zoom, pinch zoom and reset. The 3D scene uses drawn fabric textures and the BSC identity; it does not invent product photos.
- QR administration panel at `/admin/qr-codes`: create general/store/campaign/custom QR codes, edit dynamic destinations without reprinting, animation/social toggles, active/inactive/revoke, PNG/SVG/PDF download, print, storefront and social settings, analytics and scan history.

## Real content rule

The project contains no approved product or store photographs, and the database contained no store phone numbers, emails, timings or official social URLs. The public website therefore:

- uses the existing original BSC logo file;
- shows exact store names and cities from `locations`;
- shows phone, email, street address, timings, descriptions and social links only after an administrator saves them under **QR Code Management → Storefront & Social**;
- reports missing store details honestly instead of inventing them;
- uses Google Maps search directions built from the store name/city until an administrator sets a specific maps URL.

Category visuals are branded typographic/fabric-pattern panels, not fake product photos. Approved images can be integrated later through a deliberate asset/content change.

## Database migrations

- `database/migrations/071_bsc_cinematic_qr_experience.sql`
  - `qr_campaigns`
  - new `qr_codes` fields: `destination_type`, `landing_page`, `custom_url`, `campaign_id`, `store_code`, `animation_enabled`, `social_enabled`; entity types `general`, `campaign`
  - `qr_scan_history`: `visitor_hash` (daily salted SHA-256), `device_category`, `referrer`
  - `store_public_profiles`, `storefront_settings`
  - seeds `BSC-GENERAL-WEBSITE` and keeps all existing location/floor/section QR codes
- `database/migrations/072_allow_multiple_general_qr_codes.sql`
  - removes the old unique `(entity_type, entity_id)` index so multiple general/custom QR codes can exist; QR URLs remain unique through `unique_code`.

Apply migrations:

```bash
npm --workspace backend run db:migrate
```

Existing records are preserved. BEL, DAV and SHI location QR codes from migration 070 now open the cinematic site focused on that store.

## Backend API

Public (no login, rate limited, `Cache-Control: no-store`):

- `GET /api/qr/landing/:code` — returns the QR destination configuration, brand content, stores, social links, categories, directory and records one privacy-conscious scan. For custom QR codes returns `{ kind: "custom", redirectUrl }` after server-side URL validation.
- `GET /api/qr/public/:code` — retained compatibility endpoint for the approved store directory.

Administrator only (existing RBAC: managers with `roles.manage`, `locations.manage` or `org.manage`):

- `GET /api/qr` — list QR codes, stores, campaigns and landing pages
- `POST /api/qr` — create website, store, campaign or custom QR code
- `PATCH /api/qr/:id/destination` — change destination/landing/animation/social/store/campaign without changing `unique_code`
- `PATCH /api/qr/:id/status` — active / inactive / revoked
- `POST /api/qr/:id/regenerate` — issue a new code and invalidate the old one
- `GET /api/qr/:id/image?format=png|svg|pdf[&download=1]`
- `GET /api/qr/analytics?days=30` — totals, unique visitor estimate, store-wise, campaign-wise, device category, date-wise, QR performance
- `GET /api/qr/history/all`
- `GET /api/qr/storefront`, `PUT /api/qr/storefront` — brand copy, official social URLs and store details

## Security and privacy

- Custom destinations must be HTTPS; credentials, `javascript:`, `data:`, localhost, `.local`, `.internal` and private IPv4/literal IPv6 hosts are rejected.
- Social URLs must use HTTPS and the official platform domain (`instagram.com`, `facebook.com`, `youtube.com`/`youtu.be`).
- All administrator routes use the existing session authentication and manager RBAC. Public responses never include employee/HR data.
- Landing endpoint is rate limited to 120 requests/minute per client.
- Unique visitors use a salted SHA-256 hash of client IP + user agent + date. No raw visitor identifier is exposed and the hash rotates daily. `QR_ANALYTICS_SALT` should be set in production (falls back to `JWT_SECRET`).
- Scan history exposes IP addresses only to authorized administrators.

## Environment variables

Set these in backend environment (templates updated in `backend/.env.example` and `.env.example`):

| Variable | Purpose |
| --- | --- |
| `APP_URL` | Public HTTPS URL of the deployed site, e.g. `https://emptrack.bsctextiles.in`. Used in QR code URLs. Must not include `/api`. |
| `PUBLIC_APP_URL` | Optional override for base URL encoded into downloaded/printed QR images. Defaults to `APP_URL`, then request host. |
| `QR_ANALYTICS_SALT` | Private random string for daily visitor hashing. Use a long random value in production. |

Frontend uses existing `VITE_API_BASE` (defaults to `/api`). No new frontend environment variables are required.

## Setup and verification

```bash
npm install
npm --workspace backend run db:migrate
npm --workspace backend run typecheck
npm --workspace frontend run typecheck
npm --workspace backend run test
npm --workspace frontend run build
```

Local run: start the existing backend and frontend dev servers, then open:

- `http://localhost:5173/qr/BSC-GENERAL-WEBSITE` — general cinematic experience
- `http://localhost:5173/qr/<store QR code>` — BEL / DAV / SHI experience (copy code from `/admin/qr-codes`)
- `http://localhost:5173/admin/qr-codes` — administration panel (manager account)

Production deployment:

1. Deploy the built frontend (SPA fallback to `index.html` for `/qr/*` and `/admin/*`).
2. Deploy the backend with migrations 071 and 072 applied.
3. Set `APP_URL` to the public HTTPS origin and set `QR_ANALYTICS_SALT`.
4. Ensure `/api/*` is reverse-proxied to the Node backend (not the static Hostinger 404 handler).
5. Confirm `https://<domain>/api/health` returns JSON, then open `/admin/qr-codes` to enter approved store contact details and social links, and download/print the store QR codes.

Note: the 3D scene bundle (`three`) is lazy-loaded only when a visitor opens the 3D store page or taps the 3D experience. Opening the website is not blocked if WebGL is unavailable.
