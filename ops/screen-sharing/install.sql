CREATE TABLE staff_screen_share_sessions (
 id text PRIMARY KEY, org_id text NOT NULL REFERENCES organizations(id), employee_id text NOT NULL REFERENCES employees(id),
 consent_date date NOT NULL, decision text NOT NULL CHECK(decision IN ('Allowed','Denied')),
 decision_at timestamptz NOT NULL, request_version integer NOT NULL DEFAULT 0,
 status text NOT NULL CHECK(status IN ('Allowed','Denied','Sharing','Stopped','Expired')),
 provider_room text UNIQUE, started_at timestamptz, ended_at timestamptz, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(org_id,employee_id,consent_date)
);
CREATE INDEX staff_screen_share_sessions_status ON staff_screen_share_sessions(org_id,consent_date,status,expires_at);
CREATE TABLE staff_screen_share_requests (
 id text PRIMARY KEY, org_id text NOT NULL REFERENCES organizations(id), session_id text NOT NULL REFERENCES staff_screen_share_sessions(id),
 employee_id text NOT NULL REFERENCES employees(id), requested_by text NOT NULL REFERENCES employees(id),
 request_version integer NOT NULL, status text NOT NULL CHECK(status IN ('Pending','Accepted','Denied','Expired','Cancelled')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 240), created_at timestamptz NOT NULL DEFAULT now(), responded_at timestamptz,
 UNIQUE(session_id,request_version)
);
CREATE INDEX staff_screen_share_requests_inbox ON staff_screen_share_requests(org_id,employee_id,status,created_at DESC);
CREATE TABLE staff_screen_share_audit (
 id text PRIMARY KEY, org_id text NOT NULL REFERENCES organizations(id), session_id text REFERENCES staff_screen_share_sessions(id),
 employee_id text NOT NULL REFERENCES employees(id), actor_id text NOT NULL REFERENCES employees(id),
 event text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_screen_share_audit_session ON staff_screen_share_audit(org_id,session_id,created_at DESC);
CREATE TABLE staff_it_super_admin_members (
 employee_id text PRIMARY KEY REFERENCES employees(id), org_id text NOT NULL REFERENCES organizations(id),
 role_key text NOT NULL CHECK(role_key='IT_SUPER_ADMIN'), active boolean NOT NULL DEFAULT false,
 changed_by text NOT NULL REFERENCES employees(id), changed_at timestamptz NOT NULL DEFAULT now(),
 CHECK(employee_id<>changed_by)
);
CREATE INDEX staff_it_super_admin_org_active ON staff_it_super_admin_members(org_id,active);
ALTER TABLE staff_screen_share_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_screen_share_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_screen_share_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_it_super_admin_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_screen_share_sessions,staff_screen_share_requests,staff_screen_share_audit,staff_it_super_admin_members FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON staff_screen_share_sessions,staff_screen_share_requests,staff_screen_share_audit,staff_it_super_admin_members TO walshken_client_qa_runtime;
CREATE POLICY screen_sessions_runtime ON staff_screen_share_sessions FOR ALL TO walshken_client_qa_runtime USING(org_id='walshken') WITH CHECK(org_id='walshken');
CREATE POLICY screen_requests_runtime ON staff_screen_share_requests FOR ALL TO walshken_client_qa_runtime USING(org_id='walshken') WITH CHECK(org_id='walshken');
CREATE POLICY screen_audit_runtime ON staff_screen_share_audit FOR ALL TO walshken_client_qa_runtime USING(org_id='walshken') WITH CHECK(org_id='walshken');
CREATE POLICY screen_it_grants_runtime ON staff_it_super_admin_members FOR ALL TO walshken_client_qa_runtime USING(org_id='walshken') WITH CHECK(org_id='walshken');
CREATE POLICY screen_sessions_client_guard ON staff_screen_share_sessions AS RESTRICTIVE FOR ALL TO PUBLIC USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL) WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY screen_requests_client_guard ON staff_screen_share_requests AS RESTRICTIVE FOR ALL TO PUBLIC USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL) WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY screen_audit_client_guard ON staff_screen_share_audit AS RESTRICTIVE FOR ALL TO PUBLIC USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL) WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY screen_it_client_guard ON staff_it_super_admin_members AS RESTRICTIVE FOR ALL TO PUBLIC USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL) WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);