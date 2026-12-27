# Supply Chain Recovery Walkthrough (20 Minutes)

A runnable Visra domain modeling **EU and US shipments, port congestion, untrusted customs notes (with a real prompt-injection string), high-impact holds, and row-marked DuckDB/Parquet analytics**.

Prefer to explore first with zero setup? Open the browser-local sandbox:
https://eleshvaishnav.github.io/Visra/sandbox/

## 1. Apply migrations and seed sample rows

```bash
set -a && source .env.local && set +a
node dist/src/main.js --role=cli migrate
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f examples/supply-chain/schema.sql
```

## 2. Mint scoped EU and US tokens

```bash
EU_TOK=$(node dist/src/main.js --role=cli mint-token \
  --actor=human:eu-ops --roles=ops,visra_operator \
  --ttl-seconds=3600 --attr=region=EU --attr=classification=RESTRICTED \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")

US_TOK=$(node dist/src/main.js --role=cli mint-token \
  --actor=human:us-ops --roles=ops,visra_operator \
  --ttl-seconds=3600 --attr=region=US --attr=classification=RESTRICTED \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")
```

## 3. Boot Visra with this bundle

```bash
VISRA_CONTRACT_MODULE=./examples/supply-chain/bundle.mjs \
VISRA_LAKEHOUSE_DIR=./lakehouse-example \
npm start
```

Open `http://127.0.0.1:8080/ui` and paste `EU_TOK`.

## 4. Try three core guarantees

### A. Cross-marking isolation (`404`, identical to absent)
```bash
curl -i -H "Authorization: Bearer $EU_TOK" http://127.0.0.1:8080/api/v1/objects/Shipment/SHP-201
# -> HTTP 404 TARGET_NOT_FOUND (same as a nonexistent ID)
```

### B. Taint gate blocks prompt-injected AI agent (`403 HUMAN_APPROVAL_REQUIRED`)
```bash
curl -i -X POST http://127.0.0.1:8080/api/v1/actions/holdShipment/execute \
  -H "Authorization: Bearer $EU_TOK" \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "demo-taint-1",
    "params": { "shipmentId": "SHP-104", "reason": "customs_review" },
    "envelope": {
      "touchedUntrustedFreeText": true,
      "touchedExternalDocs": false,
      "isAgentCaller": true,
      "taintSources": ["Shipment.customs_note:SHP-104"]
    }
  }'
# -> HTTP 403 HUMAN_APPROVAL_REQUIRED with canonical planHash
```

### C. Row-marked Parquet + DuckDB analytics
```bash
CSV_BODY=$(node -e "const fs=require('fs'); console.log(JSON.stringify({datasetName:'sc_delta',csvText:fs.readFileSync('examples/supply-chain/shipments-delta.csv','utf8'),visibilityMarkings:{region:'EU',classification:'RESTRICTED'}}))")
curl -s -X POST http://127.0.0.1:8080/api/v1/connectors/csv \
  -H "Authorization: Bearer $EU_TOK" -H "Content-Type: application/json" -d "$CSV_BODY"

curl -s -X POST http://127.0.0.1:8080/api/v1/lakehouse/export-dataset \
  -H "Authorization: Bearer $EU_TOK" -H "Content-Type: application/json" \
  -d '{"datasetName":"sc_delta","fileName":"sc_mixed.parquet","markingColumns":["region"]}'

EU_VIEWER=$(node dist/src/main.js --role=cli mint-token \
  --actor=human:eu-analyst --roles=viewer \
  --ttl-seconds=3600 --attr=region=EU \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")

curl -s -X POST http://127.0.0.1:8080/api/v1/lakehouse/query \
  -H "Authorization: Bearer $EU_VIEWER" -H "Content-Type: application/json" \
  -d '{"sql":"SELECT COUNT(*) AS cnt FROM read_parquet('\''sc_mixed.parquet'\'')"}'
# -> cnt = 2 (US row SHP-201 excluded before COUNT runs)
```

## 5. Watch live ops in another terminal

```bash
VISRA_WATCH_TOKEN="$EU_TOK" npm run watch -- --url=http://127.0.0.1:8080 --interval=3
```
