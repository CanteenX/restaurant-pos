BEGIN;
-- Rejection events are append-only audit history and are never deleted.
DO $$ BEGIN
  IF EXISTS (SELECT FROM control.audit_event WHERE actor_type='customer' AND action LIKE 'portal.ticket.open.%') THEN
    RAISE EXCEPTION 'Portal rejection history prevents rollback';
  END IF;
END $$;
DROP FUNCTION control.portal_record_ticket_rejection(uuid,text);
DROP INDEX control.audit_event_customer_actor_idx;
DROP TRIGGER portal_ticket_outlet_immutable ON control.portal_ticket;
DROP TRIGGER ticket_portal_outlet_immutable ON control.ticket;
DROP FUNCTION control.guard_portal_ticket_outlet();
CREATE OR REPLACE FUNCTION control.portal_open_ticket(p_request uuid,p_outlet uuid,p_subject text,p_text text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  tenant uuid := NULLIF(current_setting('control.portal_business_id',true),'')::uuid;
  account uuid := NULLIF(current_setting('control.portal_account_id',true),'')::uuid;
  new_ticket uuid := gen_random_uuid();
  previous record;
BEGIN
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
COMMIT;
