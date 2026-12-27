import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import pg from 'pg';
import type { ActionTypeDef, ObjectTypeDef } from '../src/contract/index.js';
import type { DelegatedToken } from '../src/policy/index.js';
import { OidcJwtVerifier } from '../src/policy/oidc.js';
import {
  createPkcePair,
  isCookieCsrfSafe,
  PgSsoFlowStore,
  resolveOidcSsoConfigFromEnv,
  sanitizeReturnTo,
} from '../src/policy/sso.js';
import { signDelegatedToken } from '../src/policy/token.js';
import { asTxPool, PgLedgerStore } from '../src/ledger/pg-store.js';
import { PgStagingStore } from '../src/staging/pg-staging.js';
import { PgPipelineEngine } from '../src/pipelines/index.js';
import { DuckDbLakehouse } from '../src/lakehouse/index.js';
import { createVisraHttpHandler } from '../src/main.js';

const WRITE_URL = process.env['VISRA_LIVE_PG_URL'];
const RO_URL = process.env['VISRA_LIVE_PG_RO_URL'];
const SIGNING_KEY = 'v12-features-signing-key-minimum-32-chars-ok!!';

const EU_OP: DelegatedToken = {
  tokenId: 'tok_v12_eu_op',
  actorId: 'human:eu-op',
  callerChain: ['human:eu-op'],
  roles: ['ops', 'visra_operator'],
  attributes: { region: 'EU', classification: 'RESTRICTED' },
  expiresAtIso: '2030-01-01T00:00:00.000Z',
};

const US_OP: DelegatedToken = {
  tokenId: 'tok_v12_us_op',
  actorId: 'human:us-op',
  callerChain: ['human:us-op'],
  roles: ['ops', 'visra_operator'],
  attributes: { region: 'US', classification: 'RESTRICTED' },
  expiresAtIso: '2030-01-01T00:00:00.000Z',
};

const sharedPolicies = {
  getPolicy: () => ({
    kind: 'and' as const,
    clauses: [
      { kind: 'eq_attr' as const, column: 'region', principalAttr: 'region' },
      { kind: 'eq_attr' as const, column: 'classification', principalAttr: 'classification' },
    ],
  }),
};

const DUMMY_DEF: ObjectTypeDef = {
  typeName: 'Order',
  primaryKey: 'order_id',
  backingTable: 'visra_v12_dummy',
  markingFields: ['region', 'classification'],
  fields: {
    order_id: { name: 'order_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
    region: { name: 'region', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
    classification: { name: 'classification', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
  },
};

const NOOP_ACTION: ActionTypeDef = {
  actionName: 'nop',
  targetType: 'Order',
  targetParam: 'orderId',
  adapterTier: 'local_only',
  impact: 'low',
  requiredRoles: ['ops'],
  params: {
    orderId: { name: 'orderId', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
  },
  preconditions: [],
  planEffects: () => [],
};

function makeRs256Jwt(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid: string,
  claims: Record<string, unknown>,
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = sign('sha256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

test('OIDC SSO helpers: PKCE S256, open-redirect blocking, env validation, and CSRF guard', () => {
  const pkce = createPkcePair();
  const expectedChallenge = createHash('sha256').update(pkce.codeVerifier).digest('base64url');
  assert.equal(pkce.codeChallenge, expectedChallenge);
  assert.equal(sanitizeReturnTo('/ui?tab=explorer'), '/ui?tab=explorer');
  assert.equal(sanitizeReturnTo('//evil.example/phish'), '/ui');
  assert.equal(sanitizeReturnTo('https://evil.example'), '/ui');
  assert.equal(sanitizeReturnTo('/\\evil'), '/ui');

  const unconfigured = resolveOidcSsoConfigFromEnv({});
  assert.equal(unconfigured.ok && unconfigured.value === undefined, true);
  const blockedHttp = resolveOidcSsoConfigFromEnv({
    VISRA_OIDC_AUTHORIZATION_ENDPOINT: 'http://idp.example/auth',
    VISRA_OIDC_TOKEN_ENDPOINT: 'http://idp.example/token',
    VISRA_OIDC_CLIENT_ID: 'visra',
    VISRA_OIDC_REDIRECT_URI: 'http://127.0.0.1:8080/api/v1/auth/sso/callback',
  });
  assert.equal(blockedHttp.ok, false);

  assert.equal(
    isCookieCsrfSafe({ headers: { host: '127.0.0.1:8080', origin: 'https://evil.example' } } as http.IncomingMessage, 'POST'),
    false,
  );
  assert.equal(
    isCookieCsrfSafe({ headers: { host: '127.0.0.1:8080', 'sec-fetch-site': 'cross-site' } } as http.IncomingMessage, 'POST'),
    false,
  );
  assert.equal(
    isCookieCsrfSafe({ headers: { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' } } as http.IncomingMessage, 'POST'),
    true,
  );
  assert.equal(isCookieCsrfSafe({ headers: {} } as http.IncomingMessage, 'GET'), true);
});

test('Live DuckDB row-level Parquet markings isolate EU vs US rows and fail closed on unmarked files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visra-v12-pq-'));
  try {
    const lake = new DuckDbLakehouse({ rootDir: dir });
    if (!(await lake.isAvailable())) {
      t.skip('@duckdb/node-api optional native binary not installed');
      return;
    }

    await lake.exportRowsToParquet({
      fileName: 'mixed.parquet',
      headers: ['order_id', 'region', 'amount'],
      rows: [
        { order_id: 'o1', region: 'EU', amount: 10 },
        { order_id: 'o2', region: 'EU', amount: 25 },
        { order_id: 'o3', region: 'US', amount: 99 },
      ],
      markingColumns: ['region'],
    });
    await lake.exportRowsToParquet({
      fileName: 'unmarked.parquet',
      headers: ['order_id', 'amount'],
      rows: [{ order_id: 'x1', amount: 50 }],
    });
    await lake.exportRowsToParquet({
      fileName: 'static_eu.parquet',
      headers: ['order_id', 'amount'],
      rows: [{ order_id: 'e1', amount: 40 }],
      staticMarkings: { region: 'EU' },
    });

    const opFiles = await lake.listParquetFiles({ roles: ['visra_operator'], attributes: {} });
    assert.equal(opFiles.ok && opFiles.value.length === 3, true);

    const euViewer = { roles: ['viewer'], attributes: { region: 'EU' } };
    const usViewer = { roles: ['viewer'], attributes: { region: 'US' } };
    const noAttrViewer = { roles: ['viewer'], attributes: {} };

    const euFiles = await lake.listParquetFiles(euViewer);
    assert.equal(euFiles.ok, true);
    if (euFiles.ok) {
      assert.deepEqual(euFiles.value.map((f) => f.fileName), ['mixed.parquet', 'static_eu.parquet']);
    }

    const euAgg = await lake.runQuery({
      sql: "SELECT COUNT(*) AS cnt, SUM(amount) AS total FROM read_parquet('mixed.parquet')",
      principal: euViewer,
    });
    assert.equal(euAgg.ok, true);
    if (euAgg.ok) {
      assert.equal(euAgg.value.rowLevelFiltered, true);
      assert.deepEqual(euAgg.value.rows[0], { cnt: 2, total: 35 });
    }

    const usAgg = await lake.runQuery({
      sql: "SELECT COUNT(*) AS cnt, SUM(amount) AS total FROM read_parquet('mixed.parquet')",
      principal: usViewer,
    });
    assert.equal(usAgg.ok, true);
    if (usAgg.ok) {
      assert.deepEqual(usAgg.value.rows[0], { cnt: 1, total: 99 });
    }

    const unmarkedBlocked = await lake.runQuery({
      sql: "SELECT * FROM read_parquet('unmarked.parquet')",
      principal: euViewer,
    });
    assert.equal(unmarkedBlocked.ok, false);
    if (!unmarkedBlocked.ok) assert.equal(unmarkedBlocked.error.code, 'FORBIDDEN');

    const missingAttrBlocked = await lake.runQuery({
      sql: "SELECT * FROM read_parquet('mixed.parquet')",
      principal: noAttrViewer,
    });
    assert.equal(missingAttrBlocked.ok, false);
    if (!missingAttrBlocked.ok) assert.equal(missingAttrBlocked.error.code, 'FORBIDDEN');

    // Internal visra_mark_* column must not be selectable by non-operators.
    const hiddenColBlocked = await lake.runQuery({
      sql: "SELECT visra_mark_region FROM read_parquet('static_eu.parquet')",
      principal: euViewer,
    });
    assert.equal(hiddenColBlocked.ok, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Live PG17 + HTTP: OIDC PKCE SSO cookies, CSRF block, logout revocation, and incremental watermark syncs', async (t) => {
  if (!WRITE_URL || !RO_URL) {
    t.skip('VISRA_LIVE_PG_URL / VISRA_LIVE_PG_RO_URL not set');
    return;
  }

  const writePool = new pg.Pool({ connectionString: WRITE_URL });
  const roPool = new pg.Pool({ connectionString: RO_URL });
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'sso-k1', alg: 'RS256', use: 'sig' };

  let idpServer: http.Server | undefined;
  let visraServer: http.Server | undefined;
  const createdTables: string[] = [];

  try {
    let lastNonce = '';
    let lastChallenge = '';
    let lastVerifier = '';

    idpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/jwks') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        lastVerifier = params.get('code_verifier') ?? '';
        const computed = createHash('sha256').update(lastVerifier).digest('base64url');
        if (computed !== lastChallenge) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const accessToken = makeRs256Jwt(privateKey, 'sso-k1', {
          iss: 'https://idp.visra.test',
          aud: 'visra-api',
          sub: 'alice-sso',
          jti: 'jti-alice-1',
          roles: ['visra_operator'],
          region: 'EU',
          classification: 'RESTRICTED',
          iat: nowSec,
          exp: nowSec + 3600,
        });
        const idToken = makeRs256Jwt(privateKey, 'sso-k1', {
          iss: 'https://idp.visra.test',
          aud: 'visra-api',
          sub: 'alice-sso',
          nonce: lastNonce,
          iat: nowSec,
          exp: nowSec + 3600,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: accessToken, id_token: idToken }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => idpServer!.listen(0, '127.0.0.1', () => r()));
    const idpOrigin = `http://127.0.0.1:${(idpServer.address() as { port: number }).port}`;

    // Verify visra_ro cannot read active PKCE verifiers from visra_sso_flows.
    let roDenied = false;
    try {
      await roPool.query('SELECT * FROM visra_sso_flows LIMIT 1');
    } catch {
      roDenied = true;
    }
    assert.equal(roDenied, true, 'visra_ro must not have SELECT privilege on visra_sso_flows');

    const ledger = new PgLedgerStore({
      writePool: asTxPool(writePool),
      readOnlyPool: roPool,
      objectTypes: new Map([[DUMMY_DEF.typeName, DUMMY_DEF]]),
      actionTypes: new Map([[NOOP_ACTION.actionName, NOOP_ACTION]]),
      adapters: new Map(),
      policies: sharedPolicies,
      sourceReader: { getRow: async () => undefined },
    });
    const staging = new PgStagingStore({ writePool: asTxPool(writePool), readOnlyPool: roPool, policies: sharedPolicies });
    const pipelines = new PgPipelineEngine({ writePool: asTxPool(writePool), readOnlyPool: roPool, policies: sharedPolicies });
    const oidcVerifier = new OidcJwtVerifier({
      issuer: 'https://idp.visra.test',
      audience: 'visra-api',
      jwksUri: `${idpOrigin}/jwks`,
      allowedOrigins: [idpOrigin],
      attributeClaims: ['region', 'classification'],
    });
    const oidcSso = {
      authorizationEndpoint: `${idpOrigin}/authorize`,
      tokenEndpoint: `${idpOrigin}/token`,
      clientId: 'visra-web',
      redirectUri: 'http://127.0.0.1/api/v1/auth/sso/callback',
      scopes: 'openid profile email',
      allowedOrigins: [idpOrigin],
      cookieTtlSeconds: 3600,
      cookieSecure: false,
    };
    const ssoFlows = new PgSsoFlowStore(asTxPool(writePool));

    visraServer = http.createServer(
      createVisraHttpHandler({
        ledger,
        staging,
        pipelines,
        oidcVerifier,
        oidcSso,
        ssoFlows,
        objectTypes: new Map([[DUMMY_DEF.typeName, DUMMY_DEF]]),
        actionTypes: new Map([[NOOP_ACTION.actionName, NOOP_ACTION]]),
        policies: sharedPolicies,
        signingKey: SIGNING_KEY,
        revocation: ledger.getRevocationStore(),
      }),
    );
    await new Promise<void>((r) => visraServer!.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(visraServer.address() as { port: number }).port}`;

    // 1. PKCE login redirect
    const loginRes = await fetch(`${base}/api/v1/auth/sso/login?returnTo=/ui`, { redirect: 'manual' });
    assert.equal(loginRes.status, 302);
    const authRedirect = new URL(loginRes.headers.get('location') ?? '');
    const state = authRedirect.searchParams.get('state') ?? '';
    lastNonce = authRedirect.searchParams.get('nonce') ?? '';
    lastChallenge = authRedirect.searchParams.get('code_challenge') ?? '';
    assert.ok(state && lastNonce && lastChallenge);
    assert.equal(authRedirect.searchParams.get('code_challenge_method'), 'S256');

    // 2. Callback exchanges PKCE code and sets HttpOnly SameSite=Lax cookie
    const cbRes = await fetch(`${base}/api/v1/auth/sso/callback?code=good-code&state=${encodeURIComponent(state)}`, {
      redirect: 'manual',
    });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/ui');
    const setCookie = cbRes.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /visra_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookiePair = setCookie.split(';')[0]!;

    // 3. State replay must return 401
    const replayRes = await fetch(`${base}/api/v1/auth/sso/callback?code=good-code&state=${encodeURIComponent(state)}`, {
      redirect: 'manual',
    });
    assert.equal(replayRes.status, 401);

    // 4. Authenticated GET /api/v1/schema via HttpOnly cookie alone
    const schemaRes = await fetch(`${base}/api/v1/schema`, { headers: { cookie: cookiePair } });
    assert.equal(schemaRes.status, 200);
    const schemaJson = (await schemaRes.json()) as {
      value: { version: string; actor: { actorId: string }; features: { oidcSso: boolean; pipelineSchedules: boolean; lakehouseRowMarkings: boolean } };
    };
    assert.equal(schemaJson.value.version, '1.2.0');
    assert.equal(schemaJson.value.actor.actorId, 'oidc:alice-sso');
    assert.equal(schemaJson.value.features.oidcSso, true);
    assert.equal(schemaJson.value.features.pipelineSchedules, true);

    // 5. Cross-site cookie POST blocked by CSRF guard
    const csrfBlocked = await fetch(`${base}/api/v1/auth/sso/logout`, {
      method: 'POST',
      headers: { cookie: cookiePair, origin: 'https://evil.example' },
    });
    assert.equal(csrfBlocked.status, 403);

    // 6. Same-origin logout revokes session cookie
    const logoutRes = await fetch(`${base}/api/v1/auth/sso/logout`, {
      method: 'POST',
      headers: { cookie: cookiePair, origin: base },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await fetch(`${base}/api/v1/schema`, { headers: { cookie: cookiePair } });
    assert.equal(afterLogout.status, 401);

    // 7. Scheduled incremental pipeline sync with watermark tracking
    const suffix = Date.now();
    const inDsName = `inc_src_${suffix}`;
    const outDsName = `inc_out_${suffix}`;
    createdTables.push(`ds_${inDsName}`, `ds_${outDsName}`);

    const euSigned = signDelegatedToken(EU_OP, SIGNING_KEY);
    const usSigned = signDelegatedToken(US_OP, SIGNING_KEY);
    assert.equal(euSigned.ok && usSigned.ok, true);
    if (!euSigned.ok || !usSigned.ok) return;

    const ing = await pipelines.ingestCsv({
      datasetName: inDsName,
      csvText: 'seq,hub\n001,FRA\n002,AMS\n',
      visibilityMarkings: { region: 'EU', classification: 'RESTRICTED' },
      token: EU_OP,
    });
    assert.equal(ing.ok, true);
    if (!ing.ok) return;

    const pip = await pipelines.createPipeline({
      name: `inc_pip_${suffix}`,
      inputDatasets: [inDsName],
      outputDatasetName: outDsName,
      selectSql: `SELECT seq, hub FROM ${ing.value.backingTable}`,
      visibilityMarkings: { region: 'EU', classification: 'RESTRICTED' },
      token: EU_OP,
    });
    assert.equal(pip.ok, true);
    if (!pip.ok) return;

    const schRes = await fetch(`${base}/api/v1/pipeline-schedules`, {
      method: 'POST',
      headers: { authorization: `Bearer ${euSigned.value}`, 'content-type': 'application/json' },
      body: JSON.stringify({ pipelineId: pip.value.pipelineId, intervalSeconds: 60, watermarkColumn: 'seq' }),
    });
    assert.equal(schRes.status, 201);
    const schJson = (await schRes.json()) as { value: { scheduleId: string } };
    const scheduleId = schJson.value.scheduleId;

    // Cross-marking isolation: US operator gets 404.
    const usGet = await fetch(`${base}/api/v1/pipeline-schedules/${scheduleId}/run`, {
      method: 'POST',
      headers: { authorization: `Bearer ${usSigned.value}` },
    });
    assert.equal(usGet.status, 404);

    // Run 1: syncs 2 rows -> watermark 002
    const sync1 = await pipelines.runIncrementalSync({ scheduleId, token: EU_OP });
    assert.equal(sync1.ok, true);
    if (sync1.ok) {
      assert.equal(sync1.value.rowsSynced, 2);
      assert.equal(sync1.value.newWatermark, '002');
    }

    // Run 2 (no new rows): syncs 0 rows, watermark unchanged
    const sync2 = await pipelines.runIncrementalSync({ scheduleId, token: EU_OP });
    assert.equal(sync2.ok, true);
    if (sync2.ok) {
      assert.equal(sync2.value.rowsSynced, 0);
      assert.equal(sync2.value.newWatermark, '002');
    }

    // Insert row 003 and sync delta only
    await writePool.query(`INSERT INTO "${ing.value.backingTable}" ("seq", "hub") VALUES ('003', 'CDG')`);
    const sync3 = await pipelines.runIncrementalSync({ scheduleId, token: EU_OP });
    assert.equal(sync3.ok, true);
    if (sync3.ok) {
      assert.equal(sync3.value.rowsSynced, 1);
      assert.equal(sync3.value.previousWatermark, '002');
      assert.equal(sync3.value.newWatermark, '003');
    }
    const totalOut = await writePool.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM "${pip.value.outputTable}"`);
    assert.equal(Number(totalOut.rows[0]?.cnt), 3);

    // Force schedule due and test SKIP LOCKED single claim
    await writePool.query(`UPDATE visra_pipeline_schedules SET next_run_at = NOW() - interval '10 seconds' WHERE schedule_id = $1`, [scheduleId]);
    const claimed1 = await pipelines.claimDueSchedules(10);
    assert.equal(claimed1.some((c) => c.scheduleId === scheduleId), true);
    const claimed2 = await pipelines.claimDueSchedules(10);
    assert.equal(claimed2.some((c) => c.scheduleId === scheduleId), false);

    // Cleanup test rows & tables.
    await writePool.query(`DELETE FROM visra_pipeline_schedules WHERE schedule_id = $1`, [scheduleId]);
    await writePool.query(`DELETE FROM visra_pipeline_runs WHERE pipeline_id = $1`, [pip.value.pipelineId]);
    await writePool.query(`DELETE FROM visra_lineage_edges WHERE upstream_id = $1 OR downstream_id = $1`, [pip.value.pipelineId]);
    await writePool.query(`DELETE FROM visra_pipelines WHERE pipeline_id = $1`, [pip.value.pipelineId]);
    await writePool.query(`DELETE FROM visra_datasets WHERE name = ANY($1::text[])`, [[inDsName, outDsName]]);
    for (const tbl of createdTables) {
      await writePool.query(`DROP TABLE IF EXISTS "${tbl}"`);
    }
    await writePool.query(`DELETE FROM visra_revoked_tokens WHERE token_id LIKE 'tok_sso_%'`);
  } finally {
    idpServer?.close();
    visraServer?.close();
    await writePool.end();
    await roPool.end();
  }
});
