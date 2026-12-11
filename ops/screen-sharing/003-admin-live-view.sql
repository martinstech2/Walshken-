-- Add one default-off organization setting to the existing monitoring system.
-- Apply to the reviewed target schema only; no consent or viewer records are rewritten.
DO $admin_monitoring_policy$
DECLARE runtime_name text;
BEGIN
 IF current_schema() NOT IN ('public','walshken_client_qa') THEN RAISE EXCEPTION 'Unexpected monitoring schema'; END IF;
 ALTER TABLE organizations ADD COLUMN IF NOT EXISTS admin_live_monitoring_enabled boolean NOT NULL DEFAULT false;
 runtime_name:=CASE WHEN current_schema()='walshken_client_qa' THEN 'walshken_client_qa_runtime' ELSE 'walshken_production_app' END;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=runtime_name) THEN
  EXECUTE format('GRANT SELECT (admin_live_monitoring_enabled), UPDATE (admin_live_monitoring_enabled) ON TABLE organizations TO %I',runtime_name);
 END IF;
END $admin_monitoring_policy$;
