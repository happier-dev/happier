-- A newer push replaces a waiting one and records it as "skipped"; this rule from before that state refused the row.
-- The deployment schemas own the allowed values. SQLite has not had this rule since its table was rebuilt.
ALTER TABLE "Deployment" DROP CONSTRAINT "Deployment_values_check";
