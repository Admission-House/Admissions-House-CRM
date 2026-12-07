-- An import can be shared among several chosen people ('users'), who take the new leads in turn.
-- 'user' (one person) stays for the imports already made.

ALTER TABLE lead_import_batches
  ADD COLUMN assign_to_many uuid[],
  -- Who goes first. The parts of a big file are separate imports, so each part carries the turn on from the one before.
  ADD COLUMN turn_start integer NOT NULL DEFAULT 0 CHECK (turn_start >= 0);

ALTER TABLE lead_import_batches DROP CONSTRAINT lead_import_batches_assign_mode_check;
ALTER TABLE lead_import_batches
  ADD CONSTRAINT lead_import_batches_assign_mode_check CHECK (assign_mode IN ('auto', 'none', 'user', 'users')),
  ADD CONSTRAINT lead_import_batches_many_check CHECK (
    (assign_mode = 'users') = (assign_to_many IS NOT NULL) AND (assign_to_many IS NULL OR cardinality(assign_to_many) > 0)
  );
