import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import pg from 'pg';
import type { ActionTypeDef, ObjectTypeDef } from '../src/contract/index.js';
import type { DelegatedToken } from '../src/policy/index.js';
import { signDelegatedToken } from '../src/policy/token.js';
import { asTxPool, PgLedgerStore } from '../src/ledger/pg-store.js';
import { PgStagingStore } from '../src/staging/pg-staging.js';
import { PgSavedViewsStore, validateAppConfig } from '../src/views/index.js';
import { createVisraHttpHandler } from '../src/main.js';

const WRITE_URL = process.env['VISRA_LIVE_PG_URL'];
const RO_URL = process.env['VISRA_LIVE_PG_RO_URL'];
const SIGNING_KEY = 'v13-apps-signing-key-minimum-32-chars-ok!!!!!!';

const EU_OP: DelegatedToken = {
  tokenId: 'tok_app_eu',
  actorId: 'human:eu-app-op',
  callerChain: ['human:eu-app-op'],
  roles: ['ops', 'visra_operator'],
  attributes: { region: 'EU', classification: 'RESTRICTED' },
  expiresAtIso: '2030-01-01T00:00:00.000Z',
};

const US_OP: DelegatedToken = {
  tokenId: 'tok_app_us',
  actorId: 'human:us-app-op',
  callerChain: ['human:us-app-op'],
  roles: ['ops', 'visra_operator'],
  attributes: { region: 'US', classification: 'RESTRICTED' },
  expiresAtIso: '2030-01-01T00:00:00.000Z',
};

const policies = {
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
  backingTable: 'visra_v13_dummy',
  markingFields: ['region', 'classification'],
  fields: {
    shipment_id: { name: 'shipment_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
    status: { name: 'status', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
    region: { name: 'region', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
    classification: { name: 'classification', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
  },
};

const HOLD_ACTION: ActionTypeDef = {
  actionName: 'holdShipment',
  targetType: 'Shipment',
  targetParam: 'shipmentId',
  adapterTier: 'local_only',
  impact: 'low',
  requiredRoles: ['ops'],
  params: {
    shipmentId: { name: 'shipmentId', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
  },
  preconditions: [],
  planEffects: () => [],
};

test('validateAppConfig enforces widget limits, allowed types, and valid identifiers', () => {
  const valid = validateAppConfig({
    title: 'EU Operations Desk',
    description: 'Counts and holds',
    widgets: [
      { type: 'kpi_count', label: 'Total Shipments', targetType: 'Shipment' },
      { type: 'bar_chart', label: 'By Status', sourceKind: 'object', target: 'Shipment', groupBy: 'status' },
      { type: 'object_table', label: 'Recent', targetType: 'Shipment', limit: 10 },
      { type: 'action_button', label: 'Hold', actionName: 'holdShipment' },
    ],
  });
  assert.equal(valid.ok, true);

  assert.equal(validateAppConfig({ title: '', widgets: [] }).ok, false);
  assert.equal(
    validateAppConfig({
      title: 'Bad widget',
      widgets: [{ type: 'raw_html', label: 'XSS', html: '<script>' }],
    }).ok,
    false,
  );
  assert.equal(
    validateAppConfig({
      title: 'Bad identifier',
      widgets: [{ type: 'kpi_count', label: 'Bad', targetType: 'Shipment; DROP TABLE x' }],
    }).ok,
    false,
  );
  assert.equal(
    validateAppConfig({
      title: 'Too many',
      widgets: Array.from({ length: 13 }, (_, i) => ({ type: 'kpi_count', label: `W${i}`, targetType: 'Shipment' })),
    }).ok,
    false,
  );
});

test('Live PG17 + HTTP: Operational Apps CRUD, visibility isolation, and schema discovery', async (t) => {
  if (!WRITE_URL || !RO_URL) {
    t.skip('VISRA_LIVE_PG_URL / VISRA_LIVE_PG_RO_URL not set');
    return;
  }

  const writePool = new pg.Pool({ connectionString: WRITE_URL });
  const roPool = new pg.Pool({ connectionString: RO_URL });
  let server: http.Server | undefined;

  try {
    await writePool.query('TRUNCATE "visra_saved_views"');
    const ledger = new PgLedgerStore({
      writePool: asTxPool(writePool),
      readOnlyPool: roPool,
      objectTypes: new Map([[SHIPMENT_DEF.typeName, SHIPMENT_DEF]]),
      actionTypes: new Map([[HOLD_ACTION.actionName, HOLD_ACTION]]),
      adapters: new Map(),
      policies,
      sourceReader: { getRow: async () => undefined },
    });
    const staging = new PgStagingStore({ writePool: asTxPool(writePool), readOnlyPool: roPool, policies });
    const views = new PgSavedViewsStore({ writePool: asTxPool(writePool), readOnlyPool: roPool, policies });

    const euTok = signDelegatedToken(EU_OP, SIGNING_KEY);
    const usTok = signDelegatedToken(US_OP, SIGNING_KEY);
    assert.equal(euTok.ok && usTok.ok, true);
    if (!euTok.ok || !usTok.ok) return;

    server = http.createServer(
      createVisraHttpHandler({
        ledger,
        staging,
        views,
        objectTypes: new Map([[SHIPMENT_DEF.typeName, SHIPMENT_DEF]]),
        actionTypes: new Map([[HOLD_ACTION.actionName, HOLD_ACTION]]),
        policies,
        signingKey: SIGNING_KEY,
        revocation: ledger.getRevocationStore(),
      }),
    );
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const schemaJson = (await (
      await fetch(`${base}/api/v1/schema`, { headers: { authorization: `Bearer ${euTok.value}` } })
    ).json()) as { value: { version: string; features: { apps: boolean } } };
    assert.equal(schemaJson.value.version, '1.3.0');
    assert.equal(schemaJson.value.features.apps, true);

    // Invalid app rejected with 400
    const badRes = await fetch(`${base}/api/v1/views`, {
      method: 'POST',
      headers: { authorization: `Bearer ${euTok.value}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad',
        kind: 'app',
        config: { title: 'Bad', widgets: [{ type: 'raw_html', label: 'X' }] },
        visibilityMarkings: { region: 'EU', classification: 'RESTRICTED' },
      }),
    });
    assert.equal(badRes.status, 400);

    // Create valid EU app
    const createRes = await fetch(`${base}/api/v1/views`, {
      method: 'POST',
      headers: { authorization: `Bearer ${euTok.value}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'EU Control Desk',
        kind: 'app',
        config: {
          title: 'EU Control Desk',
          description: 'Live Shipment KPIs and hold action',
          widgets: [
            { type: 'kpi_count', label: 'Total Shipments', targetType: 'Shipment' },
            { type: 'action_button', label: 'Hold Shipment', actionName: 'holdShipment' },
          ],
        },
        visibilityMarkings: { region: 'EU', classification: 'RESTRICTED' },
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { value: { viewId: string; kind: string } };
    assert.equal(created.value.kind, 'app');

    // EU lists 1 app; US lists 0 and cannot delete (404)
    const euList = (await (
      await fetch(`${base}/api/v1/views?kind=app`, { headers: { authorization: `Bearer ${euTok.value}` } })
    ).json()) as { value: { viewId: string }[] };
    assert.equal(euList.value.length, 1);

    const usList = (await (
      await fetch(`${base}/api/v1/views?kind=app`, { headers: { authorization: `Bearer ${usTok.value}` } })
    ).json()) as { value: { viewId: string }[] };
    assert.equal(usList.value.length, 0);

    const usDel = await fetch(`${base}/api/v1/views/${created.value.viewId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${usTok.value}` },
    });
    assert.equal(usDel.status, 404);

    // EU deletes cleanly
    const euDel = await fetch(`${base}/api/v1/views/${created.value.viewId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${euTok.value}` },
    });
    assert.equal(euDel.status, 200);
  } finally {
    server?.close();
    await writePool.end();
    await roPool.end();
  }
});
