# Local review guide

## Start the app

From the project root, run `npm install` and `npm run dev`, then open `http://localhost:3000`. The application may choose another port if 3000 is already occupied.

## Demo logins

All seeded demo accounts use password `demo`:

| Role | Email |
|---|---|
| Customer | `demo@protaxfiler.test` |
| Preparer | `preparer@protaxfiler.test` |
| Reviewer | `reviewer@protaxfiler.test` |
| Administrator | `admin@protaxfiler.test` |

Use a separate sign-in for each role. Server-side page and API checks enforce the demo role boundary. Demo identities and the sample content are synthetic.

## Customer journey

Sign in as the customer, visit **My profile** and save fictional details, open **My tax filings** and create a filing, save questionnaire answers, and save a secure-message record. These selected writes persist to the local SQLite database. The message does not send an email or reach a professional outside the local demo.

Public contact saves a synthetic lead locally. The form does not send an email or initiate a consultation.

## Intentionally unavailable

Document uploads are disabled. There is no private quarantine object store or malware scanner, so no document can be transferred or reviewed. Payment, e-signature, tax calculations, return generation, electronic filing, and external email are also not connected. Admin/staff dashboards and most cards remain visual examples, not operational workflows.

## Data location and clean review state

By default, SQLite and the development session secret are kept in `~/.protaxfiler/`, outside the project tree. `PROTAXFILER_DB_PATH` and `PROTAXFILER_DATA_DIR` can point to a separate local test directory. Do not use production or real customer data.
