BEGIN;

DO $$
DECLARE
  t1 uuid;
  t2 uuid;
  probe_id uuid;
BEGIN
  INSERT INTO zenithjoy.tenants (name) VALUES ('e2e-t1-' || gen_random_uuid()) RETURNING id INTO t1;
  INSERT INTO zenithjoy.tenants (name) VALUES ('e2e-t2-' || gen_random_uuid()) RETURNING id INTO t2;
  INSERT INTO zenithjoy.acquisition_leads (tenant_id, nickname)
    VALUES (t1, 'e2e-tenant-probe') RETURNING id INTO probe_id;

  IF NOT EXISTS (SELECT 1 FROM zenithjoy.acquisition_leads WHERE tenant_id = t1 AND id = probe_id) THEN
    RAISE EXCEPTION 'Lead missing from its own tenant';
  END IF;
  IF EXISTS (SELECT 1 FROM zenithjoy.acquisition_leads WHERE tenant_id = t2 AND id = probe_id) THEN
    RAISE EXCEPTION 'Lead visible under a different tenant';
  END IF;
END;
$$;

ROLLBACK;
