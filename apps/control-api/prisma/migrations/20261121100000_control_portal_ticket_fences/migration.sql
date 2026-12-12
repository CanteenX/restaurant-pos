BEGIN;

-- 1. Isolation contract for portal_open_ticket (grants are preserved by CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION control.portal_open_ticket(p_request uuid,p_outlet uuid,p_subject text,p_text text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  tenant uuid := NULLIF(current_setting('control.portal_business_id',true),'')::uuid;
  account uuid := NULLIF(current_setting('control.portal_account_id',true),'')::uuid;
  new_ticket uuid := gen_random_uuid();
  previous record;
BEGIN
  -- The rate cap and idempotency lookups rely on a fresh snapshot after the advisory locks.
  -- Repeatable read or serializable would read a snapshot taken before the lock.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Portal ticket requires read committed isolation' USING ERRCODE='NV500';
  END IF;
  IF NOT EXISTS (SELECT FROM control.portal_business_snapshot() b WHERE b.id=tenant AND b.hosted_status='active') THEN
    RAISE EXCEPTION 'Portal ticket unavailable' USING ERRCODE='NV403';
  END IF;
  IF p_request IS NULL OR p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 240 OR p_subject !~ '[^[:space:]]'
    OR p_subject ~ '[[:cntrl:]]' OR p_text IS NULL OR length(p_text) NOT BETWEEN 1 AND 4000
    OR p_text !~ '[^[:space:]]' OR translate(p_text,E'\n\t','') ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid portal ticket' USING ERRCODE='NV400';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('control.portal.ticket:' || account::text || ':' || p_request::text,0));
  SELECT p.ticket_id,p.request_outlet_id,t.subject,m.text INTO previous
    FROM control.portal_ticket p JOIN control.ticket t ON t.id=p.ticket_id
    JOIN control.ticket_message m ON m.ticket_id=p.ticket_id AND m.sequence=1
    WHERE p.account_id=account AND p.request_key=p_request;
  IF FOUND THEN
    IF (previous.request_outlet_id,previous.subject,previous.text) IS DISTINCT FROM (p_outlet,p_subject,p_text) THEN
      RAISE EXCEPTION 'Conflicting portal request' USING ERRCODE='NV409';
    END IF;
    RETURN previous.ticket_id;
  END IF;
  IF p_outlet IS NOT NULL AND NOT EXISTS (
    SELECT FROM control.outlet o WHERE o.id=p_outlet AND o.business_id=tenant AND NOT o.archived
  ) THEN
    RAISE EXCEPTION 'Invalid portal outlet' USING ERRCODE='NV400';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('control.portal.ticket-rate:' || account::text,0));
  IF (SELECT count(*) FROM control.portal_ticket p JOIN control.ticket t ON t.id=p.ticket_id
      WHERE p.account_id=account AND t.created_at > clock_timestamp() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'Portal ticket rate limit' USING ERRCODE='NV429';
  END IF;
  INSERT INTO control.ticket(id,subject,business_id,outlet_id) VALUES (new_ticket,p_subject,tenant,p_outlet);
  INSERT INTO control.ticket_message(id,ticket_id,sequence,text,direction,visibility)
    VALUES (gen_random_uuid(),new_ticket,1,p_text,'inbound','public');
  INSERT INTO control.portal_ticket(ticket_id,business_id,account_id,request_key,request_outlet_id)
    VALUES (new_ticket,tenant,account,p_request,p_outlet);
  PERFORM control.append_audit_event_core('customer',account,tenant,'portal.ticket.open','ticket',new_ticket,
    p_request,'succeeded',ARRAY['subject','message','outletId']);
  RETURN new_ticket;
END $$;

-- 2. Outlet scope of a portal ticket is immutable in the database.
-- Invoker rights suffice: control_runtime, the only role that can update outlet_id, may read portal_ticket(ticket_id).
CREATE FUNCTION control.guard_portal_ticket_outlet() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='ticket' THEN
    IF EXISTS (SELECT FROM control.portal_ticket WHERE ticket_id=OLD.id) THEN
      RAISE EXCEPTION 'Portal ticket outlet is immutable' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Portal ticket outlet is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION control.guard_portal_ticket_outlet() FROM PUBLIC;
CREATE TRIGGER ticket_portal_outlet_immutable BEFORE UPDATE ON control.ticket
  FOR EACH ROW WHEN (OLD.outlet_id IS DISTINCT FROM NEW.outlet_id) EXECUTE FUNCTION control.guard_portal_ticket_outlet();
CREATE TRIGGER portal_ticket_outlet_immutable BEFORE UPDATE ON control.portal_ticket
  FOR EACH ROW WHEN (OLD.request_outlet_id IS DISTINCT FROM NEW.request_outlet_id) EXECUTE FUNCTION control.guard_portal_ticket_outlet();

-- 3. Rejected intake is recorded after the failed transaction rolls back, in its own transaction.
CREATE INDEX audit_event_customer_actor_idx ON control.audit_event(actor_id,occurred_at_ms) WHERE actor_type='customer';
CREATE FUNCTION control.portal_record_ticket_rejection(p_request uuid,p_outcome text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  tenant uuid := NULLIF(current_setting('control.portal_business_id',true),'')::uuid;
  account uuid := NULLIF(current_setting('control.portal_account_id',true),'')::uuid;
  event_action text;
  window_start bigint := floor(extract(epoch FROM clock_timestamp())*1000)::bigint - 3600000;
BEGIN
  -- The caps below rely on a fresh snapshot after the advisory lock, as in portal_open_ticket.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Portal rejection requires read committed isolation' USING ERRCODE='NV500';
  END IF;
  IF p_request IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('denied','conflict','rate_limited') THEN
    RAISE EXCEPTION 'Invalid portal rejection' USING ERRCODE='NV400';
  END IF;
  IF NOT EXISTS (SELECT FROM control.portal_account a WHERE a.id=account AND a.business_id=tenant AND a.status='active') THEN
    RAISE EXCEPTION 'Portal ticket unavailable' USING ERRCODE='NV403';
  END IF;
  event_action := 'portal.ticket.open.' || p_outcome;
  PERFORM pg_advisory_xact_lock(hashtextextended('control.portal.ticket-rejection:' || account::text,0));
  -- Bound storage: one event per request and action, and at most 30 rejections per account per hour.
  IF EXISTS (SELECT FROM control.audit_event e WHERE e.actor_type='customer' AND e.actor_id=account
      AND e.occurred_at_ms>window_start AND e.request_id=p_request AND e.action=event_action)
    OR (SELECT count(*) FROM control.audit_event e WHERE e.actor_type='customer' AND e.actor_id=account
      AND e.occurred_at_ms>window_start AND e.action IN ('portal.ticket.open.denied','portal.ticket.open.conflict',
        'portal.ticket.open.rate_limited')) >= 30 THEN
    RETURN NULL;
  END IF;
  RETURN control.append_audit_event_core('customer',account,tenant,event_action,'ticket',NULL,p_request,'denied',ARRAY[]::text[]);
END $$;
REVOKE ALL ON FUNCTION control.portal_record_ticket_rejection(uuid,text) FROM PUBLIC,control_runtime;
-- Deploy order: when the portal group already exists, grant now so rejected requests keep their normal status.
-- Otherwise the operator applies operator/portal-runtime-grants.sql, which carries the same grant.
DO $$ BEGIN
  IF to_regrole('control_portal_runtime') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION control.portal_record_ticket_rejection(uuid,text) TO control_portal_runtime;
  END IF;
END $$;
COMMIT;
