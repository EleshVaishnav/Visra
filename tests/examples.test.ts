import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { loadDomainBundleFromPath } from '../src/loader.js';

test('Example domain bundles pass Visra fail-closed loader validation', async () => {
  const bundles = [
    path.resolve(process.cwd(), 'examples/supply-chain/bundle.mjs'),
    path.resolve(process.cwd(), 'examples/incident-ops/bundle.mjs'),
  ];
  for (const bundlePath of bundles) {
    const loaded = await loadDomainBundleFromPath(bundlePath);
    assert.equal(
      loaded.ok,
      true,
      loaded.ok ? '' : `${bundlePath} failed validation: ${loaded.error.code}: ${loaded.error.message}`,
    );
    if (loaded.ok) {
      for (const action of loaded.value.actionTypes.values()) {
        for (const pre of action.preconditions) {
          assert.equal(typeof pre.id, 'string');
          assert.equal(typeof pre.evaluate, 'function');
          const res = pre.evaluate({ target: {}, params: {}, nowIso: '2026-12-27T00:00:00.000Z' });
          assert.equal(res === undefined || (typeof res.code === 'string' && typeof res.message === 'string'), true);
        }
      }
    }
  }
});

test('Site and sandbox assets enforce zero innerHTML and zero localStorage', async () => {
  const files = [
    'site/app.js',
    'site/sandbox/sandbox.js',
  ];
  for (const rel of files) {
    const content = await fs.readFile(path.resolve(process.cwd(), rel), 'utf8');
    const stripped = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.equal(/\binnerHTML\b|\bouterHTML\b|\blocalStorage\b|\bsessionStorage\b/.test(stripped), false, `${rel} must not use innerHTML or localStorage`);
  }
});
