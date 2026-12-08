import { describe, expect, it } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import { run } from './data/operations.js';

function jsonReply(status: number, body: unknown): HttpResponse {
  return {
    status,
    finalUrl: '',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

describe('deployment-supabase provision cost contract', () => {
  it('skips unused organization entitlements GET during projects-provision while keeping region validation', async () => {
    const credentialRef = { service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, accountId: 'connected' };
    const prep = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({
      v: 1,
      serverId: 'home',
      environmentId: 'env-1',
      expectedRevision: 1,
      credentialRef,
      credentialPrincipal: {
        kind: 'account',
        accountId: 'owner',
        purpose: { consumer: { pluginId: credentialRef.service.pluginId, localId: 'projects-provision' }, purpose: 'deploy-manage' },
        target: { kind: 'account', account: credentialRef },
      },
      providerAccountId: 'org-example',
      providerEnvironment: { kind: 'native', selection: { branchId: 'parent-ref' } },
    });

    const requestedUrls: string[] = [];
    const http = createPluginHttpFixture({
      async request(req) {
        requestedUrls.push(`${req.method} ${req.url}`);
        if (req.url.startsWith('https://api.supabase.com/v1/projects/available-regions?')) {
          return {
            ...jsonReply(200, {
              all: {
                smartGroup: [{ code: 'americas', name: 'Americas', type: 'smartGroup', status: 'available' }],
                specific: [],
              },
            }),
            finalUrl: req.url,
          };
        }
        if (req.url === 'https://api.supabase.com/v1/organizations/org-example/entitlements') {
          return { ...jsonReply(200, { entitlements: [] }), finalUrl: req.url };
        }
        if (req.method === 'POST' && req.url === 'https://api.supabase.com/v1/projects') {
          return {
            ...jsonReply(201, {
              ref: 'created-ref',
              organization_slug: 'org-example',
              name: 'My App DB',
              status: 'ACTIVE_HEALTHY',
            }),
            finalUrl: req.url,
          };
        }
        throw new Error(`Unexpected request: ${req.method} ${req.url}`);
      },
    });

    const context = {
      signal: new AbortController().signal,
      services: {
        http,
        secrets: {
          async readSavedSecret() { return 'super-secret-db-pass'; },
        },
      },
    } as unknown as PluginAccountActionContext;

    const result = await run('projects-provision', {
      ...prep,
      name: 'My App DB',
      regionSelection: { type: 'smartGroup', code: 'americas' },
      password: { ref: 'saved:password', resourceRevision: 1 },
    }, context);

    expect(result).toMatchObject({
      state: 'provisioned',
      providerResourceOrigin: 'created',
      providerIdentity: {
        providerAccountId: 'org-example',
        providerResourceId: 'created-ref',
      },
    });
    // provision() only checks available regions; it never consumes entitlementsObserved.
    expect(requestedUrls.filter(entry => entry.includes('/entitlements'))).toHaveLength(0);
    expect(requestedUrls.filter(entry => entry.startsWith('GET '))).toHaveLength(1);
  });
});
