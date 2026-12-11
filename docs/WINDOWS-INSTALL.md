# Installing Nventra POS on Windows

## Installation

1. Enable WSL2, install Docker Desktop, and start it in Linux container mode. Use Docker Compose 2.24.4 or newer.
2. Run the signed `NventraPOS-Setup-<version>.exe` for the version you want and accept the administrator prompt.
3. Setup pulls the matching published backend and web images and waits for the application health check. Setup fails if the application does not respond within three minutes.
4. Open **Nventra POS** from the Start menu. The default URL is http://localhost:1995. Use the URL from the setup log if you changed the port.

Start and Stop shortcuts request administrator access. Setup logs are in `%ProgramData%\NventraPOS\setup.log`.
The Windows package omits Linux USB device mounts. Use a supported network printer.

## Reinstall and uninstall

The machine configuration lives in `%ProgramData%\NventraPOS\.env`, with access restricted to administrators and SYSTEM.
Setup migrates an existing installation-directory dotenv when there is no saved machine configuration and preserves database and session secrets.
New installations use the `nventra-pos-windows` Compose project and Windows-specific container names. If a source install uses port 1995, configure a different port for the package.
Upgrades retain the original `nventrapos` project when Setup can match the old installer configuration and containers to this installation. If legacy volumes have no matching containers, Setup stops and leaves them intact.
Uninstall removes the package containers and retains the dotenv, project ownership records, installed release, and named volumes. Reinstall uses the saved project and volumes.
Use a newer signed installer to update. Start uses the saved release, and Setup rejects downgrades. The Windows package does not run the in-app updater. A volume or default network must carry this installer’s label or match the identity confirmed from an old package container. Setup rejects unverified resources and networks with foreign endpoints.

### Legacy JWT configuration

Setup keeps an explicit JWT secret in the protected dotenv. An older backend with an absent or placeholder setting may instead use its persisted key from the named state volume. Setup checks that the verified old backend actually mounted that volume and that the state file matches the backend’s generated format using an isolated read-only probe that never prints or copies the key. The state volume is retained on uninstall.

If Setup reports unverified state, keep the old container and volumes intact. Back up the old installation and have its administrator recover the original JWT settings securely before retrying. A key saved only in the container's writable layer is lost if that container is recreated; rotating the key can also make stored integration credentials unreadable.

## Maintainer verification

- Build on Windows with Inno Setup 6 using `./build-installer.ps1 -Version <published-version>`. This version must have public backend and web images. The updater is disabled for this package.
- Run `windows/installer/validate-installer.sh` on any OS for source checks. The Windows guided installer workflow parses the PowerShell with Windows PowerShell 5.1, checks the version and volume policy with fixtures, and compiles the unsigned installer with Inno Setup on GitHub Actions. Its `0.0.0-ci` artifact is for compile validation only.
- Sign the executable with the release certificate. Verify a clean install, app login, health failure reporting, stop/start, and uninstall/reinstall with a created record on a clean Windows machine. Record the signing and install evidence before publishing.
