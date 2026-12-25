# Protaxfiler

Local development implementation of a secure tax filing and customer management platform.

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000.

### Demo login
- Customer: `demo@protaxfiler.test` / `demo`
- Staff/admin demo accounts are also seeded with `demo` passwords.

## Validation

```bash
npm run lint
npm run build
```

## Data

The local SQLite database is stored at `data/protaxfiler.sqlite`. All seed users and filing records are synthetic and are for local testing only. Never use real customer or tax information.

## Production status

This is a local implementation foundation, not production-ready tax-filing infrastructure. Managed PostgreSQL, external authentication, MFA, private object storage, malware scanning, email, payments, e-signature and IRS filing integrations require approved vendors and credentials.
