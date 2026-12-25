# Route map

`/` is the public homepage. `/login` and `/register` are the local authentication screens. `/verify-email?token=...` consumes a one-time development verification link and redirects to login.

## Public

`/about`, `/services`, `/how-it-works`, `/checklist`, `/faq`, `/contact`, `/privacy`, `/terms`, and `/security`.

`/contact` saves a local-only inquiry. Legal and security pages are drafts/information for review, not approved production disclosures.

## Customer (customer role)

`/dashboard`, `/profile`, `/filings`, `/new-filing`, `/questionnaire`, `/documents`, `/messages`, `/referrals`, `/filing-review`, `/authorization`, `/payments`, `/notifications`, `/account-settings`, and `/help`.

Profile, filing creation, questionnaire, secure-message, referral-ledger viewing, and support-request actions persist local records. `/documents` is disabled. The remaining screens are content previews unless explicitly noted.

## Staff (tax preparer or reviewer; some content links are preview-only)

`/workspace`, `/queue`, `/review`, `/preparation`, `/quality-review`, `/file-confirmation`, and `/tasks`.

These are fictional-content previews. Role gates protect the pages, but their queue/review actions are not persisted as professional decisions.

## Administration (administrator or super-administrator)

`/admin`, `/customers`, `/staff`, `/leads`, `/referral-admin`, `/reports`, `/audit`, and `/content`.

Lead status/assignment/appointment notes and referral campaign/review/credit actions persist locally. Other pages remain fictional-content previews; they do not manage real customers or staff and do not expose real operational metrics.
