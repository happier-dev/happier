import { describe, expect, it, vi } from 'vitest';
import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { createBranch } from './provider.js';

const credentialRef = { service: { pluginId: 'happier.deploy.neon', localId: 'neon' }, accountId: 'connected' };
const preparation = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({
  v: 1,
  serverId: 'home',
  environmentId: 'env-1',
  expectedRevision: 1,
  targetLinkId: 'data-link',
  expectedTargetLinkRevision: 1,
  credentialRef,
  credentialPrincipal: {
    kind: 'account',
    accountId: 'owner',
    purpose: { consumer: { pluginId: credentialRef.service.pluginId, localId: 'database' }, purpose: 'deploy-manage' },
    target: { kind: 'account', account: credentialRef },
  },
  providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-1', providerEnvironment: 'br-main' },
  providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } },
});

describe('deployment-neon performance cost contracts', () => {
  it('precomputes expected annotation entries once during recoverBranch across 100 branches (100+ -> <=2 Object.entries calls)', async () => {
    const branches = Array.from({ length: 100 }, (_, index) => ({
      id: `br-${index}`,
      project_id: 'proj-1',
      parent_id: index === 99 ? undefined : 'br-main',
      init_source: 'parent-schema',
      name: 'Preview 17',
      current_state: 'ready',
      default: false,
      protected: false,
    }));
    const annotations: Record<string, unknown> = {};
    for (let i = 0; i < 99; i += 1) {
      annotations[`br-${i}`] = {
        object: { id: `br-${i}` },
        value: {
          'happier.environment': 'env-1',
          'happier.scm.kind': 'github',
          'happier.scm.deployment': 'https://github.com',
          'happier.scm.repository': 'org/repo',
          'happier.pullRequest': `other-${i}`,
        },
      };
    }
    annotations['br-99'] = {
      object: { id: 'br-99' },
      value: {
        'happier.environment': 'env-1',
        'happier.scm.kind': 'github',
        'happier.scm.deployment': 'https://github.com',
        'happier.scm.repository': 'org/repo',
        'happier.pullRequest': '17',
        'happier.sourceBranch': 'br-main',
      },
    };

    const http = createPluginHttpFixture({
      async request() {
        return {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify({ branches, annotations, pagination: {} })),
        };
      },
    });

    let objectEntriesCalls = 0;
    const realObjectEntries = Object.entries;
    const spy = vi.spyOn(Object, 'entries').mockImplementation(((targetObj: object) => {
      objectEntriesCalls += 1;
      return realObjectEntries(targetObj);
    }) as typeof Object.entries);

    try {
      const recovered = await createBranch({
        ...preparation,
        name: 'Preview 17',
        initialization: 'parent-schema',
        recover: true,
        correlation: {
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'org/repo' },
          pullRequestId: '17',
        },
      }, { signal: new AbortController().signal, services: { http } });

      expect(recovered).toMatchObject({ status: 'provisioned', branchId: 'br-99', recovered: true });
      // BEFORE: >= 100 Object.entries() calls inside matches() across 100 branches.
      // AFTER: precomputed once before the branch scan (<= 2).
      expect(objectEntriesCalls).toBeLessThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  });
});
