# Visra Watch (Static Tracker Site)

Static, zero-build public progress tracker inspired by MetalWatch VI's verification hygiene, adapted specifically for **Visra**.

- **Zero external requests / strict CSP** (`default-src 'self'; script-src 'self'; style-src 'self'`).
- **Zero `innerHTML` and zero `localStorage`**.
- **Auditable scores** calculated live from `site/data.js` (`TESTED = 1.0`, `MOCKED = 0.5`, `CODE ONLY = 0.25`, `PLANNED = 0.0`).
- **Client-side Log Analyzer** parses `npm run watch -- --json` NDJSON snapshots, Visra structured JSON HTTP logs, and `export-ir` LossReports with automatic Bearer token and `/Users/` path redaction.

## Preview locally

```bash
python3 -m http.server 4173 --directory site
```

Open `http://127.0.0.1:4173`.

## Update data

Edit `site/data.js` after new releases or live cloud checks. Every progress bar and KPI updates automatically.
