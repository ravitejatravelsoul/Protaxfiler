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
| `referral-friends.webp` | Homepage referrals, customer referral page |

Derived from the supplied logo: `logo-protaxfiler-trimmed.png` (transparent margins removed) and `app/favicon.ico`, `app/icon.png`, `app/apple-icon.png` (the document-and-arrow mark).

The people in the images are AI-generated and fictional; they are not staff or clients. Check the logo for trademark suitability before any commercial launch.

## Design system

Midnight Navy `#10243A`, Financial Teal `#008D82`, Soft Mint `#DDF5EF`, Warm Ivory `#F8F6F0`, White. Buttons and small teal text use a darker teal (`#00766D`) because `#008D82` on white is below a 4.5:1 contrast ratio. Headings use Fraunces and text uses Manrope, both self-hosted (SIL Open Font License).

## Choices that need the owner's confirmation

- **International services** are not in the existing service configuration. The homepage shows the situation and its photograph but says it is not yet a confirmed service.
- **"Discover your potential tax savings"** is the supplied headline. The application does not calculate tax or savings; the banner above the hero says so.
- **Referrals** has no separate public page. The homepage section leads to the signed-in referral page, and no reward is promised.
- Service descriptions are samples until the company confirms offerings.

## Removed

Fictional sample cards on the staff screens and the administration overview, which sat beside real records, and the sidebar that repeated the top navigation.

## Refund example

Three fixed fictional examples, labelled as illustrative. It counts up, changes every 6.5 seconds, can be paused, and shows final values without movement when reduced motion is requested. It is not a calculator.

## Verification

`tests/e2e/ui.spec.ts` covers: every public and authentication route at 390, 820 and 1440 pixels (logo, credits, images, no sideways scroll, no console errors), image and favicon loading, homepage link destinations, keyboard use of the mobile menu, the refund animation, reduced motion, the journey animation, and customer, staff and administrator screens at phone width.

These are Chromium checks. Other browsers, real devices and screen readers were not tested.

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
