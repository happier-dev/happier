import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { activate } from '../activate.js';
import { activate as activateAccount } from '../accountRuntime.js';
import { GITLAB_PLUGIN } from '../manifest.js';
import { createStubGitlabTransport } from '../triage/testkit/gitlabTriage.test-support.js';
import { GITLAB_RESOLVE_REF_ACTION_ID } from './resolveRefActionIds.js';

const configuredBase = 'https://gitlab.example.test/Corp/GitLab';
const repository = {
  kind: 'gitlab',
  deployment: configuredBase,
  repository: 'platform/nested/app',
} as const;
const headSha = 'a'.repeat(40);

describe('GitLab resolved branch target', () => {
  it.each([
    { ref: 'release/current', branchName: 'release/current', path: 'Platform/Nested/App' },
    { ref: 'refs/heads/main', branchName: 'main', path: 'platform/nested/app' },
  ])('reads Project Source ref $ref through the registered Account action', async ({ ref, branchName, path }) => {
    const branchUrl = `${configuredBase}/api/v4/projects/702/repository/branches/${encodeURIComponent(branchName)}`;
    const transport = createStubGitlabTransport({ origin: configuredBase, respond: request => {
      if (request.url === `${configuredBase}/api/v4/projects/platform%2Fnested%2Fapp`) {
        return {
          status: 200,
          body: {
            id: 702,
            path_with_namespace: path,
            namespace: { id: 301 },
            default_branch: 'main',
          },
        };
      }
      if (request.url === branchUrl) {
        return { status: 200, body: { name: branchName, commit: { id: headSha } } };
      }
      return undefined;
    } });
    const kit = await createPluginTestkit({
      manifest: GITLAB_PLUGIN.manifest,
      module: { activate, activateAccount },
      services: transport.context.services,
    });

    try {
      await expect(kit.invokeAction(GITLAB_RESOLVE_REF_ACTION_ID, {
        repository,
        ref,
      }, { surface: 'plugin' })).resolves.toEqual({
        kind: 'value',
        value: {
          repository,
          branch: ref,
          headSha,
          repositoryIds: { repositoryId: 702, ownerId: 301 },
        },
      });
      expect(transport.requests.map(request => request.url)).toEqual([
        `${configuredBase}/api/v4/projects/platform%2Fnested%2Fapp`,
        branchUrl,
      ]);
      expect(transport.materializeCount()).toBe(1);
    } finally {
      await kit.dispose();
    }
  });

  it('says that no GitLab account is connected when the requester has none', async () => {
    const transport = createStubGitlabTransport({ origin: configuredBase, respond: () => undefined });
    const { services } = transport.context;
    const kit = await createPluginTestkit({
      manifest: GITLAB_PLUGIN.manifest,
      module: { activate, activateAccount },
      services: { ...services, connectedAccounts: { ...services.connectedAccounts, getBinding: async () => null } },
    });

    try {
      await expect(kit.invokeAction(GITLAB_RESOLVE_REF_ACTION_ID, { repository }, { surface: 'plugin' }))
        .resolves.toMatchObject({ kind: 'unavailable', failure: { class: 'authentication', code: 'account-not-connected' } });
      expect(transport.requests).toEqual([]);
    } finally {
      await kit.dispose();
    }
  });
});
