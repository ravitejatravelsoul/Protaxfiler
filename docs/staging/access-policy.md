# Managed staging access policy (draft for owner approval)

Applies to any staging environment that can be reached from outside one computer. Not in force until the owner approves it. Staging is invite-only and holds synthetic data only.

## Who may have access

| Group | Access | Approved by |
|---|---|---|
| Named testers | The staging address, one application account each | Owner |
| Named operators | The above, plus the hosting console | Owner |
| Reviewers (security, privacy, legal) | As agreed for the review, with an end date | Owner |
| Anyone else, including real customers | None | |

No shared accounts. No access is granted by knowing the address.

## Controls required before the address exists

1. **A gate in front of the application** that checks identity before any request reaches it: an identity-aware proxy with a named list and MFA, or a VPN. An IP allow-list alone is not enough for people who move between networks. Protaxfiler's own registration page is open to whoever can reach it, so it is not that gate.
2. The gate covers every path, including `/api/health`. Uptime checks use their own credential.
3. Search engines are refused and the address is not published. TLS certificates are recorded in public logs, so the name itself is not a secret.
4. The email capture page is not exposed. Testers receive links from an operator, or the owner approves an email provider first. Anyone who can read captured email can take over any staging account.
5. Database, storage, scanner and capture have no public address.

## Joining

1. The owner approves name, role, reason and end date (at most 90 days, renewable).
2. An operator adds the person to the gate, then sends a staff invitation, or the person registers as a synthetic customer.
3. The person confirms that they will enter only invented data, and enrolls MFA.

## Leaving and review

- Remove from the gate first, then suspend the application account and sign out its sessions at `/staff`. Do this the same day someone leaves.
- The operator reviews the list monthly and removes expired entries.
- Suspected exposure: close the gate to everyone, then follow [Monitoring and incidents](runbooks.md#monitoring-and-incidents).

## Records

Keep the approved list, its changes and the monthly review for as long as the owner decides. Gate and hosting logs are kept apart from the application.
