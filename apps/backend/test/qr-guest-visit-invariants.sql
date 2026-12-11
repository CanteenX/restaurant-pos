-- Run against a disposable migrated PostgreSQL database.
BEGIN;
INSERT INTO restaurants (id, name, "updatedAt")
  VALUES ('qr-invariant-restaurant', 'QR invariant', now());
INSERT INTO branches (id, "restaurantId", name, "updatedAt")
  VALUES ('qr-invariant-branch', 'qr-invariant-restaurant', 'QR invariant', now());
INSERT INTO floors (id, "branchId", name)
  VALUES ('qr-invariant-floor', 'qr-invariant-branch', 'QR invariant');
INSERT INTO tables (id, "floorId", number, "updatedAt")
  VALUES ('qr-invariant-table', 'qr-invariant-floor', '1', now());

INSERT INTO qr_guest_visits (id, "tableId", mode, "idleExpiresAt", "absoluteExpiresAt", "submitBy")
  VALUES ('visit-1', 'qr-invariant-table', 'PRINTED', now() + interval '90 minutes',
          now() + interval '6 hours', now() + interval '10 minutes');

DO $$
BEGIN
  BEGIN
    INSERT INTO qr_guest_visits (id, "tableId", mode, "idleExpiresAt", "absoluteExpiresAt", "submitBy")
      VALUES ('visit-2', 'qr-invariant-table', 'PRINTED', now() + interval '90 minutes',
              now() + interval '6 hours', now() + interval '10 minutes');
    RAISE EXCEPTION 'accepted a second live visit';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE qr_guest_visits SET "approvalBy" = now() + interval '10 minutes' WHERE id = 'visit-1';
    RAISE EXCEPTION 'accepted an approval deadline without first submission';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

UPDATE qr_guest_visits SET "endedAt" = now() WHERE id = 'visit-1';
INSERT INTO qr_guest_visits (id, "tableId", mode, "idleExpiresAt", "absoluteExpiresAt")
  VALUES ('visit-2', 'qr-invariant-table', 'DISPLAY', now() + interval '90 minutes',
          now() + interval '6 hours');

INSERT INTO qr_guest_participants (id, "visitId", "credentialDigest")
  VALUES ('participant-1', 'visit-1', repeat('a', 64));
DO $$
BEGIN
  BEGIN
    INSERT INTO qr_guest_participants (id, "visitId", "credentialDigest")
      VALUES ('participant-2', 'visit-2', repeat('a', 64));
    RAISE EXCEPTION 'accepted duplicate credential digests';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
ROLLBACK;
