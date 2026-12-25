# Security status

## Local protections

- Scrypt password hashes for newly registered users and legacy password upgrade on successful login.
- HMAC-signed, HTTP-only, SameSite Strict session cookies; current user roles are fetched from SQLite for each page/API authorization check.
- Login failure throttling keyed by a hash of the client-address/email pair.
- Zod validation for login and registration inputs; registration verification tokens are stored as SHA-256 hashes and expire after 24 hours.
- Workflow writes require a same-host Origin and authenticated role where applicable; customer data queries are scoped by the authenticated customer ID.
- Registration and public contact submissions return unavailable in production.

## Important limitations

- This is not a security certification or an authorization to handle tax data.
- No MFA, managed identity, central session revocation, production secret rotation, managed database, encrypted backups, mature audit monitoring, incident response, or retention/deletion controls.
- SQLite and a local session secret are development-only. Never expose the local server/database or commit secrets.
- Document uploads are disabled because secure private storage and malware scanning are absent.
- Tax preparation, payment, e-signature, filing, and external email providers are not integrated.
- Business/legal disclosures and operational procedures require independent review.

## Credential hygiene

Never paste a GitHub token or other credential into chat or source. If a token was exposed, revoke it in the provider dashboard and use a credential manager or approved secret store instead.
