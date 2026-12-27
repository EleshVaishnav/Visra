// Local HTTP payment processor used by examples/billing-refunds/.
// Enforces separate write and read-only bearer tokens, records every external
// refund dispatch, and supports injecting a realistic mid-flight HTTP 504
// (remote state committed, response ambiguous) to prove UNKNOWN_OUTCOME fencing.

import http from 'node:http';

export function startMockProcessor({ writeToken, readOnlyToken, port = 0 }) {
  const refunds = new Map();
  const seenIdempotencyKeys = new Map();
  let dispatchCount = 0;
  let injectAmbiguous504For = new Set();
  let injectProbe503For = new Set();

  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization || '';
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean);

    // POST /v1/refunds/:invoiceId — write credential required
    if (req.method === 'POST' && parts.length === 3 && parts[0] === 'v1' && parts[1] === 'refunds') {
      if (auth !== `Bearer ${writeToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_write_token' }));
        return;
      }
      const invoiceId = decodeURIComponent(parts[2]);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const idemKey = String(req.headers['idempotency-key'] || '');

      if (idemKey && seenIdempotencyKeys.has(idemKey)) {
        const prior = seenIdempotencyKeys.get(idemKey);
        res.writeHead(200, { 'content-type': 'application/json', etag: prior.etag });
        res.end(JSON.stringify(prior.payload));
        return;
      }

      dispatchCount += 1;
      const record = {
        invoiceId,
        refund_cents: body.refund_cents,
        status: body.status || 'refunded',
        correlation_id: body.correlation_id || null,
        dispatchNumber: dispatchCount,
      };
      const etag = `"v${dispatchCount}"`;
      refunds.set(invoiceId, { etag, payload: record });
      if (idemKey) seenIdempotencyKeys.set(idemKey, { etag, payload: record });

      if (injectAmbiguous504For.has(invoiceId)) {
        injectAmbiguous504For.delete(invoiceId);
        // Simulate real-world nightmare: payment processor committed the refund,
        // then the upstream proxy timed out with HTTP 504 before returning ACK.
        res.writeHead(504, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'gateway_timeout_after_commit' }));
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json', etag });
      res.end(JSON.stringify(record));
      return;
    }

    // GET /v1/refunds/:invoiceId — strictly read-only credential required
    if (req.method === 'GET' && parts.length === 3 && parts[0] === 'v1' && parts[1] === 'refunds') {
      if (auth !== `Bearer ${readOnlyToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_readonly_token' }));
        return;
      }
      const invoiceId = decodeURIComponent(parts[2]);
      if (injectProbe503For.has(invoiceId)) {
        injectProbe503For.delete(invoiceId);
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'read_endpoint_unavailable' }));
        return;
      }
      const stored = refunds.get(invoiceId);
      if (!stored) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ invoiceId, correlation_id: null }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: stored.etag });
      res.end(JSON.stringify(stored.payload));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getDispatchCount: () => dispatchCount,
        getRefund: (invoiceId) => refunds.get(invoiceId)?.payload ?? null,
        injectAmbiguous504: (invoiceId) => injectAmbiguous504For.add(invoiceId),
        injectProbe503: (invoiceId) => injectProbe503For.add(invoiceId),
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
