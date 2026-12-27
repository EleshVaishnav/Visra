/**
 * Live S3/R2/MinIO & OIDC/JWKS smoke test (scripts/live-cloud-smoke.mjs).
 *
 * Uses Visra's compiled production modules (`dist/src/storage/s3.js`, `dist/src/policy/oidc.js`).
 * Works identically against ephemeral CI MinIO/Keycloak AND real AWS S3 / R2 / Okta / Entra / Keycloak.
 * Never prints secrets, access keys, or raw bearer JWTs.
 *
 * Usage:
 *   npm run build
 *   # S3 / R2 / MinIO check:
 *   VISRA_S3_ENDPOINT=... VISRA_S3_ACCESS_KEY_ID=... VISRA_S3_SECRET_ACCESS_KEY=... \
 *   VISRA_S3_ALLOWED_ORIGINS=... VISRA_SMOKE_S3_BUCKET=... VISRA_SMOKE_S3_KEY=... \
 *   node scripts/live-cloud-smoke.mjs
 *
 *   # OIDC / JWKS check:
 *   VISRA_OIDC_ISSUER=... VISRA_OIDC_AUDIENCE=... VISRA_OIDC_JWKS_URI=... \
 *   VISRA_SMOKE_OIDC_TOKEN=... node scripts/live-cloud-smoke.mjs
 */

import assert from 'node:assert/strict';
import { fetchS3ObjectText, parseNdjsonRecords, resolveS3ConfigFromEnv } from '../dist/src/storage/s3.js';
import { OidcJwtVerifier, resolveOidcConfigFromEnv } from '../dist/src/policy/oidc.js';

let checksRun = 0;

async function runS3Smoke() {
  const bucket = (process.env['VISRA_SMOKE_S3_BUCKET'] ?? '').trim();
  const key = (process.env['VISRA_SMOKE_S3_KEY'] ?? '').trim();
  if (!bucket || !key) return false;

  const cfgRes = resolveS3ConfigFromEnv(process.env);
  assert.equal(cfgRes.ok, true, cfgRes.ok ? '' : `resolveS3ConfigFromEnv failed: ${cfgRes.error.code}: ${cfgRes.error.message}`);
  assert.ok(cfgRes.value, 'VISRA_S3_ENDPOINT must be set when VISRA_SMOKE_S3_BUCKET/KEY are set');

  const fetchRes = await fetchS3ObjectText({ config: cfgRes.value, bucket, key });
  assert.equal(fetchRes.ok, true, fetchRes.ok ? '' : `fetchS3ObjectText failed: ${fetchRes.error.code}: ${fetchRes.error.message}`);
  assert.ok(fetchRes.value.length > 0, 'Fetched S3 object body must be non-empty');

  const fmt = (process.env['VISRA_SMOKE_S3_FORMAT'] ?? '').trim().toLowerCase();
  if (fmt === 'ndjson') {
    const parsed = parseNdjsonRecords(fetchRes.value);
    assert.equal(parsed.ok, true, parsed.ok ? '' : `parseNdjsonRecords failed: ${parsed.error.message}`);
    const minRows = Number(process.env['VISRA_SMOKE_S3_MIN_ROWS'] ?? '1');
    assert.ok(parsed.value.rows.length >= minRows, `Expected >= ${minRows} NDJSON rows, got ${parsed.value.rows.length}`);
    console.log(`S3_SMOKE_OK: origin=${cfgRes.value.endpoint} bucket=${bucket} bytes=${fetchRes.value.length} ndjsonRows=${parsed.value.rows.length} cols=${parsed.value.headers.join(',')}`);
  } else {
    console.log(`S3_SMOKE_OK: origin=${cfgRes.value.endpoint} bucket=${bucket} bytes=${fetchRes.value.length}`);
  }

  // Verify wrong key fails cleanly with TARGET_NOT_FOUND.
  const missRes = await fetchS3ObjectText({ config: cfgRes.value, bucket, key: `${key}.missing-${Date.now()}` });
  assert.equal(missRes.ok, false, 'Expected missing S3 key to fail closed');
  assert.equal(missRes.error.code, 'TARGET_NOT_FOUND', `Expected TARGET_NOT_FOUND, got ${missRes.error.code}`);

  checksRun += 1;
  return true;
}

async function runOidcSmoke() {
  const token = (process.env['VISRA_SMOKE_OIDC_TOKEN'] ?? '').trim();
  if (!token) return false;

  const cfgRes = resolveOidcConfigFromEnv(process.env);
  assert.equal(cfgRes.ok, true, cfgRes.ok ? '' : `resolveOidcConfigFromEnv failed: ${cfgRes.error.code}: ${cfgRes.error.message}`);
  assert.ok(cfgRes.value, 'VISRA_OIDC_ISSUER must be set when VISRA_SMOKE_OIDC_TOKEN is set');

  const verifier = new OidcJwtVerifier(cfgRes.value);
  const nowIso = new Date().toISOString();

  const verified = await verifier.verifyJwt(token, nowIso);
  assert.equal(verified.ok, true, verified.ok ? '' : `verifyJwt failed: ${verified.error.code}: ${verified.error.message}`);

  const expectRole = (process.env['VISRA_SMOKE_EXPECT_ROLE'] ?? '').trim();
  if (expectRole) {
    assert.ok(
      verified.value.roles.includes(expectRole),
      `Expected role "${expectRole}" in verified token roles [${verified.value.roles.join(',')}]`,
    );
  }
  const expectAttr = (process.env['VISRA_SMOKE_EXPECT_ATTR'] ?? '').trim();
  if (expectAttr) {
    const eq = expectAttr.indexOf('=');
    if (eq > 0) {
      const k = expectAttr.slice(0, eq);
      const v = expectAttr.slice(eq + 1);
      assert.equal(
        verified.value.attributes[k],
        v,
        `Expected attribute ${k}="${v}", got "${verified.value.attributes[k] ?? ''}"`,
      );
    }
  }

  // Verify tampered signature is rejected.
  const parts = token.split('.');
  assert.equal(parts.length, 3, 'OIDC test token must be a 3-segment JWT');
  const sig = parts[2];
  const flipped = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
  const tampered = `${parts[0]}.${parts[1]}.${flipped}`;
  const badRes = await verifier.verifyJwt(tampered, nowIso);
  assert.equal(badRes.ok, false, 'Tampered JWT signature must be rejected');

  console.log(
    `OIDC_SMOKE_OK: issuer=${cfgRes.value.issuer} actor=${verified.value.actorId} roles=${verified.value.roles.length} attrKeys=${Object.keys(verified.value.attributes).sort().join(',')}`,
  );
  checksRun += 1;
  return true;
}

await runS3Smoke();
await runOidcSmoke();

if (checksRun === 0) {
  console.error(
    'No smoke target configured. Set VISRA_SMOKE_S3_BUCKET + VISRA_SMOKE_S3_KEY (with VISRA_S3_*) and/or VISRA_SMOKE_OIDC_TOKEN (with VISRA_OIDC_*).',
  );
  process.exit(2);
}
console.log(`LIVE_CLOUD_SMOKE_PASSED: ${checksRun} target(s) verified.`);
