# QA record

## Automated checks

- `npm run lint` — passed.
- `npm run build` — passed; Next.js compiled and type-checked the application.
- `npm test` — passed; the ordered SQLite migrations and foreign-key integrity are tested.
- No automated API integration or browser test suite is configured yet.

## Manual browser checks

- Homepage loaded at `http://localhost:3000`.
- Customer demo login succeeded and navigated to the customer dashboard.
- Customer dashboard showed database-derived filing state and no longer fabricated uploaded documents, invoice balance, message count, or assigned professional.
- Customer profile route loaded while authenticated.
- Synthetic registration, local verification-link consumption, and login succeeded end to end in the browser.
- Synthetic filing creation, questionnaire save, secure-message save/read, and public inquiry save succeeded in the browser; QA records were removed afterward.
- Referral campaign creation, attributed registration, administrator qualification/credit approval, and the customer-visible local ledger entry succeeded in the browser.
- Synthetic inquiry creation, administrator lead status/assignment/appointment update, and customer support-request creation succeeded in the browser.
- Preparer login reached the staff workspace; a preparer visiting the admin route returned to the authorized staff workspace.
- Administrator login reached the admin overview; an administrator visiting the customer profile route returned to the authorized admin overview.
- During the first login attempt, the existing SQLite audit schema caused a server error (`audit_logs.details_json` was missing). Compatibility logic was added for that legacy column and legacy application filing fields; login then succeeded against the existing local database.
- The synthetic referral account/campaign/referral/ledger, lead, support request, and their test audit rows were removed after verification; the seeded demo customer and unrelated local data remain.

## Not yet verified

- Staff/admin role isolation for every route and API; only representative protected pages and workflow/API paths were checked.
- Upload security, because upload is intentionally disabled.
- Accessibility, cross-browser behavior, load/security testing, and production integrations.
