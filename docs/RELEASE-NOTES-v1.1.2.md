# Release notes: v1.1.2

## POS barcode and SKU scanning

- Focus the scan field in POS and scan with a keyboard-wedge scanner, or type the code and press Enter. The POS checks the active branch's menu and uses the normal cart flow for a single matching item, including modifier and portion choices.
- Unknown, inactive, and ambiguous codes leave the cart unchanged. Leading zeroes are preserved. Barcode lookups require an online connection.
- The scan field keeps focus while checking the menu. If you switch tables, bills, order types, or branches while a lookup is pending, that result cannot add an item to the new cart. See #403.

## Installation and upgrade

- The backend and web Docker images use tag `1.1.2` for Linux AMD64 and ARM64. The CasaOS manifest uses the same version and preserves the existing app identity and data paths.
- No new database migration is required for this release. Back up your database and uploads before updating, and follow [the upgrade guide](UPGRADING.md).
