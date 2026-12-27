// Real Visra Domain Bundle: Billing Refunds & Chargeback Firewall
// Uses a certified HTTP adapter (`reconcilable_read_after_write`) with distinct
// read-only and write credentials loaded from environment variables (fail-closed).

import { createHttpAdapter } from '../../dist/src/adapters/http.js';

export function createDomainBundle() {
  const baseUrl = (process.env.BILLING_PROCESSOR_URL || '').trim();
  const writeToken = (process.env.BILLING_PROCESSOR_WRITE_TOKEN || '').trim();
  const readOnlyToken = (process.env.BILLING_PROCESSOR_RO_TOKEN || '').trim();

  if (!baseUrl || !writeToken || !readOnlyToken) {
    throw new Error(
      'Missing BILLING_PROCESSOR_URL, BILLING_PROCESSOR_WRITE_TOKEN, or BILLING_PROCESSOR_RO_TOKEN',
    );
  }
  const origin = new URL(baseUrl).origin;
  const adapterRes = createHttpAdapter({
    adapterName: 'stripe_like_processor',
    tier: 'reconcilable_read_after_write',
    baseUrl,
    allowedOrigins: [origin],
    mutationMethod: 'POST',
    buildMutationPath: (req) => `/v1/refunds/${encodeURIComponent(req.effect.entityId)}`,
    buildProbePath: ({ entityId }) => `/v1/refunds/${encodeURIComponent(entityId)}`,
    correlationTokenField: 'correlation_id',
    supportsNativeCas: false,
    writeAuthHeader: `Bearer ${writeToken}`,
    readOnlyAuthHeader: `Bearer ${readOnlyToken}`,
    timeoutMs: 1500,
  });
  if (!adapterRes.ok) {
    throw new Error(`Invalid billing HTTP adapter: ${adapterRes.error.code}: ${adapterRes.error.message}`);
  }

  return {
    name: 'visra-billing-refunds',
    objectTypes: [
      {
        typeName: 'Account',
        primaryKey: 'account_id',
        backingTable: 'billing_accounts',
        markingFields: ['region'],
        fields: {
          account_id: { name: 'account_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
          company_name: { name: 'company_name', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          billing_email: { name: 'billing_email', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          region: { name: 'region', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['EU', 'US'] },
          tenant_tier: { name: 'tenant_tier', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['standard', 'enterprise'] },
        },
      },
      {
        typeName: 'Invoice',
        primaryKey: 'invoice_id',
        backingTable: 'billing_invoices',
        markingFields: ['region'],
        fields: {
          invoice_id: { name: 'invoice_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
          account_id: { name: 'account_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          amount_cents: { name: 'amount_cents', type: 'integer', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          currency: { name: 'currency', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['EUR', 'USD'] },
          status: { name: 'status', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['paid', 'disputed', 'refunded'] },
          refund_cents: { name: 'refund_cents', type: 'integer', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          ticket_message: { name: 'ticket_message', type: 'string', ownership: 'source_backed', trust: 'UNTRUSTED_FREE_TEXT', nullable: true, required: false },
          region: { name: 'region', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['EU', 'US'] },
          tenant_tier: { name: 'tenant_tier', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['standard', 'enterprise'] },
        },
      },
    ],
    linkTypes: [
      {
        linkName: 'BILLED_TO',
        fromType: 'Invoice',
        toType: 'Account',
        cardinality: 'many_to_one',
        ownership: 'ontology_owned',
      },
    ],
    actionTypes: [
      {
        actionName: 'issueRefund',
        targetType: 'Invoice',
        targetParam: 'invoiceId',
        adapterTier: 'reconcilable_read_after_write',
        impact: 'high',
        requiredRoles: ['billing_ops', 'visra_operator'],
        params: {
          invoiceId: { name: 'invoiceId', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          amountCents: { name: 'amountCents', type: 'integer', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
          reason: { name: 'reason', type: 'string', ownership: 'ontology_owned', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        },
        preconditions: [
          {
            id: 'not_already_refunded',
            description: 'Refuse refunding an invoice that is already refunded',
            evaluate: ({ target }) =>
              target.status === 'refunded'
                ? { code: 'PRECONDITION_REJECTED', message: 'Invoice is already refunded' }
                : undefined,
          },
          {
            id: 'amount_within_invoice_total',
            description: 'Refund cents must be positive and cannot exceed invoice amount_cents',
            evaluate: ({ target, params }) => {
              const req = Number(params.amountCents);
              const max = Number(target.amount_cents);
              if (!Number.isInteger(req) || req <= 0 || req > max) {
                return { code: 'PRECONDITION_REJECTED', message: `Refund ${req} exceeds allowed range 1..${max}` };
              }
              return undefined;
            },
          },
        ],
        planEffects: ({ target, params }) => [
          {
            kind: 'modify_source',
            entityType: 'Invoice',
            entityId: String(target.invoice_id),
            changes: {
              status: 'refunded',
              refund_cents: Number(params.amountCents),
            },
          },
        ],
      },
    ],
    adapters: new Map([['issueRefund', adapterRes.value]]),
    policies: {
      getPolicy: () => ({
        kind: 'eq_attr',
        column: 'region',
        principalAttr: 'region',
      }),
    },
    createSourceReader: (readOnlyPool) => ({
      getRow: async (entityType, entityId) => {
        if (entityType === 'Invoice') {
          const res = await readOnlyPool.query('SELECT * FROM "billing_invoices" WHERE "invoice_id" = $1', [entityId]);
          return res.rows[0];
        }
        if (entityType === 'Account') {
          const res = await readOnlyPool.query('SELECT * FROM "billing_accounts" WHERE "account_id" = $1', [entityId]);
          return res.rows[0];
        }
        return undefined;
      },
    }),
  };
}
