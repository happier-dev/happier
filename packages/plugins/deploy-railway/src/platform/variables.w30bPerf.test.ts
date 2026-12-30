import { describe, expect, it } from 'vitest';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as entry from '../index.js';
import { activateAccount } from '../accountRuntime.js';

const account = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'fixture' };
const common = {
  v: 1,
  serverId: 'home',
  environmentId: 'environment',
  expectedRevision: 1,
  targetLinkId: 'link',
  expectedTargetLinkRevision: 1,
  credentialRef: account,
  credentialPrincipal: {
    kind: 'account',
    accountId: 'owner',
    purpose: {
      consumer: { pluginId: entry.manifest.id, localId: 'variables-sync' },
      purpose: 'cloud-api',
    },
    target: { kind: 'account', account },
  },
  providerIdentity: {
    providerAccountId: 'project-1',
    providerResourceId: 'service-1',
    providerEnvironment: 'env-1',
  },
  providerEnvironment: {
    kind: 'native',
    selection: { projectId: 'project-1', environmentId: 'env-1', serviceId: 'service-1' },
  },
};

describe('W30-B Railway variables-sync Pass 3 cost contract', () => {
  it('overlaps disjoint variable upsert and removal GraphQL mutations into 1 parallel wave', async () => {
    let activeMutations = 0;
    let peakMutations = 0;
    let readCount = 0;
    let statusReads = 0;

    const http = createPluginHttpFixture({
      async request(req) {
        const body = JSON.parse(new TextDecoder().decode(req.body)) as { query: string };
        const isMutation = body.query.includes('mutation');
        if (isMutation) {
          activeMutations += 1;
          peakMutations = Math.max(peakMutations, activeMutations);
          await new Promise(resolve => setTimeout(resolve, 25));
          activeMutations -= 1;
          if (body.query.includes('variableCollectionUpsert')) {
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ data: { variableCollectionUpsert: true } })) };
          }
          if (body.query.includes('environmentPatchCommit')) {
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ data: { environmentPatchCommit: 'patch-1' } })) };
          }
        }
        if (body.query.includes('workflowStatus')) {
          statusReads += 1;
          return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ data: { workflowStatus: { status: 'Complete' } } })) };
        }
        readCount += 1;
        const nodes = readCount === 1
          ? [{ id: 'var-old', name: 'OLD_KEY', serviceId: 'service-1', isSealed: false, updatedAt: '2026-01-01T00:00:00Z' }]
          : [{ id: 'var-new', name: 'NEW_KEY', serviceId: 'service-1', isSealed: false, updatedAt: '2026-01-02T00:00:00Z' }];
        return {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify({
            data: {
              environment: {
                id: 'env-1',
                projectId: 'project-1',
                variables: {
                  edges: nodes.map(node => ({ node })),
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          })),
        };
      },
    });

    const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry, activateAccount }, services: { http } });
    try {
      const result = await kit.invokeAction('variables-sync', {
        ...common,
        desiredRevision: 2,
        owned: [{ key: 'OLD_KEY', providerId: 'var-old', desiredRevision: 1 }],
        set: [createDeploymentVariableBindingV1({ phase: 'runtime', name: 'NEW_KEY', source: { kind: 'value', value: 'fresh' } })],
        remove: ['OLD_KEY'],
        useOurs: [],
        keepTheirs: [],
      });
      expect(result).toMatchObject({
        failures: [],
        owned: [{ key: 'NEW_KEY', providerId: 'var-new', desiredRevision: 2 }],
      });
      // Upsert and removal target disjoint keys and must run concurrently (peakMutations === 2), not serially (peakMutations === 1).
      expect(peakMutations).toBe(2);
      expect(statusReads).toBe(1);
      expect(readCount).toBe(2);
    } finally {
      await kit.dispose();
    }
  });
});
