-- Monitoring-only follow-up to ops/screen-sharing/install.sql.
-- Apply once to the authorized QA schema; never use this script on public
-- in a hosted preview. The application rejects legacy consent records.
ALTER TABLE staff_screen_share_sessions
 ADD COLUMN consent_version text,
 ADD COLUMN consent_auth_session_id text,
 ADD COLUMN publisher_auth_session_id text,
 ADD COLUMN publisher_identity text,
 ADD COLUMN attendance_id text REFERENCES attendance(id),
 ADD COLUMN heartbeat_at timestamptz;
CREATE TABLE staff_screen_share_viewers (
 id text PRIMARY KEY,org_id text NOT NULL REFERENCES organizations(id),
 session_id text NOT NULL REFERENCES staff_screen_share_sessions(id),
 actor_id text NOT NULL REFERENCES employees(id),auth_session_id text NOT NULL,
 provider_identity text NOT NULL UNIQUE,created_at timestamptz NOT NULL DEFAULT now(),
 lease_expires_at timestamptz NOT NULL,ended_at timestamptz
);
CREATE INDEX screen_viewers_session ON staff_screen_share_viewers(session_id,ended_at);
CREATE TABLE staff_screen_share_access_grants (
 org_id text NOT NULL REFERENCES organizations(id),
 viewer_id text NOT NULL REFERENCES employees(id),
 employee_id text NOT NULL REFERENCES employees(id),
 active boolean NOT NULL DEFAULT false,changed_by text NOT NULL REFERENCES employees(id),
 changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,viewer_id,employee_id),CHECK(viewer_id<>employee_id)
);
CREATE TABLE staff_screen_share_alerts (
 id text PRIMARY KEY,org_id text NOT NULL REFERENCES organizations(id),
 session_id text NOT NULL REFERENCES staff_screen_share_sessions(id),
 employee_id text NOT NULL REFERENCES employees(id),
 recipient_id text NOT NULL REFERENCES employees(id),
 title text NOT NULL,body text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz
);
CREATE INDEX screen_alerts_recipient ON staff_screen_share_alerts(org_id,recipient_id,created_at DESC);
ALTER TABLE staff_screen_share_viewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_screen_share_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_screen_share_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_screen_share_viewers,staff_screen_share_access_grants,staff_screen_share_alerts FROM PUBLIC,anon,authenticated;
DO $monitoring_acl$
DECLARE runtime_name text; relation_name text;
BEGIN
 runtime_name:=CASE WHEN current_schema()='walshken_client_qa' THEN 'walshken_client_qa_runtime' ELSE 'walshken_production_app' END;
 IF current_schema() NOT IN ('public','walshken_client_qa') THEN RAISE EXCEPTION 'Unexpected monitoring schema'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=runtime_name) THEN
  FOREACH relation_name IN ARRAY ARRAY['staff_screen_share_viewers','staff_screen_share_access_grants','staff_screen_share_alerts'] LOOP
   EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I TO %I',relation_name,runtime_name);
   EXECUTE format('CREATE POLICY screen_runtime_scope ON %I FOR ALL TO %I USING(org_id=%L) WITH CHECK(org_id=%L)',relation_name,runtime_name,'walshken','walshken');
  END LOOP;
  EXECUTE format('REVOKE UPDATE,DELETE ON staff_screen_share_audit FROM %I',runtime_name);
 END IF;
END $monitoring_acl$;
CREATE POLICY screen_viewers_client_guard ON staff_screen_share_viewers AS RESTRICTIVE FOR ALL TO PUBLIC
 USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
 WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY screen_grants_client_guard ON staff_screen_share_access_grants AS RESTRICTIVE FOR ALL TO PUBLIC
 USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
 WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY screen_alerts_client_guard ON staff_screen_share_alerts AS RESTRICTIVE FOR ALL TO PUBLIC
 USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
 WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
