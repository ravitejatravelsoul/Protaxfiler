# Phase 3 QA record

## Automated checks

The targeted local verification suite is:

| Check | Command | Result |
|---|---|---|
| Unit/schema/scanner/persistence | `npm test` | 4 tests passed |
| Browser workflows | `npm run test:e2e` | 2 Playwright tests passed |
| ESLint | `npm run lint` | Passed |
| TypeScript | `npx tsc --noEmit` | Passed |
| Production build | `npm run build` | Passed |
| Production dependency audit | `npm audit --omit=dev` | 0 vulnerabilities |
| Full dependency audit | `npm audit` | 0 vulnerabilities |

The Playwright web server uses `localhost:3100`, a separate `.next-e2e` build directory, and a process-specific temporary database and data root. It does not use the default local SQLite database. Traces and JSON results are available in ignored `test-results/` after running the suite.

## Browser and workflow coverage

The E2E suite uses independent browser contexts for two synthetic customers and the preparer, reviewer, administrator, and referrer. It verifies:

- Customer registration, verification link consumption, login, filing creation for multiple years, duplicate filing rejection, questionnaire persistence, and tenant isolation.
- Questionnaire refresh/resume with spouse, dependent, and conditional self-employment/rental answers; SQLite application, questionnaire, and household records survive closing and reopening the database.
- Role-scoped staff assignment, denial for an unassigned preparer, document request/response, content/size rejection, authorized review, prepared-return self-approval denial, independent review, replacement/version handling, and customer review receipt.
- Referral attribution, administrator qualification/approval, referrer credit redemption, and duplicate-redemption rejection.
- Lead creation and administrator updates, support request creation/read, login rate limiting, MFA setup/confirmation, password recovery, session revocation, and local invoice view.
- Homepage and customer portal desktop/mobile navigation with horizontal-overflow checks; screenshots of the homepage, customer workflow, documents, reviewer, administrator, and staff workspaces.

The app was independently opened in the browser as a user-facing UI check; automated Playwright coverage is the repeatable acceptance evidence. Screenshots are linked from `index.html`. Screenshots contain synthetic/local data only.

## Security checks and boundaries

- Invalid document content and oversized uploads are rejected. Antivirus verdict parsing accepts only explicit clean reports; infected or ambiguous results block publication.
- Tests cover database tenant constraints and unique referral redemption, cross-customer/year denial, unassigned staff denial, and role-separated reviewer approval.
- Quarantine/storage logic is fail-closed if scanning is unavailable. No claim of complete PDF parsing, production antivirus certification, penetration testing, or compliance approval is made.
- No live email, payment, tax preparation, legal authorization, IRS/state submission, or public deployment was used.

## Browser screenshots

- Homepage desktop and mobile: `screenshots/homepage-desktop.png`, `screenshots/homepage-mobile.png`.
- Customer workflow desktop/mobile: `screenshots/customer-dashboard-workflow.png`, `screenshots/customer-dashboard-mobile.png`.
- Questionnaire, documents, return review: `screenshots/customer-questionnaire.png`, `screenshots/customer-documents.png`, `screenshots/customer-return-review.png`.
- Preparer, reviewer, administrator, invoices: `screenshots/staff-workspace.png`, `screenshots/reviewer-workspace.png`, `screenshots/administrator-workspace.png`, `screenshots/customer-invoices.png`.

## Not covered or externally blocked

- No authorized staging URL was available, so no staging deployment was tested.
- External email/MFA delivery, payments, e-signatures, tax calculations/return generation, IRS/state submission, production managed storage/scanning, and security/compliance certification require approved external infrastructure and independent review.
- Browser validation is on the installed local Chromium/Playwright environment. Cross-browser and accessibility certification are not claimed.
