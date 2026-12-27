-- Visra v1.3.0: Allow declarative Operational Apps ('app') in visra_saved_views.

ALTER TABLE visra_saved_views
    DROP CONSTRAINT IF EXISTS visra_saved_views_kind_check;

ALTER TABLE visra_saved_views
    ADD CONSTRAINT visra_saved_views_kind_check
    CHECK (kind IN ('explorer', 'analytics', 'app'));
