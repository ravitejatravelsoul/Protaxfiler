# Protaxfiler

Local development prototype for tax-preparation workflow review. It is not approved for production or real taxpayer data.

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000.

### Local demo accounts

All seeded accounts use the password `demo`:

- Customer: `demo@protaxfiler.test`
- Preparer: `preparer@protaxfiler.test`
- Reviewer: `reviewer@protaxfiler.test`
- Administrator: `admin@protaxfiler.test`

Demo accounts are synthetic and are rejected in production.

## Review the navigation and sample flows

Use the public navigation and sign in with a role-specific account to explore:

- Public pages: `/about`, `/services`, `/how-it-works`, `/checklist`, `/faq`, `/contact`, `/privacy`, `/terms`, `/security`
- Customer flow: `/dashboard` → `/profile` or `/filings` → `/new-filing` → `/questionnaire` → `/documents` → `/messages` → `/referrals` → `/filing-review` → `/authorization` → `/payments`
- Staff flow: `/workspace` → `/queue` → `/review` → `/preparation` → `/quality-review` → `/file-confirmation`
- Admin flow: `/admin` → `/customers`, `/staff`, `/leads`, `/referral-admin`, `/reports`, `/audit`, `/content`

Profile, filing, questionnaire, secure-message, and public inquiry forms save local demo data. Other pages and actions are still content-only previews. No email is sent. Document upload is disabled because private quarantine storage and malware scanning are not configured. Payment processing, e-signature, return calculation, e-filing, and external tax-authority integrations are not implemented. Never use real customer information or tax documents.

## Validation

```bash
npm run lint
npm run build
```

The SQL schema is applied from ordered files in `migrations/`. Startup also applies compatibility additions for older local databases.

## Data

The local SQLite database is stored outside the project at `~/.protaxfiler/protaxfiler.sqlite` so Next.js does not watch the database's changing SQLite journal files. Set `PROTAXFILER_DB_PATH` to choose another location. Set `PROTAXFILER_DATA_DIR` to choose the local data directory (including the development session-signing secret). Set `SESSION_SECRET` to a random value of at least 32 characters in production. Registration and public inquiry persistence are available only in local development; `ENABLE_LOCAL_WORKFLOWS=false` disables those local operations. All seed users and filing records are synthetic and are for local testing only.

## Production status

This is a local implementation foundation, not production-ready tax-filing infrastructure. External authentication and MFA, private object storage and malware scanning, email delivery, payment processing, e-signature, return calculation, audit/retention controls, and IRS/state filing integrations require approved providers, legal review, security review, and operational procedures. Do not expose the local database or the demo credentials to the internet.

## Review package

See [`docs/review/index.html`](./docs/review/index.html) for the status, route map, QA evidence, and security limitations for reviewers.
