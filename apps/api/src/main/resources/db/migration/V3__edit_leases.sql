CREATE TABLE edit_leases (
    project_id uuid PRIMARY KEY REFERENCES projects,
    generation bigint NOT NULL CHECK (generation > 0),
    root_id uuid NOT NULL REFERENCES workspace_roots,
    relative_path text NOT NULL,
    holder_ref uuid,
    tab_id uuid NOT NULL,
    device text NOT NULL CHECK (device IN ('mobile', 'desktop')),
    last_active timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    requested_until timestamptz
);
