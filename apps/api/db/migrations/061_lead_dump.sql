-- The lead dump: a Super Admin can take leads back from counsellors (for example after a big import went out) and keep
-- them in their own name until they are handed out again. "Dump" is not a status and nothing is deleted: a lead in the
-- dump is an ordinary lead whose owner is a Super Admin. It needs no new table, only a permission, so that the right
-- stays with the Super Admin role and a company can still give it to another role from Roles.

INSERT INTO permissions (code, module, description) VALUES
  ('lead.dump', 'lead', 'Take leads back from counsellors into the dump and hand them out again');

INSERT INTO role_permissions (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.system_key = 'super_admin' AND p.code = 'lead.dump'
ON CONFLICT DO NOTHING;
