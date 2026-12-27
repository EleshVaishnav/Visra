-- Visra v1.2.0: OIDC browser SSO PKCE flow state & scheduled incremental pipeline syncs.

CREATE TABLE IF NOT EXISTS visra_sso_flows (
    state               TEXT PRIMARY KEY,
    code_verifier       TEXT NOT NULL,
    nonce               TEXT NOT NULL,
    return_to           TEXT NOT NULL DEFAULT '/ui',
    expires_at          TIMESTAMPTZ NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visra_sso_flows_exp
    ON visra_sso_flows (expires_at);

-- Never expose active PKCE code verifiers to SELECT-only visra_ro role.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'visra_ro') THEN
        REVOKE SELECT ON TABLE visra_sso_flows FROM visra_ro;
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS visra_pipeline_schedules (
    schedule_id         TEXT PRIMARY KEY,
    pipeline_id         TEXT NOT NULL REFERENCES visra_pipelines(pipeline_id) ON DELETE CASCADE,
    interval_seconds    INTEGER NOT NULL CHECK (interval_seconds >= 60 AND interval_seconds <= 604800),
    watermark_column    TEXT,
    last_watermark      TEXT,
    last_rows_synced    INTEGER NOT NULL DEFAULT 0,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    next_run_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_run_at         TIMESTAMPTZ,
    visibility_markings JSONB NOT NULL,
    created_by          TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visra_schedules_due
    ON visra_pipeline_schedules (enabled, next_run_at);
