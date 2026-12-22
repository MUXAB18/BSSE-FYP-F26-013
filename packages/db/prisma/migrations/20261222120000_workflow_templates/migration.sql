-- CreateTable
CREATE TABLE "workflow_templates" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL DEFAULT 'general',
    "graph" JSONB NOT NULL,
    "source_workflow_id" UUID,
    "source_version_no" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "workflow_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workflow_templates_org_id_category_idx" ON "workflow_templates"("org_id", "category");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_templates_org_id_name_key" ON "workflow_templates"("org_id", "name");

-- AddForeignKey
ALTER TABLE "workflow_templates" ADD CONSTRAINT "workflow_templates_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_templates" ADD CONSTRAINT "workflow_templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===== Hand-written part ====================================================================================================
ALTER TABLE workflow_templates ADD CONSTRAINT workflow_templates_shape CHECK (char_length(name) BETWEEN 1 AND 120 AND char_length(category) BETWEEN 1 AND 40 AND jsonb_typeof(graph) = 'object');
ALTER TABLE workflow_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workflow_templates USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
