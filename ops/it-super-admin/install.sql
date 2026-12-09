-- Apply only to the reviewed existing schema, after recovery backup and approval.
DO $it_schema$ BEGIN
 IF current_schema() NOT IN ('public','walshken_client_qa') THEN RAISE EXCEPTION 'Unexpected IT role schema'; END IF;
END $it_schema$;
CREATE TABLE staff_it_super_admin_members (
 employee_id text PRIMARY KEY REFERENCES employees(id),
 org_id text NOT NULL REFERENCES organizations(id),
 role_key text NOT NULL CHECK(role_key='IT_SUPER_ADMIN'),
 active boolean NOT NULL DEFAULT false,
 changed_by text NOT NULL REFERENCES employees(id),
 changed_at timestamptz NOT NULL DEFAULT now(),
 CHECK(employee_id<>changed_by)
);
CREATE INDEX staff_it_super_admin_org_active ON staff_it_super_admin_members(org_id,active);
ALTER TABLE staff_it_super_admin_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_it_super_admin_members FROM PUBLIC;
DO $it_grants$
DECLARE runtime text; other_role text;
BEGIN
 runtime:=CASE WHEN current_schema()='public' THEN 'walshken_production_app' ELSE 'walshken_client_qa_runtime' END;
 FOR other_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','walshken_preview_app','walshken_review_app','walshken_production_app','walshken_client_qa_runtime','walshken_role_qa_runtime') LOOP
  EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I',current_schema(),'staff_it_super_admin_members',other_role);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=runtime) THEN
  EXECUTE format('GRANT SELECT,INSERT,UPDATE(active,changed_by,changed_at) ON TABLE %I.%I TO %I',current_schema(),'staff_it_super_admin_members',runtime);
  EXECUTE format('CREATE POLICY it_runtime ON %I.%I FOR ALL TO %I USING(org_id=%L) WITH CHECK(org_id=%L)',current_schema(),'staff_it_super_admin_members',runtime,'walshken','walshken');
 END IF;
END $it_grants$;
CREATE POLICY it_staff_context ON staff_it_super_admin_members AS RESTRICTIVE FOR ALL TO PUBLIC
 USING(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
 WITH CHECK(NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
