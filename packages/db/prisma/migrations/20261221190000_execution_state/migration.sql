-- Chunk 04: the execution engine keeps its working state in the database, never only in a worker's memory.
ALTER TABLE "workflow_executions" ADD COLUMN "state" JSONB;
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_state_object" CHECK ("state" IS NULL OR jsonb_typeof("state") = 'object');
