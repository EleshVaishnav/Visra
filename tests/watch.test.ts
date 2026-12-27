import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import pg from 'pg';
import type { ActionTypeDef, ObjectTypeDef } from '../src/contract/index.js';
import type { DelegatedToken } from '../src/policy/index.js';
import { signDelegatedToken } from '../src/policy/token.js';
import { asTxPool, PgLedgerStore } from '../src/ledger/pg-store.js';
import { PgApprovalStore } from '../src/ledger/approvals.js';
import { PgStagingStore } from '../src/staging/pg-staging.js';
import { PgClusterCoordinator, PgJobQueue } from '../src/cluster/index.js';
import {
  diffWatchSnapshots,
  fetchWatchSnapshot,
  formatWatchTerminal,
  parseWatchArgs,
  runWatchLoop,
  type WatchSnapshot,
} from '../src/watch/index.js';
import { createVisraHttpHandler } from '../src/main.js';

const WRITE_URL = process.env['VISRA_LIVE_PG_URL'];
const RO_URL = process.env['VISRA_LIVE_PG_RO_URL'];
const SIGNING_KEY = 'watch-test-signing-key-minimum-32-chars-ok!!!!';

const OP_TOKEN: DelegatedToken = {
  tokenId: 'tok_watch_op',
  actorId: 'human:watch-ops',
  callerChain: ['human:watch-ops'],
  roles: ['ops', 'visra_operator'],
  attributes: { region: 'EU', classification: 'RESTRICTED' },
  expiresAtIso: '2030-01-01T00:00:00.000Z',
};

const VIEWER_TOKEN: DelegatedToken = {
  tokenId: 'tok_watch_viewer',
  actorId: 'human:watch-viewer',
  callerChain: ['human:watch-viewer'],
  roles: ['viewer'],
  attributes: { region: 'EU', classification: 'RESTRICTED' },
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

const SHIPMENT_DEF: ObjectTypeDef = {
  typeName: 'Shipment',
  primaryKey: 'shipment_id',
  backingTable: 'visra_watch_dummy',
  markingFields: ['region', 'classification'],
  fields: {
    shipment_id: { name: 'shipment_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
    region: { name: 'region', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
    classification: { name: 'classification', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
  },
};

const NOOP_ACTION: ActionTypeDef = {
  actionName: 'holdShipment',
  targetType: 'Shipment',
  targetParam: 'shipmentId',
  adapterTier: 'local_only',
  impact: 'high',
  requiredRoles: ['ops'],
  params: {
    shipmentId: { name: 'shipmentId', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
  },
  preconditions: [],
  planEffects: () => [],
};

test('parseWatchArgs validates URL, interval, timeout, and env token without echoing secrets', () => {
  const okRes = parseWatchArgs(
    ['--url=http://127.0.0.1:9090/', '--interval=5', '--once', '--json', '--fail-on-frozen'],
    { VISRA_WATCH_TOKEN: 'secret-token-value' },
    true,
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.value.baseUrl, 'http://127.0.0.1:9090');
    assert.equal(okRes.value.intervalSeconds, 5);
    assert.equal(okRes.value.once, true);
    assert.equal(okRes.value.json, true);
    assert.equal(okRes.value.failOnFrozen, true);
    assert.equal(okRes.value.color, false);
  }

  const missingToken = parseWatchArgs([], {}, false);
  assert.equal(missingToken.ok, false);
  const badUrl = parseWatchArgs(['--url=file:///etc/passwd'], { VISRA_TOKEN: 'x' }, false);
  assert.equal(badUrl.ok, false);
  const badInterval = parseWatchArgs(['--interval=0'], { VISRA_TOKEN: 'x' }, false);
  assert.equal(badInterval.ok, false);
  const customEnv = parseWatchArgs(['--token-env=MY_TOK'], { MY_TOK: 'abc' }, false);
  assert.equal(customEnv.ok && customEnv.value.token === 'abc', true);
});

test('diffWatchSnapshots and formatWatchTerminal detect health, frozen, approval, DLQ, and node transitions', () => {
  const base: WatchSnapshot = {
    capturedAtIso: '2026-12-26T13:00:00.000Z',
    baseUrl: 'http://127.0.0.1:8080',
    health: { status: 'ok', version: '1.1.0', latencyMs: 4, error: null },
    authError: null,
    clusterAccess: 'ok',
    cluster: {
      activeNodes: 2,
      staleNodes: 0,
      fencedEntities: 0,
      readReplicaCount: 1,
      leases: [{ leaseName: 'reconciler', holderId: 'rec-1', fencingToken: 7, expiresAtIso: '2026-12-26T13:01:00.000Z' }],
      jobCounts: { QUEUED: 1, LEASED: 0, SUCCEEDED: 5, FAILED: 0, DEAD_LETTER: 0 },
    },
    approvals: [],
    frozen: [],
    jobs: [],
    warnings: [],
  };

  const next: WatchSnapshot = {
    ...base,
    capturedAtIso: '2026-12-26T13:00:05.000Z',
    health: { status: 'degraded', version: '1.1.0', latencyMs: 12, error: 'HTTP 503' },
    cluster: {
      ...base.cluster!,
      activeNodes: 1,
      staleNodes: 1,
      fencedEntities: 1,
      jobCounts: { QUEUED: 0, LEASED: 0, SUCCEEDED: 5, FAILED: 0, DEAD_LETTER: 1 },
    },
    approvals: [
      {
        approvalId: 'apr_1',
        actionName: 'holdShipment',
        entityType: 'Shipment',
        entityId: 'S-1',
        requestedBy: 'agent:aip',
        createdAtIso: '2026-12-26T12:59:00.000Z',
      },
    ],
    frozen: [
      {
        actionId: 'act_1',
        actionType: 'holdShipment',
        entityType: 'Shipment',
        entityId: 'S-2',
        state: 'UNKNOWN_OUTCOME',
        actorId: 'human:ops',
        lastErrorCode: 'TIMEOUT',
        updatedAtIso: '2026-12-26T12:58:00.000Z',
      },
    ],
    jobs: [
      { jobId: 'job_1', kind: 'pipeline_run', status: 'DEAD_LETTER', attempts: 3, maxAttempts: 3, lastError: 'boom' },
    ],
  };

  const events = diffWatchSnapshots(base, next);
  const kinds = events.map((e) => e.kind);
  assert.deepEqual(kinds, [
    'HEALTH_CHANGED',
    'NEW_FROZEN',
    'NEW_APPROVAL',
    'JOB_DEAD_LETTER',
    'NODE_COUNT_CHANGED',
  ]);

  const rendered = formatWatchTerminal(next, events, { color: false, intervalSeconds: 3 });
  assert.match(rendered, /VISRA WATCH/);
  assert.match(rendered, /DEGRADED/);
  assert.match(rendered, /UNKNOWN_OUTCOME/);
  assert.match(rendered, /holdShipment Shipment:S-1/);
  assert.match(rendered, /DEAD_LETTER=1/);
  assert.match(rendered, /reconciler=rec-1\(#7\)/);
  assert.match(rendered, /RECENT EVENTS/);
});

test('Live HTTP + PG17 watch polls cluster, approvals, frozen queue, jobs, handles 403, and exits 2 on --fail-on-frozen', async (t) => {
  if (!WRITE_URL || !RO_URL) {
    t.skip('VISRA_LIVE_PG_URL / VISRA_LIVE_PG_RO_URL not set');
    return;
  }

  const writePool = new pg.Pool({ connectionString: WRITE_URL });
  const roPool = new pg.Pool({ connectionString: RO_URL });
  let server: http.Server | undefined;

  try {
    await writePool.query(
      'TRUNCATE visra_action_journal, visra_entity_fences, visra_approval_requests, visra_job_queue, visra_cluster_nodes, visra_leader_leases CASCADE',
    );

    const ledger = new PgLedgerStore({
      writePool: asTxPool(writePool),
      readOnlyPool: roPool,
      objectTypes: new Map([[SHIPMENT_DEF.typeName, SHIPMENT_DEF]]),
      actionTypes: new Map([[NOOP_ACTION.actionName, NOOP_ACTION]]),
      adapters: new Map(),
      policies: sharedPolicies,
      sourceReader: { getRow: async () => undefined },
    });
    const staging = new PgStagingStore({ writePool: asTxPool(writePool), readOnlyPool: roPool, policies: sharedPolicies });
    const approvals = new PgApprovalStore({ writePool: asTxPool(writePool), readOnlyPool: roPool, policies: sharedPolicies });
    const cluster = new PgClusterCoordinator({ writePool: asTxPool(writePool), readOnlyPool: roPool });
    const jobQueue = new PgJobQueue({ writePool: asTxPool(writePool), readOnlyPool: roPool });

    await cluster.heartbeat({ nodeId: 'watch-api-1', role: 'server', version: '1.1.0' });
    await cluster.tryAcquireOrRenewLeader({ leaseName: 'reconciler', holderId: 'watch-api-1', leaseSeconds: 60 });
    await jobQueue.enqueue({
      kind: 'reconcile_batch',
      payload: {},
      visibilityMarkings: { region: 'EU', classification: 'RESTRICTED' },
      token: OP_TOKEN,
    });
    await approvals.createRequest({
      actionName: 'holdShipment',
      idempotencyKey: 'idem_watch_apr',
      entityType: 'Shipment',
      entityId: 'S-10',
      params: { shipmentId: 'S-10' },
      planHash: 'hash_watch_1',
      proposedDiff: { status: 'held' },
      taintReasons: ['UNTRUSTED_FREE_TEXT'],
      requesterToken: OP_TOKEN,
      visibilityMarkings: { region: 'EU', classification: 'RESTRICTED' },
      nowIso: new Date().toISOString(),
    });
    await writePool.query(
      `INSERT INTO visra_action_journal
        (action_id, action_type, idempotency_key, entity_type, entity_id, state, adapter_tier,
         actor_id, caller_chain, token_expires_at, taint_status, plan_hash, local_delta,
         visibility_markings, last_error_code)
       VALUES
        ('act_watch_frozen', 'holdShipment', 'idem_watch_frozen', 'Shipment', 'S-20', 'UNKNOWN_OUTCOME',
         'idempotent', 'human:watch-ops', '["human:watch-ops"]'::jsonb, NOW() + interval '1 hour',
         'clean', 'hash_frozen_1', '{}'::jsonb,
         '{"region":"EU","classification":"RESTRICTED"}'::jsonb, 'TIMEOUT')`,
    );
    await writePool.query(
      `INSERT INTO visra_entity_fences (entity_type, entity_id, action_id, lock_state)
       VALUES ('Shipment', 'S-20', 'act_watch_frozen', 'UNKNOWN_OUTCOME')`,
    );

    const opSigned = signDelegatedToken(OP_TOKEN, SIGNING_KEY);
    const viewerSigned = signDelegatedToken(VIEWER_TOKEN, SIGNING_KEY);
    assert.equal(opSigned.ok && viewerSigned.ok, true);
    if (!opSigned.ok || !viewerSigned.ok) return;

    server = http.createServer(
      createVisraHttpHandler({
        ledger,
        staging,
        approvals,
        cluster,
        jobQueue,
        objectTypes: new Map([[SHIPMENT_DEF.typeName, SHIPMENT_DEF]]),
        actionTypes: new Map([[NOOP_ACTION.actionName, NOOP_ACTION]]),
        policies: sharedPolicies,
        signingKey: SIGNING_KEY,
        revocation: ledger.getRevocationStore(),
        pingHealth: async () => true,
      }),
    );
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    // Operator snapshot sees all queues + cluster summary.
    const snap = await fetchWatchSnapshot({ baseUrl, token: opSigned.value });
    assert.equal(snap.health.status, 'ok');
    assert.equal(snap.clusterAccess, 'ok');
    assert.equal(snap.cluster?.activeNodes, 1);
    assert.equal(snap.cluster?.fencedEntities, 1);
    assert.equal(snap.approvals.length, 1);
    assert.equal(snap.frozen.length, 1);
    assert.equal(snap.frozen[0]?.actionId, 'act_watch_frozen');
    assert.equal(snap.jobs.length, 1);

    // Non-operator gets graceful clusterAccess='forbidden' instead of crashing.
    const viewerSnap = await fetchWatchSnapshot({ baseUrl, token: viewerSigned.value });
    assert.equal(viewerSnap.clusterAccess, 'forbidden');
    assert.equal(viewerSnap.cluster, null);

    // --once --json --fail-on-frozen emits NDJSON (without token) and returns exit code 2.
    const lines: string[] = [];
    const code = await runWatchLoop(
      {
        baseUrl,
        token: opSigned.value,
        tokenEnvName: 'VISRA_WATCH_TOKEN',
        intervalSeconds: 3,
        once: true,
        json: true,
        failOnFrozen: true,
        color: false,
        timeoutMs: 5000,
      },
      { writeOut: (chunk) => lines.push(chunk), isTty: false },
    );
    assert.equal(code, 2);
    const outText = lines.join('');
    assert.equal(outText.includes(opSigned.value), false, 'token must never be printed');
    const parsed = JSON.parse(outText.trim()) as { type: string; snapshot: WatchSnapshot };
    assert.equal(parsed.type, 'snapshot');
    assert.equal(parsed.snapshot.frozen.length, 1);

    // Clean up test rows.
    await writePool.query(
      'TRUNCATE visra_action_journal, visra_entity_fences, visra_approval_requests, visra_job_queue, visra_cluster_nodes, visra_leader_leases CASCADE',
    );
  } finally {
    server?.close();
    await writePool.end();
    await roPool.end();
  }
});
