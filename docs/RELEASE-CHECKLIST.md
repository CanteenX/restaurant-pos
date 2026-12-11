# Release checklist

Claude performs the release only after the owner explicitly says go. Use the owner-approved version in every step; `1.1.0` below is the current proposal.

## Before the go-ahead

1. Confirm staging CI and the nightly browser end-to-end workflow passed on the same final staging commit. Re-run them if staging changes.
2. Complete disposable-stack browser, upgrade and rollback QA, including POS, Hindi, Control Center roles, portal and mobile widths. Resolve all release-blocking and major findings and assess the remaining issues.
3. Review [release notes](RELEASE-NOTES-v1.1.0.md), [UPGRADING.md](UPGRADING.md), the image names, package provenance, and all four CasaOS image references. Verify existing customers have a tested backup. Drain older Control API instances before granting new permission keys.
4. Confirm the proposed version and the single version-bump procedure in the image publication documentation. Do not publish an image before release approval.
5. Compare the peeled local and remote v1.0.1 release tag before using it as
   an upgrade baseline: `git rev-parse 'v1.0.1^{}'` and
   `git ls-remote --tags origin 'refs/tags/v1.0.1' 'refs/tags/v1.0.1^{}'`. For an annotated remote
   tag, compare the `^{}` line; for a lightweight tag, compare its tag line.
   Stop if either is missing or the commit IDs differ. Preserve and investigate
   conflicting local tags before the owner-approved release step below.
6. For a release containing the #391 single-writer lock (v1.2.0 or later): confirm every #391 migration is additive (no drops or renames), so rollback to v1.1.x stays possible; the owner accepted that rollback restores the pre-#391 races until re-upgrade. In disposable-stack QA, confirm an in-app update and its rollback complete with exactly one backend holding the lock (`SELECT pid FROM pg_stat_activity WHERE application_name = 'nventra-writer-lock'` returns one row), and that a second backend against the same database refuses to start.
7. Do not use the v1.0.1 in-app updater for this transition. In a local-registry QA run on a stock v1.0.1 install, pressing Update now to 1.1.0 failed safe: the new backend refused to start with the stock database configuration before applying any migration, the updater rolled back to the working v1.0.1, and no database or upload data changed. Use the Compose/install.sh procedure. (Verified with locally built images, not GHCR; a non-stock DATABASE_URL was not tested.)

## After the owner says go

1. In the main checkout, preserve any conflicting local tags and run `git fetch --tags --force`. Verify the local and remote v1.0.1 tag identities as above. Then open the release PR from `staging` to `master`. Merge it with a **merge commit** whose message contains `staging`, as required by master-guard. Record the merge SHA.
2. Create and push tag `v1.1.0` on that master commit. The tag triggers `docker-publish`. Wait for the workflow to finish and inspect the backend and web manifests for both `linux/amd64` and `linux/arm64` (four image/architecture combinations):

   ```sh
   docker buildx imagetools inspect ghcr.io/canteenx/nventra-pos-backend:1.1.0
   docker buildx imagetools inspect ghcr.io/canteenx/nventra-pos-web:1.1.0
   ```

3. Ask the owner to make the GHCR packages public (#32), then verify anonymous pulls of both versioned images. Earlier 1.0.x packages have their old names; see [UPGRADING.md](UPGRADING.md).
4. Deploy the Render demo by hand, **drain-first**: suspend the running service, confirm its lock session is gone, then deploy the release commit, exactly as in [DEPLOY-DEMO.md](DEPLOY-DEMO.md). Auto-deploy is off (`render.yaml`); a normal overlapping deploy stalls and fails readiness because the old instance holds the single-writer lock. Verify the deploy log shows `holding the single-writer database lock`, the backend health endpoint and the Vercel demo. Check the separate website's Vercel deployment as well.
5. Perform post-release smoke checks for login, a representative POS workflow and the published image versions. Record the release SHA, tag, image digests and results.

## Recovery

Use the database setup, rollback, single-writer lock and `rollback_failed` recovery instructions in [UPGRADING.md](UPGRADING.md). Keep existing database and uploads volumes, preserve the backup, and investigate a failed prior setup before restarting the backend. Escalate a failed smoke or deployment instead of declaring the release healthy.
