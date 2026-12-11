-- Add policy and managed-group markers to existing tables; preserve all data.
-- Apply separately to public and walshken_client_qa, never cross schemas.
-- NULL on existing organizations retains their legacy configuration until an
-- authorized administrator explicitly selects ON or OFF.
DO $communication_management$
DECLARE runtime_name text;
BEGIN
 IF current_schema() NOT IN ('public','walshken_client_qa') THEN RAISE EXCEPTION 'Unexpected communication schema'; END IF;
 ALTER TABLE organizations ADD COLUMN IF NOT EXISTS communication_all_employees boolean;
 ALTER TABLE conversations ADD COLUMN IF NOT EXISTS cross_department_managed boolean NOT NULL DEFAULT false;
 runtime_name:=CASE WHEN current_schema()='public' THEN 'walshken_production_app' ELSE 'walshken_client_qa_runtime' END;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=runtime_name) THEN
  EXECUTE format('GRANT SELECT (communication_all_employees), UPDATE (communication_all_employees) ON TABLE organizations TO %I',runtime_name);
  EXECUTE format('GRANT SELECT (cross_department_managed), INSERT (cross_department_managed) ON TABLE conversations TO %I',runtime_name);
 END IF;
END $communication_management$;
