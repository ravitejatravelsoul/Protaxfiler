# Managed hosting options by category

A comparison of kinds of service, not a selection. No account has been created and no price or contract has been checked. Verify terms with each provider before choosing.

## Application, worker and scheduler

| Category | Fits | Watch for |
|---|---|---|
| Container platform (for example AWS ECS, Google Cloud Run, Azure Container Apps) | Runs this image; managed TLS and restarts | The worker and scheduler need always-on instances, not request-driven ones; the scheduler needs durable storage or an object-storage destination |
| Single virtual machine with Compose | Closest to what was tested; simplest to reason about | You patch the host; one machine is one failure domain |
| Serverless web hosting (for example Vercel) | The web application only | No long-running worker or scheduler, short request limits, and uploads and scanning need redesign |

## PostgreSQL

| Category | Fits | Watch for |
|---|---|---|
| Managed PostgreSQL 17 from the same cloud | Backups, point-in-time recovery, encryption | Confirm custom roles, forced row-level security, and a `BYPASSRLS` backup role are permitted |
| Self-run on the virtual machine | Matches staging | Backups, patching and recovery are entirely yours |

## Private document storage

| Category | Fits | Watch for |
|---|---|---|
| Cloud object storage (for example S3, and S3-compatible services) | The application already uses the S3 API | Block public access, separate identities, server-side encryption, versioning and retention; test compatibility before relying on it |
| Self-run SeaweedFS | Matches staging | Durability and key custody are yours |

The scanner (ClamAV) has no managed equivalent in this design; it runs as a container with its own signature updates.

## Email

| Category | Fits | Watch for |
|---|---|---|
| Transactional email API or SMTP (for example Amazon SES, Postmark, SendGrid) | Delivery, bounce and complaint feedback | Domain verification with SPF, DKIM and DMARC; an idempotency key or delivery lookup; data-processing terms. Needs a new transport and owner approval |
| Capture only (current) | Testing | Nothing reaches a real inbox |

The application prepares category-specific notification copy but has no production transport, provider credentials, sender identity or webhook integration. Provider choice and provisioning remain blocked pending explicit owner approval. Preserve the outbox's stable message ID and accepted-message lookup/idempotency guarantee; do not enable plain SMTP as a shortcut.

For any of these, handling taxpayer information calls for a security and legal review of the provider, its data location and its agreements.
