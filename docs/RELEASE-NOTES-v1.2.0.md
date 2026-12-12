# Release notes: v1.2.0

## What's new

- Checkout uses a single database writer and better protects concurrent bill and payment operations. Loyalty debits only the points actually applied at checkout.
- Reports can search settled bills by branch and bill date. Accounting includes a branch-scoped Day Book for authorised staff.
- Hindi coverage extends to order and customer dialogs. POS cart controls, report dates and printer diagnostics have accessible names, and affected kitchen and settings text has stronger contrast.
- The separately installed Control Center uses the Nventra palette and shared UI components. Its updated staff workspaces and customer portal include keyboard, focus and narrow-screen improvements.
- The repository includes Linux and Windows installer tooling. Availability of published installer artifacts depends on the release channel.

## Upgrade from v1.1.2

1. Schedule a maintenance window. Stop traffic and verify an off-host backup of the database and uploads. Preserve the v1.1.2 configuration and image digests.
2. Stop the existing backend. Apply the v1.2.0 Compose definition and use the published backend and web images. Keep the same project name, database and upload volumes. Follow [Upgrading](UPGRADING.md#compose-upgrade-from-v112-to-v120).
3. Start the single backend and web services. Verify health and a POS transaction. An external PostgreSQL database requires a direct connection. For CasaOS or Debian, use the installation-specific procedure in [UPGRADING.md](UPGRADING.md).

## Rollback and limitations

- The additive database objects can remain when restarting v1.1.2. Stop the v1.2.0 backend before restarting the old images with the same volumes. Restore a backup only when recovery requires it, since restoration can discard writes after the backup.
- v1.1.2 has no writer guard. Downgrading restores the checkout concurrency and multiple-writer risks fixed by #391. Keep the deployment to one backend and re-upgrade as soon as practical.
- The Compose rollback procedure does not establish equivalent recovery for external databases or package-based installs. Physical cash drawer operation requires a hardware check. QR guest-visit storage is infrastructure for follow-up work and does not announce a new customer workflow.
