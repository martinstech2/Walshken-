CREATE TABLE staff_onboarding_roster (
  employee_id text PRIMARY KEY REFERENCES employees(id),
  org_id text NOT NULL REFERENCES organizations(id),
  email_approved boolean NOT NULL DEFAULT false,
  approved_email text,
  verified_email text,
  email_verified_at timestamptz,
  hold_reason text,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, employee_id),
  CHECK (email_approved = (approved_email IS NOT NULL)),
  CHECK ((verified_email IS NOT NULL) = (email_verified_at IS NOT NULL))
);

CREATE TABLE staff_onboarding_batches (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organizations(id),
  approved_by text NOT NULL REFERENCES employees(id),
  action text NOT NULL CHECK (action IN ('send-all', 'resend')),
  started_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz NOT NULL,
  finished_at timestamptz,
  accepted_count integer NOT NULL DEFAULT 0 CHECK (accepted_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  interrupted boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX staff_onboarding_active_batch ON staff_onboarding_batches (org_id) WHERE finished_at IS NULL;
CREATE INDEX staff_onboarding_recent_batch ON staff_onboarding_batches (org_id, started_at DESC);

CREATE TABLE staff_onboarding_deliveries (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  employee_id text NOT NULL,
  batch_id text NOT NULL REFERENCES staff_onboarding_batches(id),
  invitation_id text NOT NULL REFERENCES invitations(id),
  to_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  retry_after timestamptz NOT NULL DEFAULT now(),
  retry_until timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  state text NOT NULL CHECK (state IN ('Sending','Accepted','Failed')),
  error_code text,
  provider_receipt text UNIQUE CHECK (provider_receipt ~ '^[A-Za-z0-9_-]{1,200}$'),
  encrypted_payload text,
  FOREIGN KEY (org_id, employee_id) REFERENCES staff_onboarding_roster(org_id, employee_id),
  CHECK ((state = 'Accepted') = (provider_receipt IS NOT NULL)),
  CHECK (state <> 'Accepted' OR encrypted_payload IS NULL)
);
CREATE INDEX staff_onboarding_latest_delivery ON staff_onboarding_deliveries (org_id, employee_id, created_at DESC, id DESC);

ALTER TABLE staff_onboarding_roster ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_onboarding_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_onboarding_deliveries ENABLE ROW LEVEL SECURITY;

DO $staff_onboarding_grants$
DECLARE
  target record;
  other_role record;
  runtime_id oid;
BEGIN
  IF current_schema() = 'public' THEN
    SELECT oid INTO runtime_id FROM pg_catalog.pg_roles WHERE rolname='walshken_production_app';
  END IF;
  IF runtime_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r
    WHERE (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolreplication OR r.rolcreatedb)
      AND pg_has_role(runtime_id,r.oid,'MEMBER')
  ) THEN
    RAISE EXCEPTION 'Unsafe staff onboarding runtime role';
  END IF;
  FOR target IN SELECT * FROM (VALUES
    ('staff_onboarding_roster','SELECT, UPDATE (email_approved,approved_email,verified_email,email_verified_at,hold_reason)'),
    ('staff_onboarding_batches','SELECT, INSERT, UPDATE (finished_at,accepted_count,failed_count,interrupted)'),
    ('staff_onboarding_deliveries','SELECT, INSERT, UPDATE (batch_id,last_attempt_at,retry_after,attempts,state,error_code,provider_receipt,encrypted_payload)')
  ) AS reviewed(table_name, permissions) LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC',target.table_name);
    FOR other_role IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN (
      'anon','authenticated','service_role','walshken_preview_app','walshken_review_app',
      'walshken_role_qa_runtime','walshken_client_qa_runtime'
    ) LOOP
      EXECUTE format('REVOKE ALL ON TABLE %I FROM %I',target.table_name,other_role.rolname);
    END LOOP;
    EXECUTE format(
      'CREATE POLICY staff_onboarding_staff_context ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (NULLIF(current_setting(%L,true),%L) IS NULL) WITH CHECK (NULLIF(current_setting(%L,true),%L) IS NULL)',
      target.table_name,'walshken.client_customer_id','','walshken.client_customer_id',''
    );
    IF runtime_id IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE %I FROM walshken_production_app',target.table_name);
      EXECUTE format('CREATE POLICY staff_onboarding_runtime ON %I FOR ALL TO walshken_production_app USING (org_id=%L) WITH CHECK (org_id=%L)',target.table_name,'walshken','walshken');
      EXECUTE format('GRANT %s ON TABLE %I TO walshken_production_app',target.permissions,target.table_name);
    END IF;
  END LOOP;
END
$staff_onboarding_grants$;
