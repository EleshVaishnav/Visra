-- Realistic Visra Example: Service Incident Operations (examples/incident-ops/schema.sql)

CREATE TABLE IF NOT EXISTS io_services (
    service_id              TEXT PRIMARY KEY,
    service_name            TEXT NOT NULL,
    status                  TEXT NOT NULL CHECK (status IN ('healthy', 'degraded', 'frozen')),
    last_postmortem_excerpt TEXT,
    team                    TEXT NOT NULL,
    env                     TEXT NOT NULL,
    freeze_ticket           TEXT
);

INSERT INTO io_services (service_id, service_name, status, last_postmortem_excerpt, team, env, freeze_ticket) VALUES
    ('svc-payments', 'Payments Gateway', 'degraded', 'Retry storm triggered after downstream TLS rotation.', 'payments', 'prod', NULL),
    ('svc-ledger', 'Settlement Ledger', 'healthy', 'Nominal throughput.', 'payments', 'prod', NULL),
    ('svc-search', 'Search Indexer', 'healthy', 'Isolated to search team.', 'search', 'prod', NULL)
ON CONFLICT (service_id) DO NOTHING;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'visra_ro') THEN
        GRANT SELECT ON TABLE io_services TO visra_ro;
    END IF;
END
$$;
