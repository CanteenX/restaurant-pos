# Install on Linux (deb and rpm)

Ubuntu/Debian get a `.deb`; RHEL, Fedora, Rocky and Alma get an `.rpm`. Both install a
systemd service (`nventra-pos`) that runs the version-pinned containers with Docker Compose.

## One line
```bash
curl -fsSL https://raw.githubusercontent.com/CanteenX/restaurant-pos/master/packaging/deb/install-linux.sh | sudo bash
```
Pin a version with `NVENTRA_VERSION=X.Y.Z`. The script checks Docker, Docker Compose and that
port 1995 is free, verifies the package SHA-256, installs it and starts the service.
Open http://localhost:1995 (first start pulls images and can take a few minutes).

## Manage
- Status/logs: `systemctl status nventra-pos`
- Settings: `/etc/nventra-pos/nventra-pos.env` (mode 600, secrets generated once), then `sudo systemctl restart nventra-pos`
- Uninstall, keeping data and settings: `sudo bash install-linux.sh --uninstall`
- While the package is installed, uninstall and delete its data and settings: `sudo bash install-linux.sh --uninstall --purge-data`

## Existing source and legacy package installations

Current packages use Compose project `nventra-pos-package`. The historical
`nventra-pos` project can also belong to a source checkout, so the service
leaves its containers and volumes alone. A previous package settings file
without the package marker requires migration. Export a verified backup
from the old installation, stop the old stack using its original procedure,
and move its settings file aside for safekeeping. Install into the new
package project and restore from the tested backup. Keep the old Docker
volumes and settings until the new installation is verified. Do not add
the marker to a legacy settings file to bypass migration.

## Build locally
```bash
packaging/deb/build.sh 1.2.3            # deb for amd64+arm64; also native rpm when rpmbuild is installed (RPM=0 skips)
packaging/deb/build-rpm.sh 1.2.3        # native rpm only (needs rpmbuild)
STATIC=1 packaging/deb/test.sh          # fast checks, no root or Docker
sudo DEB=dist/nventra-pos_1.2.3_amd64.deb packaging/deb/test.sh
sudo RPM_FILE=dist/nventra-pos-1.2.3-1.aarch64.rpm packaging/deb/test.sh
```
Packages are not signed and there is no hosted package repository. The one-line download requires a release with the Linux package assets attached.

The manual Linux packages workflow builds both architectures and runs the native DEB install drill. Attach assets only from the matching release tag after verification, including an RPM install drill on a clean supported host.
