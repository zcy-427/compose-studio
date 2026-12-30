CREATE TABLE save_batches (
    project_id uuid NOT NULL REFERENCES projects,
    request_id uuid NOT NULL,
    base_revision bigint NOT NULL,
    state text NOT NULL CHECK (state IN ('PREPARED', 'SAVED', 'ROLLED_BACK')),
    recovery jsonb NOT NULL,
    results jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, request_id)
);

CREATE UNIQUE INDEX one_pending_save ON save_batches(project_id) WHERE state = 'PREPARED';
