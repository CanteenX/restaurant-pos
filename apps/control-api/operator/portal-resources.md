# Customer portal resources

Apply the Control migrations and then run `operator/portal-runtime-grants.sql` for the dedicated portal role as described in `portal-identity.md`. The Control portal uses the separate portal database login and session cookie configured for customer authentication. An active portal account can read its business summary, invoices and recorded payments. A hosted suspension takes effect for that session on its next outlet, plan or download request. Archived businesses have no portal resource listing.

The summary displays `nventra01@gmail.com` for payment help. Set `CONTROL_PORTAL_SUPPORT_EMAIL` to a single validated support address to override it. Payment guidance directs the customer to that address with their invoice reference.

Local downloads are optional. Leave `CONTROL_PORTAL_DOWNLOAD_DIR` unset to serve an empty list. To publish a release, configure an absolute canonical local directory owned by the release operator and readable by the Control API's operating-system account. Keep write access to that directory and its parents with trusted release operators. Copy only reviewed release artifacts into the directory. A file becomes available only under its predefined customer-facing ID.

| Customer-facing ID | Operator filename |
| --- | --- |
| `windows-installer` | `OrderRestro.msix` |
| `windows-update` | `OrderRestro-update.msix` |

Customers download with their authenticated portal session. The API checks hosted access and opens the named regular file before streaming it. The response uses a fixed attachment filename. Missing files and filesystem aliases are omitted.

Portal ticket requests rejected as denied, conflicting or rate-limited each leave one customer audit event (`portal.ticket.open.denied`, `.conflict`, `.rate_limited`) with only the account, its own business and the request key. Subject, body and outlet are never stored. A repeat of the same rejected request is recorded once, and each account is capped at 30 such events per hour. The recorder runs in a separate transaction after the rejected request rolls back. Outlet scope of a portal ticket cannot be changed in the database.
