# Portal content redesign and user acceptance

Local development only. Synthetic data throughout. No real filing, tax calculation or payment.

## Staff case workspace

The case is split into tabs (Overview, Personal & household, Questionnaire, Income & deductions,
Documents, Requests, Return & review, Messages, Tasks & history). Stored JSON is shown as labelled
text. Phone, street address and identifier-like fields are masked until the viewer chooses to show
them, and identifier-like numbers typed into free text are hidden. Masking is presentation only:
authorised staff receive the data and can reveal it.

In PostgreSQL mode a customer's profile stays private to the customer and is not copied into the
filing, so the Personal tab shows the household and says why profile details are absent. Giving
assigned staff read access to profile details would be a permission change and needs an owner
decision. The SQLite demo copies the profile into the filing when it is created.

## Customer screens

- Profile: grouped sections, completion bar, field messages, unsaved-change indicator. Saved with a button.
- Questionnaire: four steps; changes are saved when moving between steps. Read-only after submission.
- Documents: checklist from the questionnaire answers, requests to act on, upload, history.
- Return review: progress through preparation, quality review, your review and receipt.
- Invoices: summary figures, next step, settlement progress, breakdown and ledger table per invoice.
- Referrals: next step and a three-stage indicator on each sign-up.
- Support: plain next-step text, status indicators, shared form styling.

## Appointment contact names

Migration `0014_appointment_contact_names.sql` adds `app_appointment_contacts()`. A preparer or
reviewer receives only the contact name, and only for their own appointments that are scheduled and
not over. Lead rows, notes and history remain administrator-only. Positive and negative cases are in
`tests/postgres-business.integration.mjs`.

## Acceptance journey

`tests/e2e/postgres-acceptance.spec.ts` drives registration, MFA, profile, questionnaire, documents,
assignment, case review, requests, messages, return review and correction, support, invoices,
referrals, appointments and permissions through the screens. The first super-administrator is
provisioned from the command line, which has no screen by design, and the database is read only to
confirm results. It also scans each captured screen for serious or critical WCAG A/AA findings and
sideways scrolling at 1440 and 390 pixels. Screenshots are in `screenshots/acceptance/`.

## Limits

No physical devices or screen readers were used. Automated scans do not establish accessibility
conformance. Production remains blocked pending hosted infrastructure, an email provider,
identity-verification policy and independent security and legal review.
