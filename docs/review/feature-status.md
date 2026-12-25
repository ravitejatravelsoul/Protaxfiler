# Feature status

## Implemented for local workflow review

- SQLite persistence outside the watched project folder, with ordered SQL migrations and compatibility additions for the older local database.
- Local password hashing with scrypt, signed HTTP-only SameSite cookies, database-backed role lookup, login throttling, audit rows, and local demo account rejection in production.
- Registration with input validation, unique email handling, generated referral code, referral attribution when a campaign is active, and one-time expiry-bound local email verification.
- Authenticated role gates for customer, staff, and administrator screens.
- Persistent customer profile, filing creation, questionnaire answers, message and support records, public inquiries, lead management, referral campaigns, referral qualification and local credit ledger, and read views for customer/admin records.
- Production-only configuration checks; registration/public inquiries are disabled in production until approved delivery workflows exist.

## Preview-only or incomplete

- Most staff pages, admin reports, queue actions, invoice management, and account settings.
- Lead appointments are local records only; no calendar/email invitation is sent. Referral decisions and credits require administrator review; local ledger entries are not payments.
- The workflow schema includes structures intended for later work; schema presence does not mean the corresponding user flow is operational.
- Profile collection is deliberately limited to basic fictional contact fields. No SSNs, identity documents, or tax documents should be entered.

## Disabled pending required integrations

- Document upload/review: no private quarantine storage or malware scanning.
- Email delivery: verification links are captured locally and shown only in the development flow.
- Payments, e-signatures, tax calculations, return generation, and IRS/state e-filing.
- Production deployment, real customer onboarding, or real business operations.
