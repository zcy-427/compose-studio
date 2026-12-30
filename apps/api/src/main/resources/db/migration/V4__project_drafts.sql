ALTER TABLE projects ADD COLUMN revision bigint NOT NULL DEFAULT 0;

CREATE TABLE project_drafts (
    project_id uuid PRIMARY KEY REFERENCES projects,
    snapshot jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
