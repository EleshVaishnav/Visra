# Incident Operations Example

A minimal second Visra vertical modeling **service ownership boundaries (`team` + `env`), untrusted postmortem text, and high-impact deploy freezes (`declareFreeze`)**.

```bash
set -a && source .env.local && set +a
node dist/src/main.js --role=cli migrate
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f examples/incident-ops/schema.sql

PAYMENTS_TOK=$(node dist/src/main.js --role=cli mint-token \
  --actor=human:oncall-1 --roles=sre,visra_operator \
  --ttl-seconds=3600 --attr=team=payments --attr=env=prod \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")

VISRA_CONTRACT_MODULE=./examples/incident-ops/bundle.mjs npm start
```

With `PAYMENTS_TOK`, `svc-payments` and `svc-ledger` are visible, while `svc-search` returns `404 TARGET_NOT_FOUND`.
