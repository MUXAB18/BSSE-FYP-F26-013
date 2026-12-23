-- Live updates for the email screens. Whoever changes an email message or a mailbox (the API, the worker, a person), the database announces it on
-- the channel `exora_email` the moment the change commits. The API listens and pushes it to the right open screens over a WebSocket.
-- The announcement carries only ids and a status, never an address, a subject or a body, so nothing private crosses the channel.

CREATE OR REPLACE FUNCTION email_notify() RETURNS trigger AS $$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;

  IF TG_TABLE_NAME = 'email_messages' THEN
    -- A lease being renewed is not news. A status, a try, a time or a message that changed is.
    IF TG_OP = 'UPDATE'
       AND NEW.status = OLD.status AND NEW.attempts = OLD.attempts
       AND NEW.next_attempt_at IS NOT DISTINCT FROM OLD.next_attempt_at
       AND NEW.scheduled_at IS NOT DISTINCT FROM OLD.scheduled_at
       AND NEW.subject = OLD.subject AND NEW.error IS NOT DISTINCT FROM OLD.error THEN
      RETURN NULL;
    END IF;
    PERFORM pg_notify('exora_email', json_build_object(
      'k', 'message', 'op', TG_OP, 'org', r.org_id, 'id', r.id, 'status', r.status::text, 'by', r.created_by)::text);
  ELSIF TG_TABLE_NAME = 'connections' AND r.provider::text IN ('gmail', 'outlook', 'email_smtp') THEN
    PERFORM pg_notify('exora_email', json_build_object(
      'k', 'account', 'op', TG_OP, 'org', r.org_id, 'id', r.id, 'status', r.status::text, 'by', r.created_by,
      'owner', r.owner_user_id, 'pending', coalesce(r.external_id, '') LIKE 'pending-%')::text);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER email_messages_notify AFTER INSERT OR UPDATE OR DELETE ON email_messages FOR EACH ROW EXECUTE FUNCTION email_notify();
CREATE TRIGGER connections_email_notify AFTER INSERT OR UPDATE OR DELETE ON connections FOR EACH ROW EXECUTE FUNCTION email_notify();
