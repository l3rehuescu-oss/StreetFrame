# STREETFRAME — Portable Project Handoff

**Purpose:** Carry the original product requirements, verified implementation state, deployment gaps, and ordered next steps into another coding environment without implying unfinished work is complete.

**Baseline:** `5f952fcdfa8560522c747768b7d181b740e7ee0c`
**Handoff branch:** `handoff/portable-project-context`
**Scope:** Documentation only. Do not treat this handoff as authorization to begin production migration or change the business requirements.

## 1. Product and business requirements

STREETFRAME is a mobile-first marketplace connecting tourists with independent street photographers. It is not a single-photographer portfolio or ordinary online store. Customers buy the selected original photographs from a private session gallery. Photographers operate independently; the platform keeps 10% of successful sales and the photographer receives 90% before applicable payment-processing costs.

### User types

1. **Customer/tourist:** No account is required. Access is by private session code.
2. **Photographer:** An independent account with private sessions, uploads, gallery publishing, sales and earnings.
3. **Platform administrator:** Reviews photographers and manages platform activity and settings.

### Required customer journey

1. A photographer offers a spontaneous street portrait session and photographs the customer (roughly 40 images).
2. The photographer creates the session and shows the customer its unique code immediately. The code must not be sequential or guessable.
3. The photographer edits and uploads the complete session later; the customer need not wait during upload.
4. The gallery is intended to be published within 12 hours.
5. The customer enters the code on the site and sees only that session’s private gallery.
6. The customer previews visibly watermarked images, selects the package and exactly the included number of photographs, and sees the final price.
7. Checkout is secure. Only verified successful payment may unlock the purchased original JPEGs.
8. The customer downloads the byte-identical originals to their phone. Screenshots/copying cannot be promised to be prevented.

The experience must be easy on phones and tablets, require no customer account, and support English and Spanish with room for additional locales.

### Only initial packages and prices

| Package | Price | Server-side amount |
|---|---:|---:|
| 1 photograph | €5 | 500 cents |
| 3 photographs | €10 | 1,000 cents |
| 10 photographs | €30 | 3,000 cents |
| Complete session (approximately 40 photographs) | €50 | 5,000 cents |

These are the only initial packages. Do not change or add packages without explicit product approval. The complete-session package unlocks all images in the session. Browser-submitted prices must never be trusted.

## 2. Marketplace, commission, and ownership rules

- Every session, photo, order and financial entry belongs to the correct photographer.
- Photographers must not access another photographer’s private data.
- Photographer applications require administrator approval before publishing.
- STREETFRAME commission is exactly 10% of a successful sale; photographer share is 90% before processing fees.
- Financial totals must derive from verified payment records and be stored in integer cents.
- Refunds, failed/cancelled payments and disputes must update download access and accounting.
- RLS or equivalent database-level enforcement and private-storage authorization are production requirements; hiding UI elements is not sufficient.

## 3. Current architecture and technologies

This checkpoint is a local development release:

- **Runtime/server:** Node.js ES modules, built-in `node:http`; Node 22.5+ required.
- **Database:** Node’s synchronous `node:sqlite` SQLite database.
- **Image processing:** `sharp` 0.35.6.
- **Storage:** Local filesystem outside the public web root.
- **Frontend:** Static HTML, CSS and browser JavaScript; English/Spanish JSON catalogs.
- **Tests:** Node’s built-in `node:test`.
- **Dependencies:** `sharp` is the package dependency; no web framework or cloud SDK is installed.

Important paths:

- `src/server.mjs` — routes, auth, local storage, image pipeline, Stripe API/webhook handlers, admin endpoints.
- `src/schema.sql` — current SQLite schema.
- `src/db.mjs` — database initialization and administrator bootstrap.
- `src/domain.mjs` — package constants, selection/commission rules, token/code helpers, webhook signature verification.
- `src/email.mjs` — Resend password-recovery sender.
- `public/index.html`, `public/app.css`, `public/app.js` — user interface.
- `public/locales/en.json`, `public/locales/es.json` — locale catalogs.
- `tests/` — domain, email, locale and server integration tests.
- `README.md`, `.env.example`, `.gitignore` — local setup, configuration template and exclusions.

The verified Phase 0.6 environment had no project `.env` file and no `DATA_DIR`/`STORAGE_DIR` process overrides. Effective paths therefore resolved to `/root/copilot-worktrees/streetframe/data` and `/root/copilot-worktrees/streetframe/storage`; `data/` was absent and `storage/` was empty at that time. The documented defaults are `./data` and `./storage`. Re-check a new environment locally without revealing `.env` contents.

## 4. Implementation status (do not overclaim)

“Verified” below means behavior exercised by tests at the recorded checkpoint, including synthetic events where noted. It does not imply live third-party service operation or production readiness.

| Area | Status at checkpoint | Evidence / qualification |
|---|---|---|
| Public responsive editorial site | Implemented; test-covered for root response, not visually/browser verified | `tests/server.test.mjs`; browser rendering was not verified. |
| English/Spanish catalogs | Implemented and tested for matching keys/placeholders and selected workflow keys | `tests/locales.test.mjs`; remaining legal text and some operational/confirmation messages can be English. |
| Photographer register/login/logout | Implemented; integration-tested | Passwords use scrypt, sessions use opaque hashed tokens; registration begins pending approval. |
| Password recovery | Implemented; partially tested | One-time reset-token behavior is integration-tested; Resend sender is mock-tested. Real email delivery is unconfigured. |
| Admin bootstrap and role-protected endpoints | Implemented; integration-tested | Bootstrap uses configured email/password; no hardcoded public admin credential. |
| Session creation and unique access code | Implemented; tested | Cryptographically random code, hashed at rest, uniqueness constraint; shown once in response. |
| Photographer session isolation | Implemented in server query/route ownership checks; integration-tested | Cross-owner session listing/upload checks exist. This is not database RLS. |
| JPEG original upload | Implemented for one JPEG per HTTP request; tested on a single image | Original bytes are separately written without recompression. Client accepts multiple files but uploads sequentially; a 40-file batch/retry campaign is not tested. |
| Watermarked previews | Implemented and tested | Sharp creates a separate resized derivative with repeated STREETFRAME/preview watermark; test checks the result differs and watermark pixels exist. |
| Customer private gallery by code | Implemented and tested | Only published, unexpired sessions accept code; token cookie is scoped to one gallery; invalid-code behavior is tested. |
| Package selection and prices | Implemented and unit-tested | Server validates exact count and gallery membership; integer-cent constants and 10%/90% calculations are tested. |
| Stripe Checkout / Connect | Integration structure implemented, live integration untested and not configured | Checkout disabled unless Stripe secrets exist; destination charge and application fee parameters exist. No live Stripe account/credentials or real payment test. |
| Webhook-confirmed payment access | Implemented; synthetic signed webhook tested | Signature, timestamp, idempotency, paid-state, and download gating exercised with test events—not live Stripe. |
| Paid original download | Implemented and integration-tested with a synthetic payment | Requires paid order for selected photo; test verifies byte-identical download and denial before payment/after refund. |
| Refund/dispute handling | Implemented in webhook/API paths; synthetic refund tested | Production Stripe exception/reconciliation behavior remains unverified. |
| Charge fee/payout event accounting | Partial implementation; synthetic fee event tested | Payout events are recorded, but full balance/payout reconciliation and operational exception handling are incomplete. |
| Admin dashboard and operations | Implemented; API assertions exist, browser behavior not verified | Includes photographer review, sessions/orders/revenue, settings, retention queue, audit activity and refund control. |
| Storage retention/deletion | Implemented for local storage; selected lifecycle tested | Expiration hides gallery; purge is manual after configured grace and preserves financial/order history. No automatic deletion. |
| Production deployment, PostgreSQL, RLS, cloud object storage | Not implemented | Current backend is one-node SQLite/local disk. |

## 5. Session, image and storage details

Session statuses in the schema: `created`, `awaiting_upload`, `processing`, `published`, `expired`, `archived`. A session receives a 12-hour publish deadline. A customer gallery requires the `published` state and an unexpired session.

The app writes originals and distinct preview files under:

```text
<STORAGE_DIR>/<photographer-id>/<session-id>/originals/<photo-id>.jpg
<STORAGE_DIR>/<photographer-id>/<session-id>/previews/<photo-id>.jpg
```

Default storage is `./storage`; it is not cloud storage. Local directories are created with restrictive permissions. Gallery responses expose authenticated application preview routes, not original filesystem paths. Downloads stream originals only after paid-order authorization.

Current upload limitations:

- The API accepts a single `image/jpeg` request up to 20 MiB.
- The browser’s multiple-file selection sends files sequentially, with per-file progress, but no true multipart batch endpoint, bounded parallelism, durable upload queue, resumable transfer, or systematic retry/backoff.
- Failure feedback asks the photographer to select the failed file again; recovery across browser reloads is not implemented.
- No tested 40-photo end-to-end session or throughput/load test exists.
- Originals are kept byte-for-byte; previews are separately resized/watermarked. Do not process or overwrite originals when migrating.

## 6. Current SQLite schema

Tables in `src/schema.sql`:

- `users` — photographers and admins, profile/contact fields, approval status, Stripe account reference.
- `password_reset_tokens`, `auth_sessions`.
- `photo_sessions`, `photos`.
- `packages`, `gallery_tokens`.
- `orders`, `order_items`, `payments`.
- `refunds`, `transfers`, `payouts`, `webhook_events`.
- `platform_settings`, `audit_logs`.

The schema uses primary/foreign keys, unique constraints, indexes, status checks, and integer-cent money fields. Photographer ownership is stored on sessions/orders and in payout/user relations. There is no separate `profiles` or `photographer_applications` table: profile data/application status currently live on `users`. It is SQLite SQL, not a PostgreSQL migration, and has no RLS policies.

## 7. Stripe Connect status

Current code supports the intended architecture in outline:

- Stripe Checkout session creation, Connect Express onboarding link and destination charges.
- `application_fee_amount` is set from server-calculated 10% commission.
- Webhook signature verification uses the raw body and timestamp; handled event IDs are persisted for idempotency.
- Payment success only follows a verified webhook; the success redirect is not authorization.
- Code has handlers for checkout completion/asynchronous success/failure/expiry, refunds, disputes, transfer events, payout events and account updates.
- Refund request asks Stripe to reverse transfer and refund the application fee.

Not completed: no Stripe credentials/account are configured; no live/test-mode checkout, Connect onboarding, or webhook was run against Stripe. Payout/balance and processing-fee reconciliation is incomplete. Keep payment secrets server-side. Configure test mode and real webhook delivery before any live mode.

## 8. Existing test suite

Run from the project directory (Node 22.5+):

```sh
npm test
```

This runs `node --experimental-sqlite --test`. At the Phase 0.6 checkpoint, **9 tests passed, 0 failed**:

1. Four exact server-side package prices.
2. Package-count/gallery-membership validation and integer-cent commission split.
3. High-entropy unique session codes and case-insensitive hashing.
4. Stripe webhook signature/timestamp/raw-body validation.
5. Password-reset email formatting with mocked provider.
6. Password-reset email provider error/configuration behavior.
7. English/Spanish catalog keys and interpolation placeholders.
8. Presence of selected customer-gallery and photographer-workspace translations.
9. Server integration: auth boundaries, multiple photographers and isolation, sessions, one JPEG upload, private watermarked gallery, synthetic payment webhook, download gate, fee/refund behavior, settings and retention controls.

This is a local test suite. Stripe events are synthetic, Resend is mocked, and tests do not establish production correctness, live service connectivity, browser accessibility, or 40-file performance.

## 9. External services and recommended production architecture

Nothing below is provisioned or connected. Prioritize a simple architecture that preserves current user/API behavior:

- **Managed PostgreSQL and identity:** Supabase Postgres/Auth, with a reviewed migration from SQLite and RLS.
- **Private photo object storage:** private Supabase Storage bucket with ownership policies, or another private object store with equivalent server-authorized short-lived access.
- **Persistent Node hosting:** an always-on Node service on a production host; keep this server stateless with respect to local disk. Confirm runtime support for required Node version and Sharp native binaries.
- **Payments:** Stripe platform account and Connect onboarding for photographers in Spain/EU; exact country/capability rules depend on Stripe and require account setup.
- **Password recovery email:** Resend or equivalent configured with verified sender/domain.
- **Secrets:** provider secret manager/environment injection; never add production `.env` or keys to Git.
- **Domain/HTTPS, monitoring, alerts and backups:** choose and configure before launch.

The GitHub repository was public at the last visibility check. The implementation checkpoint has a remote backup branch, but do not assume project source is private. Confirm repository visibility and access controls before using it for confidential data.

### Capacity and cost planning

Initial photo volume is approximately 250–400 originals/day at about 1.5 MB each: roughly 375–600 MB/day or 11.25–18 GB per 30 days, excluding previews, backups and egress. With 30-day gallery availability plus 30-day deletion grace, originals alone could reach roughly 22.5–36 GB at steady state. Because deletion is manual, unprocessed retention queues can grow without bound.

Check current vendor prices, quotas, EU region availability, backup/PITR coverage, bandwidth/egress, image processing limits and always-on behavior before selecting a tier. Do not assume a free tier can support persistent production operation or this storage volume. No costs or services have been activated by this project.

## 10. Security, privacy, GDPR and migration requirements

- Keep originals and previews private; never make original object URLs public or enumerable.
- Enforce tenant authorization in PostgreSQL RLS and storage policies, not only Node route predicates.
- Make role/admin changes server-controlled; scope child records through ownership-aware policies.
- Keep code-at-rest hashes and opaque expiring tokens; retain gallery-code rate limiting and strengthen it with distributed controls in production.
- Validate all uploads server-side (actual JPEG decoding, size limits, checksums); scan for malware as appropriate. Do not trust browser prices or filenames.
- Use HTTPS, secure cookies, CSRF/origin protection, production secret management, dependency monitoring, rate limits, audit logging, backups and alerting.
- Test unauthorized cross-tenant access for DB, storage, galleries, downloads, admin APIs and background jobs.
- Do not index private galleries. No facial recognition or biometric matching is included or approved for this initial release.
- Privacy/terms text is a draft, not legal advice or proof of GDPR compliance. Obtain EU/Spain privacy, consumer, photographer-contract, tax and refund review before launch. Define controller/processor roles, lawful basis, consent/notice, retention, rights handling, deletion and international transfers.
- Take a consistent SQLite backup (use SQLite’s online backup API or stop writes and copy DB plus any required WAL/SHM files), copy the whole private storage tree, encrypt backups, restrict access, checksum files, and test restore. Never back up only originals while omitting metadata, nor publish a backup archive.
- Migration must be additive, dry-run capable and idempotent. Preserve SQLite and source files read-only until reconciliation and restore validation. Compare record counts/foreign keys and SHA-256 hashes for every original before cutover. Keep financial and webhook history.
- Do not delete photographs automatically while available for purchase; retain the explicit administrator review and grace period unless the policy is deliberately reviewed and changed.

## 11. Required next development steps (in order)

Do not skip ahead to production cutover.

1. **Protect and inspect source-of-truth data.** Confirm current code branch/remote and repository privacy. For each environment, report effective `DATA_DIR` and `STORAGE_DIR` paths without displaying secrets; inventory DB/table counts and photo count/bytes. Create and restore-test an encrypted local backup before any migration.
2. **Define migration and security contract.** Map each SQLite table to PostgreSQL, decide whether to retain local auth or migrate to Supabase Auth (existing scrypt hashes will not automatically become Supabase passwords), define admin roles, tenant relationships, status transitions and migrations.
3. **Add Postgres schema and RLS in parallel with SQLite compatibility.** Use a reviewed persistence adapter; current code is synchronous and SQLite-specific, so do not simply swap a connection URL. Add policies for all tenant tables and test with at least two photographers plus admin/webhook/customer contexts.
4. **Add private object-storage adapter.** Implement photographer-scoped uploads and code-gated previews plus paid-order original downloads. Preserve byte-identical original uploads/migration and generate a separately stored preview. Add policy tests and never expose provider service credentials.
5. **Make uploads reliable at required volume.** Add per-photo persistent state, idempotent requests, bounded concurrency, progress, retry/backoff, recoverable failure queue and preview processing retry. Test approximately 40 realistic JPEGs/session and failure/restart recovery.
6. **Build a dry-run, checksum-verified migrator.** Transfer rows and objects, maintain a manifest, compare counts/relations/hashes, test re-runs and rollback. Do not delete the source.
7. **Finish/test Stripe Connect in test mode.** Configure account/capabilities/webhooks; test checkout, duplicate/out-of-order events, async failure, cancellation, full/partial refund, dispute, fee and payout reconciliation. Verify originals remain inaccessible until the confirmed webhook.
8. **Deploy staging with operations.** HTTPS, secret management, health checks, logs/alerts, encrypted backups/PITR, restore drill, retention queue monitoring and load testing. Verify the selected paid/free tiers meet measured capacity; no live payment until all launch gates pass.
9. **Complete legal/accessibility/security readiness.** Review privacy and consumer documents, retention/consent/data-subject workflows, keyboard/screen-reader/mobile UX, rate limits, incident response and penetration/security review before production launch.

## 12. Requirements and decisions not to change silently

- This remains a multi-photographer marketplace, not a single-photographer site.
- Preserve the exact four package prices: **€5 / €10 / €30 / €50**.
- Preserve platform commission **10%** and photographer share **90% before processing fees**.
- Customers need no account; access is by private session code.
- Codes are unpredictable, unique, tied to one session, available on creation, and only expose a published gallery.
- Keep the stated 12-hour publication promise and session lifecycle unless product owner explicitly revises it.
- Keep original JPEGs byte-for-byte; never replace them with preview derivatives.
- Preview files are distinct, visibly watermarked and private; originals never become public before a verified successful payment.
- A success redirect is never payment proof. Only a verified, idempotently processed webhook unlocks originals.
- Data isolation must be enforced server-side, at the database, and at object storage.
- Do not imply screenshots can be technically prevented, do not implement face matching, and do not claim legal certification/GDPR compliance based on draft pages.
- Do not expose secrets, personal data or private photos in Git, logs, demos or documentation.
