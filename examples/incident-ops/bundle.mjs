// Realistic Visra Domain Example: Service Incident Operations (examples/incident-ops/bundle.mjs)
// Passes Visra's strict fail-closed loader (`loadDomainBundleFromPath`) out of the box.

export default {
  name: 'visra-example-incident-ops',
  objectTypes: [
    {
      typeName: 'Service',
      primaryKey: 'service_id',
      backingTable: 'io_services',
      markingFields: ['team', 'env'],
      fields: {
        service_id: { name: 'service_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
        service_name: { name: 'service_name', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        status: { name: 'status', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['healthy', 'degraded', 'frozen'] },
        last_postmortem_excerpt: { name: 'last_postmortem_excerpt', type: 'string', ownership: 'source_backed', trust: 'UNTRUSTED_FREE_TEXT', nullable: true, required: false },
        team: { name: 'team', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        env: { name: 'env', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        freeze_ticket: { name: 'freeze_ticket', type: 'string', ownership: 'ontology_owned', trust: 'TRUSTED_STRUCTURED', nullable: true, required: false },
      },
    },
  ],
  linkTypes: [],
  actionTypes: [
    {
      actionName: 'declareFreeze',
      targetType: 'Service',
      targetParam: 'serviceId',
      adapterTier: 'local_only',
      impact: 'high',
      requiredRoles: ['sre', 'visra_operator'],
      params: {
        serviceId: { name: 'serviceId', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        ticketId: { name: 'ticketId', type: 'string', ownership: 'ontology_owned', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
      },
      preconditions: [
        {
          id: 'not_frozen',
          description: 'Service is already frozen',
          evaluate: ({ target }) =>
            target.status === 'frozen'
              ? { code: 'PRECONDITION_REJECTED', message: 'Service is already frozen' }
              : undefined,
        },
      ],
      planEffects: ({ target, params }) => [
        {
          kind: 'modify_overlay',
          entityType: 'Service',
          entityId: String(target.service_id),
          changes: { freeze_ticket: String(params.ticketId) },
        },
      ],
    },
  ],
  adapters: new Map(),
  policies: {
    getPolicy: () => ({
      kind: 'and',
      clauses: [
        { kind: 'eq_attr', column: 'team', principalAttr: 'team' },
        { kind: 'eq_attr', column: 'env', principalAttr: 'env' },
      ],
    }),
  },
  createSourceReader: (readOnlyPool) => ({
    getRow: async (_entityType, entityId) => {
      const res = await readOnlyPool.query('SELECT * FROM "io_services" WHERE "service_id" = $1', [entityId]);
      return res.rows[0];
    },
  }),
};
