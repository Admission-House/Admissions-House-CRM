-- The lead dump panel reads the take-backs and hand-outs from the audit log, newest first. The log also holds every
-- sign-in and setting change, so without this the database would walk past all of those to find them. The index holds
-- only those two actions, so it stays tiny, and it follows the monthly partitions of the log.

CREATE INDEX audit_logs_lead_dump_idx ON audit_logs (tenant_id, created_at DESC)
  WHERE action IN ('lead.take_back', 'lead.hand_out');
