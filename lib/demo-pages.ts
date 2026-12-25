export type DemoLink = {
  label: string;
  href: string;
};

export type DemoCard = {
  title: string;
  body: string;
  status?: string;
  href?: string;
  action?: string;
};

export type DemoPageContent = {
  group: "public" | "customer" | "staff" | "admin";
  title: string;
  eyebrow: string;
  description: string;
  cards: DemoCard[];
  links?: DemoLink[];
  fields?: string[];
  submitLabel?: string;
  notice?: string;
};

export const demoPages: Record<string, DemoPageContent> = {
  about: {
    group: "public", eyebrow: "About Protaxfiler", title: "Tax support with a human touch",
    description: "We help individuals and small businesses organize tax information and work through preparation with a tax professional.",
    cards: [
      { title: "A clear process", body: "See what is needed, what has been received, and what comes next." },
      { title: "A secure workspace", body: "The customer portal is designed to keep filing conversations and document tasks together." },
      { title: "Professional review", body: "Tax information is collected for review by a tax professional; the demo does not calculate tax outcomes." },
    ],
  },
  services: {
    group: "public", eyebrow: "Services", title: "Tax preparation support",
    description: "Explore the sample services in this design preview. Actual offerings and pricing require business configuration.",
    cards: [
      { title: "Individual and family returns", body: "Organize federal and state filing information, income documents, and dependent details.", href: "/register", action: "Get started" },
      { title: "Self-employed and contractors", body: "Collect business income and expense information for professional review.", href: "/register", action: "Get started" },
      { title: "Small business", body: "Keep business tax preparation tasks and supporting documents organized.", href: "/register", action: "Get started" },
      { title: "Prior-year and amended returns", body: "Keep each tax year and return type in its own filing workspace.", href: "/register", action: "Get started" },
      { title: "Tax consultation", body: "Use secure portal messaging to coordinate questions with your tax professional.", href: "/contact", action: "Contact us" },
    ],
  },
  "how-it-works": {
    group: "public", eyebrow: "How it works", title: "A step-by-step filing experience",
    description: "The sample customer journey shows how information moves through a professional review workflow.",
    cards: [
      { title: "1. Create your account", body: "Set up your portal profile and start a filing for the tax year you need.", href: "/register", action: "Create account" },
      { title: "2. Share information", body: "Complete a guided questionnaire and add the requested supporting documents.", href: "/questionnaire", action: "View questionnaire" },
      { title: "3. Professional review", body: "A tax professional reviews submissions and can request additional information.", href: "/workspace", action: "See staff workspace" },
      { title: "4. Review and coordinate", body: "Review a prepared return and follow the next steps for filing authorization.", href: "/filing-review", action: "View review flow" },
    ],
  },
  checklist: {
    group: "public", eyebrow: "Tax document checklist", title: "Gather the documents that may apply",
    description: "This general checklist is informational only. Your preparer will confirm which documents are appropriate for your situation.",
    cards: [
      { title: "Income", body: "W-2s, 1099s, unemployment statements, retirement forms, and self-employment records." },
      { title: "Deductions and credits", body: "Education statements, mortgage interest, charitable contribution records, and eligible expense receipts." },
      { title: "Family and identity", body: "Dependent details, prior-year return, and any identity documents specifically requested." },
      { title: "Special situations", body: "Rental, investment, foreign income, or business records when applicable." },
    ],
    links: [{ label: "Open the secure demo documents page", href: "/documents" }],
  },
  faq: {
    group: "public", eyebrow: "FAQ", title: "Frequently asked questions",
    description: "Common questions about using the Protaxfiler sample portal.",
    cards: [
      { title: "Can I save and return later?", body: "Selected local demo workflows save fictional profile, filing, questionnaire, message, support, and lead data to SQLite outside the project folder." },
      { title: "Are tax documents uploaded in this demo?", body: "No. Upload is disabled because private quarantine storage and malware scanning are not configured." },
      { title: "Does this calculate my refund?", body: "No. This prototype does not calculate refunds, tax liability, or filing eligibility." },
      { title: "Is this ready for real tax information?", body: "No. Use fictional data only. Production security and legal reviews are still required." },
    ],
  },
  contact: {
    group: "public", eyebrow: "Contact", title: "How can we help?",
    description: "This local-only form saves fictional inquiry data to the development database. Do not enter real personal, financial, or tax information.",
    fields: ["Your name", "Email address", "How can we help?"],
    submitLabel: "Save local inquiry",
    notice: "This creates a local demo lead only; it does not send email or contact anyone.",
    cards: [{ title: "Prefer the customer portal?", body: "Secure messages belong inside the authenticated portal, not ordinary email.", href: "/messages", action: "Open demo messages" }],
  },
  privacy: {
    group: "public", eyebrow: "Privacy", title: "Privacy notice — draft",
    description: "This sample notice is incomplete and must be reviewed and approved by the business and qualified legal counsel before production.",
    cards: [
      { title: "Information collected", body: "A production service should collect only information necessary to provide its services and meet legal obligations." },
      { title: "How information is used", body: "Use, disclosure, consent, retention, and deletion rules must be documented and approved for the real service." },
      { title: "Your choices", body: "Production account access, correction, retention, and deletion procedures still need to be defined." },
    ],
    notice: "DRAFT — not legal advice and not approved for production use.",
  },
  terms: {
    group: "public", eyebrow: "Terms", title: "Terms of service — draft",
    description: "These sample terms are placeholders and require business and legal review before use.",
    cards: [
      { title: "Service scope", body: "The actual engagement scope, fees, responsibilities, and service limitations must be agreed in writing." },
      { title: "Tax preparation", body: "The demo provides no tax advice, calculations, return preparation, or filing service." },
      { title: "Electronic authorization", body: "A basic portal acknowledgement is not a legally valid tax filing authorization." },
    ],
    notice: "DRAFT — not legal advice and not approved for production use.",
  },
  security: {
    group: "public", eyebrow: "Security", title: "Security information",
    description: "This design preview must not be used to submit real financial or tax information.",
    cards: [
      { title: "Local demo only", body: "Sample screens and demo data are provided to review navigation and visual design." },
      { title: "Not production security", body: "Production authentication, MFA, role authorization, private file storage, malware scanning, encryption key management, and monitoring are not complete." },
      { title: "Use fictional information", body: "Never enter real SSNs, tax documents, account passwords, or customer information." },
    ],
    notice: "Do not enter real customer data in this preview.",
  },
  profile: {
    group: "customer", eyebrow: "Customer portal", title: "My profile",
    description: "Save basic fictional profile details to the local demo database. Sensitive taxpayer identifiers are intentionally not collected.",
    cards: [],
    fields: ["First name", "Last name", "Email address", "Phone number", "Occupation"],
    submitLabel: "Save local profile",
    notice: "Local demo only. Do not enter real personal or tax information.",
  },
  filings: {
    group: "customer", eyebrow: "Customer portal", title: "My tax filings",
    description: "Each tax year has a separate filing workspace and independent document checklist.",
    cards: [],
    links: [{ label: "Start a new tax year", href: "/new-filing" }],
  },
  "new-filing": {
    group: "customer", eyebrow: "New filing", title: "Start a tax filing",
    description: "Create a local filing workspace for a prior, current, or amended return.",
    fields: ["Tax year", "Filing type", "Federal or state"],
    submitLabel: "Create local filing",
    notice: "Fictional demo data only. This does not prepare or file a tax return.",
    links: [{ label: "Continue to questionnaire", href: "/questionnaire" }, { label: "Back to filings", href: "/filings" }],
    cards: [{ title: "Keep tax years separate", body: "Documents and questionnaire responses should not be automatically mixed across tax years." }],
  },
  questionnaire: {
    group: "customer", eyebrow: "Filing workflow", title: "Tax questionnaire",
    description: "Guided information collection for professional review. This demo does not give tax advice or determine tax outcomes.",
    cards: [
      { title: "Filing information", body: "Filing status, household changes, and residency information." },
      { title: "Income", body: "Employment, self-employment, investment, rental, retirement, and other income." },
      { title: "Deductions and credits", body: "Education, healthcare, mortgage, charitable giving, and other applicable information." },
      { title: "Dependents", body: "Household members and details relevant to the tax year." },
    ],
    fields: ["Tax year", "Filing status", "Income sources", "Notes for your preparer"],
    submitLabel: "Save local answers",
    links: [{ label: "Next: add documents", href: "/documents" }],
    notice: "Answers are saved to the local demo database. Never enter real tax information.",
  },
  "filing-review": {
    group: "customer", eyebrow: "2025 filing", title: "Review prepared return",
    description: "A sample prepared-return review screen. No tax return is calculated or attached in this design preview.",
    cards: [
      { title: "Federal return · TEST DATA", body: "Sample draft prepared-return record for customer review.", status: "Ready for review" },
      { title: "State return · TEST DATA", body: "Sample record for an associated state return.", status: "In preparation" },
      { title: "Review notes", body: "Check names, filing details, and included documents with your tax professional before any real-world approval.", status: "Action required" },
    ],
    submitLabel: "Acknowledge demo review",
    links: [{ label: "Continue to authorization information", href: "/authorization" }, { label: "Ask for a correction", href: "/messages" }],
    notice: "This preview acknowledgement is not a legally valid IRS e-file authorization or electronic signature.",
  },
  authorization: {
    group: "customer", eyebrow: "2025 filing", title: "Filing authorization steps",
    description: "This page explains the sample next step only. An approved electronic signature and e-file authorization provider is not connected.",
    cards: [
      { title: "Review the return", body: "Use the secure review step to discuss corrections with your preparer.", href: "/filing-review", action: "Review return" },
      { title: "Complete approved authorization", body: "A real filing requires the appropriate validated authorization process before any e-filing.", status: "Not available in demo" },
      { title: "Track filing confirmation", body: "No returns are sent to a tax authority from this application preview.", href: "/filings", action: "View filing history" },
    ],
    notice: "Do not treat any sample checkbox, acknowledgement, or screen in this preview as legal consent or filing authorization.",
  },
  documents: {
    group: "customer", eyebrow: "Customer portal", title: "Documents",
    description: "Document upload is unavailable. No files are uploaded, scanned, or stored in this demo.",
    cards: [],
    fields: ["Document category", "Tax year", "Choose file"],
    submitLabel: "Upload document",
    links: [{ label: "Continue to filing questionnaire", href: "/questionnaire" }],
    notice: "Private quarantine storage and malware scanning are not configured. Upload is disabled.",
  },
  messages: {
    group: "customer", eyebrow: "Customer portal", title: "Secure messages",
    description: "Send and review fictional secure-message records for a filing with an assigned professional. Production email notifications should never contain sensitive tax details.",
    cards: [],
    fields: ["Write a secure demo message"],
    submitLabel: "Save local message",
    notice: "Messages are stored locally and are not emailed or delivered outside this demo.",
  },
  payments: {
    group: "customer", eyebrow: "Customer portal", title: "Payments and invoices",
    description: "Sample invoice information only. No payment method is connected and no payment can be processed.",
    cards: [
      { title: "Invoice #DEMO-2025-001", body: "Sample preparation service · Balance $325.00.", status: "Outstanding", action: "Review invoice" },
      { title: "Payment methods", body: "No payment provider is connected in this demo.", status: "Not configured" },
    ],
    notice: "Do not enter card or bank details.",
  },
  referrals: {
    group: "customer", eyebrow: "Customer portal", title: "Refer a friend",
    description: "View your local demo referral code, attributed sign-ups, and any approved demo credits.",
    cards: [],
    notice: "Referral credits are local ledger entries only and are not cash, payments, or a promise of a business reward.",
  },
  notifications: {
    group: "customer", eyebrow: "Customer portal", title: "Notifications",
    description: "Sample in-app notification history for the current filing.",
    cards: [
      { title: "Document requested", body: "Your preparer requested a 1098-T if applicable.", status: "Today", href: "/documents", action: "Review documents" },
      { title: "Secure message received", body: "Jordan Lee sent you a message about your filing.", status: "Yesterday", href: "/messages", action: "Open message" },
      { title: "W-2 accepted", body: "Your sample W-2 document was marked accepted.", status: "Dec 20" },
    ],
  },
  "account-settings": {
    group: "customer", eyebrow: "Customer portal", title: "Account settings",
    description: "Security settings are a visual preview only. No MFA enrollment or recovery method is connected.",
    cards: [
      { title: "Password", body: "Use a production password reset flow when identity verification is configured.", action: "Preview reset" },
      { title: "Multi-factor authentication", body: "Staff MFA and customer step-up authentication are not enabled in this demo.", status: "Not configured" },
      { title: "Sessions", body: "Session revocation and security history require production authentication.", status: "Demo only" },
    ],
  },
  help: {
    group: "customer", eyebrow: "Customer portal", title: "Help and support",
    description: "Create a local support request or contact your assigned professional through secure messages.",
    fields: ["Subject", "How can we help?"],
    submitLabel: "Save local support request",
    cards: [
      { title: "I need help with a document", body: "Ask your assigned professional through secure messages.", href: "/messages", action: "Open messages" },
      { title: "I need help with a filing", body: "Review your filing status and questionnaire.", href: "/filings", action: "View filings" },
    ],
    notice: "Support requests are stored only in this local demo. No email or external support ticket is sent.",
  },
  workspace: {
    group: "staff", eyebrow: "Tax professional workspace", title: "Preparer workspace",
    description: "Sample assigned queue for a tax preparer. Customer records are fictional.",
    cards: [
      { title: "Maria Thompson · 2025", body: "3 of 5 documents received · Information review in progress.", status: "Assigned", href: "/review", action: "Open review" },
      { title: "Taylor Morgan · 2025", body: "Questionnaire complete · Waiting on documents.", status: "Documents pending", href: "/queue", action: "View queue" },
    ],
    links: [{ label: "Open task list", href: "/tasks" }],
  },
  queue: {
    group: "staff", eyebrow: "Tax professional workspace", title: "Assigned customer queue",
    description: "Fictional cases shown to preview sorting and review states.",
    cards: [
      { title: "Maria Thompson", body: "2025 original federal and state · 3 documents to review.", status: "In preparation", href: "/review", action: "Review case" },
      { title: "Taylor Morgan", body: "2025 federal · Additional information requested.", status: "Waiting on customer", href: "/review", action: "Review case" },
      { title: "Sam Rivera", body: "2024 prior-year return · Ready for independent review.", status: "Quality review", href: "/review", action: "Review case" },
    ],
  },
  review: {
    group: "staff", eyebrow: "Tax professional workspace", title: "Customer and document review",
    description: "Sample review workspace for fictional customer records.",
    cards: [
      { title: "W-2 · TEST DATA", body: "Sample file record · Uploaded by customer · No actual file is attached.", status: "Pending review", action: "Accept sample" },
      { title: "1099-INT · TEST DATA", body: "Sample file record · Verify tax year and legibility.", status: "Pending review", action: "Request replacement" },
      { title: "1098-T · Requested", body: "Customer was asked to provide this if applicable.", status: "Awaiting customer", href: "/messages", action: "Message customer" },
    ],
    links: [{ label: "View customer message thread", href: "/messages" }, { label: "Go to checklist", href: "/checklist" }],
    notice: "Actions update only the visible demo state and are not recorded as real professional decisions.",
  },
  preparation: {
    group: "staff", eyebrow: "Tax professional workspace", title: "Return preparation checklist",
    description: "Sample preparation flow for a fictional tax application.",
    cards: [
      { title: "Information collected", body: "Sample profile and questionnaire available for professional review.", status: "Ready", href: "/questionnaire", action: "View questionnaire" },
      { title: "Income documents", body: "Confirm that each sample income item is represented in the application record.", status: "Review", href: "/review", action: "Review documents" },
      { title: "Prepare customer copy", body: "Production return calculations must use approved tax preparation software.", status: "Not available in demo" },
    ],
    links: [{ label: "Route to quality review", href: "/quality-review" }],
    notice: "No return is prepared, calculated, or stored by this preview.",
  },
  "quality-review": {
    group: "staff", eyebrow: "Independent review", title: "Quality review",
    description: "Sample second-person review queue. Reviewer actions are not recorded.",
    cards: [
      { title: "Sam Rivera · 2024", body: "Fictional prior-year return awaiting independent reviewer checks.", status: "Ready for review", href: "/preparation", action: "Open checklist" },
      { title: "Maria Thompson · 2025", body: "Sample return remains in preparation.", status: "Not ready", href: "/workspace", action: "Return to queue" },
    ],
    links: [{ label: "Preview filing confirmation record", href: "/file-confirmation" }],
    notice: "This demo does not create a professional approval record.",
  },
  "file-confirmation": {
    group: "staff", eyebrow: "Filing coordination", title: "Filing confirmation record",
    description: "A sample filing coordination record for demonstration only.",
    cards: [
      { title: "External filing status", body: "No filing software is connected. No return has been transmitted or accepted by a tax authority.", status: "Not filed" },
      { title: "Evidence record", body: "A production filing confirmation must be supported by verified external evidence or authorized staff confirmation and an audit record.", status: "No evidence attached" },
    ],
    links: [{ label: "Return to quality review", href: "/quality-review" }, { label: "Open administrator audit log", href: "/audit" }],
    notice: "Never treat this sample page as evidence that a return was filed or accepted.",
  },
  tasks: {
    group: "staff", eyebrow: "Tax professional workspace", title: "Tasks and checklists",
    description: "A sample preparation checklist for the 2025 filing queue.",
    cards: [
      { title: "Confirm profile details", body: "Review the customer-provided contact and filing information.", status: "Open", action: "Mark demo complete" },
      { title: "Review income documents", body: "Compare submitted sample documents with the questionnaire.", status: "In progress", action: "Open review", href: "/review" },
      { title: "Independent quality review", body: "Route the prepared return to an authorized reviewer.", status: "Not started", action: "View queue", href: "/queue" },
    ],
  },
  admin: {
    group: "admin", eyebrow: "Administration", title: "Administration overview",
    description: "Sample business operations dashboard. Metrics and records are fictional.",
    cards: [
      { title: "20", body: "Synthetic customers", href: "/customers", action: "Manage customers" },
      { title: "8", body: "Sample active filings", href: "/queue", action: "View filing queue" },
      { title: "5", body: "Documents pending review", href: "/review", action: "Review documents" },
      { title: "$1,250", body: "Demo outstanding invoices", href: "/payments", action: "View payments" },
    ],
    links: [{ label: "Manage staff", href: "/staff" }, { label: "Reports and exports", href: "/reports" }, { label: "Audit log", href: "/audit" }, { label: "Website content", href: "/content" }],
  },
  leads: {
    group: "admin", eyebrow: "Administration", title: "Lead management",
    description: "Review local demo inquiries, assign a staff member, and record follow-up status. These controls do not contact leads.",
    cards: [],
    fields: ["Lead ID", "Status", "Assign staff email", "Internal note", "Appointment date and time", "Time zone"],
    submitLabel: "Update lead",
    notice: "Only administrators can access this page. Appointment details are stored locally and are not sent as invitations.",
  },
  "referral-admin": {
    group: "admin", eyebrow: "Administration", title: "Referral campaigns",
    description: "Configure a local demo campaign and review referral qualification/credit status.",
    cards: [],
    fields: ["Campaign name", "Reward type", "Reward value", "Qualifying event", "Maximum rewards", "Terms"],
    submitLabel: "Create local campaign",
    notice: "Local ledger credits are not payments. A percentage reward requires a paid invoice record; this preview has no payment integration.",
  },
  customers: {
    group: "admin", eyebrow: "Administration", title: "Customer management",
    description: "Fictional customer directory preview. Sensitive identifiers are not shown.",
    cards: [
      { title: "Maria Thompson", body: "Customer · 2025 original return · Assigned to Jordan Lee.", status: "Active", href: "/review", action: "Open record" },
      { title: "Taylor Morgan", body: "Customer · 2025 federal return · Assigned to Casey Park.", status: "Information required", href: "/review", action: "Open record" },
      { title: "Sam Rivera", body: "Customer · 2024 prior-year return · Assigned to Jordan Lee.", status: "Quality review", href: "/review", action: "Open record" },
    ],
    fields: ["Search by sample customer name", "Tax year", "Filing status"],
    submitLabel: "Apply demo filters",
  },
  staff: {
    group: "admin", eyebrow: "Administration", title: "Staff and assignments",
    description: "Fictional staff roster and sample role assignments.",
    cards: [
      { title: "Jordan Lee", body: "Tax Preparer · 6 sample cases assigned.", status: "Active", action: "View workload" },
      { title: "Casey Park", body: "Tax Reviewer · 2 sample reviews assigned.", status: "Active", action: "View workload" },
      { title: "Alex Morgan", body: "Administrator · Staff invitation workflow is not connected.", status: "Admin", action: "Preview invitation" },
    ],
    fields: ["Staff email address", "Role"],
    submitLabel: "Preview staff invitation",
    notice: "Invitations and role changes are not sent or saved in this preview.",
  },
  reports: {
    group: "admin", eyebrow: "Administration", title: "Reports and analytics",
    description: "Sample operational reporting. Exports contain fictional totals only.",
    cards: [
      { title: "Filing progress", body: "Sample counts grouped by tax year and status.", href: "/queue", action: "Review cases" },
      { title: "Staff workload", body: "Sample assigned cases by preparer and reviewer.", href: "/staff", action: "View staff" },
      { title: "Payments", body: "Synthetic invoice totals and outstanding balances.", href: "/payments", action: "View invoices" },
    ],
    submitLabel: "Download sample CSV",
    notice: "CSV export is not connected in the current UI preview.",
  },
  audit: {
    group: "admin", eyebrow: "Administration", title: "Audit log",
    description: "Example audit events for review. This preview does not retain an append-only audit history.",
    cards: [
      { title: "Document reviewed", body: "Jordan Lee · W-2 TEST DATA · Sample event.", status: "Dec 21" },
      { title: "Status changed", body: "Application moved to In Preparation · Sample event.", status: "Dec 20" },
      { title: "Assignment updated", body: "Sample assignment changed by Alex Morgan.", status: "Dec 18" },
    ],
    notice: "Do not rely on demo events as actual audit evidence.",
  },
  content: {
    group: "admin", eyebrow: "Administration", title: "Website content settings",
    description: "Preview configurable company information and service visibility.",
    cards: [
      { title: "Services", body: "Configure which tax services appear publicly after the company confirms availability.", href: "/services", action: "Preview services" },
      { title: "Contact information", body: "No company address or phone number is invented in this demo.", href: "/contact", action: "Preview contact page" },
      { title: "Legal pages", body: "Privacy and terms content remain draft pending legal review.", href: "/privacy", action: "Review privacy draft" },
    ],
    fields: ["Business display name", "Support email", "Support phone"],
    submitLabel: "Save demo content",
    notice: "Settings are not persisted.",
  },
};

export const publicNavigation: DemoLink[] = [
  { label: "About", href: "/about" },
  { label: "Services", href: "/services" },
  { label: "How it works", href: "/how-it-works" },
  { label: "Checklist", href: "/checklist" },
  { label: "FAQ", href: "/faq" },
  { label: "Contact", href: "/contact" },
];

export const customerNavigation: DemoLink[] = [
  { label: "Overview", href: "/dashboard" },
  { label: "My profile", href: "/profile" },
  { label: "My tax filings", href: "/filings" },
  { label: "Documents", href: "/documents" },
  { label: "Messages", href: "/messages" },
  { label: "Payments", href: "/payments" },
  { label: "Referrals", href: "/referrals" },
  { label: "Notifications", href: "/notifications" },
  { label: "Account settings", href: "/account-settings" },
  { label: "Help and support", href: "/help" },
];

export const staffNavigation: DemoLink[] = [
  { label: "Preparer workspace", href: "/workspace" },
  { label: "Assigned queue", href: "/queue" },
  { label: "Review documents", href: "/review" },
  { label: "Tasks", href: "/tasks" },
];

export const adminNavigation: DemoLink[] = [
  { label: "Admin overview", href: "/admin" },
  { label: "Customers", href: "/customers" },
  { label: "Staff and assignments", href: "/staff" },
  { label: "Leads", href: "/leads" },
  { label: "Referral campaigns", href: "/referral-admin" },
  { label: "Reports", href: "/reports" },
  { label: "Audit log", href: "/audit" },
  { label: "Website content", href: "/content" },
];
