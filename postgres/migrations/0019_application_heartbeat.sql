-- The monitor also records when the application last answered. Additive: the previous
-- release ignores the new row, so its image can still run on this schema.
ALTER TABLE service_heartbeats DROP CONSTRAINT service_heartbeats_service_check;
ALTER TABLE service_heartbeats ADD CONSTRAINT service_heartbeats_service_check
  CHECK (service IN ('application','worker','scheduler','monitor'));
