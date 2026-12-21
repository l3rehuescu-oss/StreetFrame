# STREETFRAME

STREETFRAME is a self-hostable marketplace starter for independent street photographers. It includes a Node.js server, private local photo storage, SQLite persistence, photographer approval, private session-code galleries, watermarked previews, order/package validation, verified Stripe webhook handling, and Stripe Connect integration points.

## Run locally

Requires Node.js 22.5 or later. No third-party account or API keys are needed to run the public site, register photographers, and exercise the photographer/admin workflow. Bootstrap an admin locally to approve photographers and enable session publishing.

```sh
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:3000. Photographer registrations require administrator approval before publishing. To bootstrap the first admin, set `STREETFRAME_ADMIN_EMAIL` and `STREETFRAME_ADMIN_PASSWORD` in `.env` before first startup. The password must be at least 12 characters. The bootstrap values are only used when the email is not already registered; no default admin credentials exist.

Local SQLite data and images are written under `data/` and `storage/`, outside the public web root. Gallery access expires after `GALLERY_RETENTION_DAYS` (30 by default); expiration hides the gallery but does not delete image files. Back up both directories. This single-node local backend is a functional development release, not a hardened, horizontally scaled production deployment.

## What works

- Photographer registration/login, password hashing, private sessions, approval/suspension, and admin account bootstrap.
- Photographer profile and private profile-photo management, one-time password recovery links, and English/Spanish public, customer-gallery, authentication and photographer-workspace UI.
- Photographer-owned sessions with cryptographically random codes (shown once at creation), JPEG batch upload, byte-for-byte original retention, distinct watermarked preview derivatives, and explicit gallery publishing.
- Code-protected customer galleries, preview-only access before purchase, exact package/selection validation, verified-webhook-only paid status, and paid-photo download authorization.
- Exact package prices: 1 photograph for €5, 3 for €10, 10 for €30, or the complete session (~40 photographs) for €50. Prices and the 10%/90% split are validated and calculated on the server in cents.
- Stripe Checkout and Connect Express account-link integration, destination charges, application fees, idempotent signed webhooks, payment failure/cancellation/refund/dispute handling, charge processing-fee reconciliation when Stripe supplies the balance transaction, and payout event tracking. Checkout remains unavailable unless **both** Stripe secrets are configured.
- Basic privacy, terms, support, activity, sales, and storage views.
- Admin-configurable support email, default language, gallery-retention and deletion-grace periods; expired/archived photo files can be reviewed and manually purged without removing order history.

## Stripe setup

Create a Stripe platform account and enable Connect. Configure `STRIPE_SECRET_KEY` with a test-mode secret and `STRIPE_WEBHOOK_SECRET` from a webhook endpoint that forwards events to `/api/stripe/webhook` (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`, `transfer.created`, `transfer.reversed`, `payout.created`, `payout.paid`, `payout.failed`, `account.updated`). Set `BASE_URL` to the public HTTPS origin and `COOKIE_SECURE=true` before creating Checkout sessions. Configure Connect for Spain and confirm Stripe's current country/capability requirements. Test end-to-end in Stripe test mode before enabling live credentials.

The connected photographer receives the destination charge less a 10% application fee; processing fees are charged according to Stripe's configuration and recorded when Stripe provides the associated balance transaction. Payout events are tracked, but payout balances and completed payouts are not fully reconciled. No credentials are included in this project. A successful browser redirect never marks an order paid; only a valid Stripe webhook does.

Password recovery email delivery requires `RESEND_API_KEY` and `STREETFRAME_FROM_EMAIL`. The English and Spanish catalogs are checked for matching keys and interpolation placeholders by the test suite. Remaining English-only text is limited to some browser confirmation/error messages and draft legal content.

## Production work still required

- **Intentionally not included in this local release:** managed PostgreSQL/Supabase, database and object-storage Row Level Security, cloud private object storage, production hosting, and horizontal scaling. Current data isolation is enforced in this Node server's SQLite queries; this is not a deployed Supabase/RLS system.
- Configure persistent, encrypted secret management, HTTPS, secure cookies, distributed rate limiting, malware/content scanning, backups, monitoring and operational alerting.
- Complete Stripe payout reconciliation/exception handling and validate charge-fee reconciliation against live test-mode events.
- Configure and verify Resend email delivery, account verification, and support contact details.
- Complete GDPR/consumer-law review, retention/deletion decisions, accessibility and security testing. Privacy/terms pages are drafts, not compliance or legal-readiness claims.

## Tests

```sh
npm test
```

Tests exercise the server-side package/commission rules, code entropy/uniqueness, webhook signature verification, auth boundaries, end-to-end local gallery and upload flows, email delivery behavior, and English/Spanish catalog parity.
