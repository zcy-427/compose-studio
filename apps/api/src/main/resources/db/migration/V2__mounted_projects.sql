CREATE TABLE projects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    physical_key text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_entries (
    root_id uuid NOT NULL REFERENCES workspace_roots,
    relative_path text NOT NULL,
    project_id uuid NOT NULL REFERENCES projects,
    candidates text[] NOT NULL,
    modified_at timestamptz NOT NULL,
    present boolean NOT NULL DEFAULT true,
    PRIMARY KEY (root_id, relative_path)
);
CREATE INDEX project_entries_project ON project_entries(project_id);
