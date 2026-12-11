import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CrabboxCoordinatorClient } from './nativeClient.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('machine-crabbox DX-1 zero-zod contract', () => {
  it('imports zero zod modules in direct.ts and nativeClient.ts', () => {
    for (const file of ['direct.ts', 'nativeClient.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
    }
  });

  it('strictly rejects malformed coordinator lease payloads at the boundary', async () => {
    const resource = {
      transport: 'coordinator' as const,
      backendId: 'hetzner' as const,
      namespace: 'org-1',
      leaseId: 'cbx_1234567890abcdef',
    };
    const badPayloads = [
      null,
      {},
      { lease: null },
      { lease: { id: resource.leaseId, provider: 'hetzner', org: 'org-1' } },
      { lease: { id: resource.leaseId, provider: 'hetzner', org: 'org-1', state: 'active', idleTimeoutSeconds: -1 } },
      { lease: { id: resource.leaseId, provider: 'hetzner', org: 'org-1', state: 'active', idleTimeoutSeconds: 1.5 } },
      { lease: { id: resource.leaseId, provider: 'hetzner', org: 'org-1', state: 'active', idleTimeoutSeconds: Number.NaN } },
      { lease: { id: resource.leaseId, provider: 'hetzner', org: 'org-1', state: 'active', serverID: 'not-a-number' } },
      { lease: { id: resource.leaseId, provider: 'hetzner', org: 'org-1', state: 'active', keep: 'yes' } },
    ];
    for (const payload of badPayloads) {
      const client = new CrabboxCoordinatorClient(
        { endpoint: 'https://coord.example.com', namespace: 'org-1', token: 'tok' },
        async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }),
      );
      await expect(client.inspect(resource)).rejects.toThrow();
    }
  });
});
