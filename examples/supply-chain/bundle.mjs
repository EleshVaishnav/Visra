// Realistic Visra Domain Example: Supply Chain Recovery (examples/supply-chain/bundle.mjs)
// Passes Visra's strict fail-closed loader (`loadDomainBundleFromPath`) out of the box.

export default {
  name: 'visra-example-supply-chain',
  objectTypes: [
    {
      typeName: 'Shipment',
      primaryKey: 'shipment_id',
      backingTable: 'sc_shipments',
      markingFields: ['region', 'classification'],
      fields: {
        shipment_id: { name: 'shipment_id', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
        origin_port: { name: 'origin_port', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        dest_port: { name: 'dest_port', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        status: { name: 'status', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['in_transit', 'held', 'delayed', 'delivered'] },
        customs_note: { name: 'customs_note', type: 'string', ownership: 'source_backed', trust: 'UNTRUSTED_FREE_TEXT', nullable: true, required: false },
        region: { name: 'region', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        classification: { name: 'classification', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        hold_reason: { name: 'hold_reason', type: 'string', ownership: 'ontology_owned', trust: 'TRUSTED_STRUCTURED', nullable: true, required: false },
      },
    },
    {
      typeName: 'Port',
      primaryKey: 'port_code',
      backingTable: 'sc_ports',
      markingFields: ['region', 'classification'],
      fields: {
        port_code: { name: 'port_code', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, isPrimaryKey: true },
        port_name: { name: 'port_name', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        congestion: { name: 'congestion', type: 'enum', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true, enumValues: ['normal', 'elevated', 'severe'] },
        region: { name: 'region', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        classification: { name: 'classification', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
      },
    },
  ],
  linkTypes: [
    {
      linkName: 'ROUTED_THROUGH',
      fromType: 'Shipment',
      toType: 'Port',
      cardinality: 'many_to_one',
      ownership: 'ontology_owned',
    },
  ],
  actionTypes: [
    {
      actionName: 'holdShipment',
      targetType: 'Shipment',
      targetParam: 'shipmentId',
      adapterTier: 'local_only',
      impact: 'high',
      requiredRoles: ['ops', 'visra_operator'],
      params: {
        shipmentId: { name: 'shipmentId', type: 'string', ownership: 'source_backed', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
        reason: { name: 'reason', type: 'string', ownership: 'ontology_owned', trust: 'TRUSTED_STRUCTURED', nullable: false, required: true },
      },
      preconditions: [
        {
          id: 'not_delivered',
          description: 'Cannot hold an already delivered shipment',
          evaluate: ({ target }) =>
            target.status === 'delivered'
              ? { code: 'PRECONDITION_REJECTED', message: 'Cannot hold an already delivered shipment' }
              : undefined,
        },
      ],
      planEffects: ({ target, params }) => [
        {
          kind: 'modify_overlay',
          entityType: 'Shipment',
          entityId: String(target.shipment_id),
          changes: { hold_reason: String(params.reason) },
        },
      ],
    },
  ],
  adapters: new Map(),
  policies: {
    getPolicy: () => ({
      kind: 'and',
      clauses: [
        { kind: 'eq_attr', column: 'region', principalAttr: 'region' },
        { kind: 'eq_attr', column: 'classification', principalAttr: 'classification' },
      ],
    }),
  },
  createSourceReader: (readOnlyPool) => ({
    getRow: async (entityType, entityId) => {
      if (entityType === 'Shipment') {
        const res = await readOnlyPool.query('SELECT * FROM "sc_shipments" WHERE "shipment_id" = $1', [entityId]);
        return res.rows[0];
      }
      if (entityType === 'Port') {
        const res = await readOnlyPool.query('SELECT * FROM "sc_ports" WHERE "port_code" = $1', [entityId]);
        return res.rows[0];
      }
      return undefined;
    },
  }),
};
