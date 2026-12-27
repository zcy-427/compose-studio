CREATE TABLE instance_settings (
    id smallint PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    preferences jsonb NOT NULL,
    providers jsonb NOT NULL DEFAULT '[]',
    recovery_policy jsonb NOT NULL DEFAULT '{}',
    backup_policy jsonb NOT NULL DEFAULT '{}'
);

INSERT INTO instance_settings (id, preferences)
VALUES (1, '{"language":"zh-CN","theme":"light","panel":"expanded"}');

CREATE TABLE workspace_roots (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mount_key text NOT NULL UNIQUE,
    name text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('RO', 'RW'))
);
