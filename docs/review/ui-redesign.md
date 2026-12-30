# Branding and website redesign

UI and branding only. No API, database, authorization or document-handling code changed. All content shown is fictional and production activation remains blocked.

## Assets

Supplied under `public/images/protaxfiler/`:

| File | Used on |
|---|---|
| `logo-protaxfiler.png` | Source for the two derived files below |
| `hero-tax-confidence.webp` | Homepage hero, registration, About |
| `service-individual.webp` | Homepage services, How it works |
| `service-business.webp` | Homepage services, Services |
| `service-international.webp` | Homepage services |
| `consultation.webp` | Homepage consultation, Contact, sign-in, recovery, invitation, MFA |
| `referral-friends.webp` | Homepage referrals, public referral page (`/refer-a-friend`) |

Derived from the supplied logo: `logo-protaxfiler-trimmed.png` (transparent margins removed) and `app/favicon.ico`, `app/icon.png`, `app/apple-icon.png` (the document-and-arrow mark).

The people in the images are AI-generated and fictional; they are not staff or clients. Check the logo for trademark suitability before any commercial launch.

## Design system

Midnight Navy `#10243A`, Financial Teal `#008D82`, Soft Mint `#DDF5EF`, Warm Ivory `#F8F6F0`, White. Buttons and small teal text use a darker teal (`#00766D`) because `#008D82` on white is below a 4.5:1 contrast ratio. Headings use Fraunces and text uses Manrope, both self-hosted (SIL Open Font License).

## Choices that need the owner's confirmation

- **International services** are not in the existing service configuration. The homepage shows the situation and its photograph but says it is not yet a confirmed service.
- **"Discover your potential tax savings"** is the supplied headline. The application does not calculate tax or savings; the banner above the hero says so.
- **Referrals** has a public page at `/refer-a-friend`. It promises no reward or amount.
- Service descriptions are samples until the company confirms offerings.

## Removed

Fictional sample cards on the staff screens and the administration overview, which sat beside real records, and the sidebar that repeated the top navigation.

## Portals

Customer, staff and administrator screens share one frame (`components/portal/PortalShell.tsx`): navigation by role, breadcrumbs, notifications and an account menu. Server-side access checks are unchanged.

- Customer progress is the share of six requirements met from stored records, not a stored percentage.
- Staff and administrator figures are read-only queries under the existing row-level security.
- Migration `0013_customer_portal_reads.sql` adds two read-only functions: the assigned preparer's name for a customer's own filings, and the open referral campaign's name, terms and qualifying event (never the reward value).
- Referrers see a referred person's first name and last initial only.
- The SQLite demo shows fewer figures: it records no read state for messages, and no referral campaign conditions, support or lead breakdowns on the overview.
- Actions that remove access or money records now ask for confirmation.

The footer credit is "Teja's Development".

## Refund example

Three fixed fictional examples, labelled as illustrative. It counts up, changes every 6.5 seconds, can be paused, and shows final values without movement when reduced motion is requested. It is not a calculator.

## Verification

`tests/e2e/ui.spec.ts` covers public and sign-in routes at 360, 390, 768, 820, 1024 and 1440 pixels, with an automated accessibility scan (axe, WCAG A/AA) at 390 and 1440. `tests/e2e/postgres-portal.spec.ts` builds synthetic records and checks every portal screen at five widths, the same scan, keyboard use and where summaries lead. Screenshots from it are in [screenshots/final/](./screenshots/final/).

Chromium runs every suite. Firefox and WebKit run the public, profile, portal, and selected PostgreSQL workflows in CI, including the complete support lifecycle. The support lifecycle also passed locally in Firefox. Local WebKit started on Windows but timed out during staff-invitation setup before reaching that workflow, so its support result is verified in CI. Real devices and screen readers were not tested.

Regenerate screenshots with a demo server on port 3200: `node scripts/capture-ui.mjs after`.

## Before and after

Desktop and mobile captures of 20 screens: [before](./screenshots/redesign/before/) and [after](./screenshots/redesign/after/).

| Screen | Before | After |
|---|---|---|
| Home | [desktop](./screenshots/redesign/before/desktop-home.jpg), [mobile](./screenshots/redesign/before/mobile-home.jpg) | [desktop](./screenshots/redesign/after/desktop-home.jpg), [mobile](./screenshots/redesign/after/mobile-home.jpg) |
| Services | [desktop](./screenshots/redesign/before/desktop-services.jpg) | [desktop](./screenshots/redesign/after/desktop-services.jpg) |
| Sign in | [desktop](./screenshots/redesign/before/desktop-login.jpg) | [desktop](./screenshots/redesign/after/desktop-login.jpg) |
| Customer dashboard | [desktop](./screenshots/redesign/before/desktop-dashboard.jpg) | [desktop](./screenshots/redesign/after/desktop-dashboard.jpg) |
| Staff workspace | [desktop](./screenshots/redesign/before/desktop-workspace.jpg) | [desktop](./screenshots/redesign/after/desktop-workspace.jpg) |
| Administration | [desktop](./screenshots/redesign/before/desktop-admin.jpg) | [desktop](./screenshots/redesign/after/desktop-admin.jpg) |
