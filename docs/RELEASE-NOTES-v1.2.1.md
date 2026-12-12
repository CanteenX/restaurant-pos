# Release notes: v1.2.1

## What's new

- POS menu cards size themselves to the space beside the cart instead of the window width. Dish names keep whole words before the ellipsis, and prices up to six digits stay on one line.
- The same fit applies to POS table cards, the kitchen display, the self-order kiosk, QR guest ordering, the customers and menu screens, printer diagnostics, and the Control Center portal.
- An automated layout check now covers POS, kiosk, QR guest ordering and the Control Center at 320, 375, 768, 1024, 1280, 1440 and 1920 px. It fails on clipped text, words broken mid-word, horizontal scrolling and overlapping elements.
- The CasaOS app manifest now pins the current images. In v1.2.0 it still pinned 1.1.2.

## Upgrade

v1.2.1 changes the web app only. It has no database migrations and no backend changes. Back up first, then follow [Upgrading](UPGRADING.md#upgrade-to-v121). Everything in the [v1.2.0 release notes](RELEASE-NOTES-v1.2.0.md) applies to installs coming from v1.1.2, including the single-backend rule and the rollback caveats.

## Rollback and limitations

- Rolling back to v1.2.0 needs only the v1.2.0 images. There is no schema change between the two.
- Physical cash drawer operation still requires a hardware check.
