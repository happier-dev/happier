import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { materializeWorkspaceRefForManagedRoot } from '@/workspaces/workspaceRefsV1';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createAcceptedSessionWorkspaceRegistration } from './registerAcceptedSessionWorkspace';

afterEach(() => vi.restoreAllMocks());

describe('managed checkout hint publication', () => {
  it('publishes the accepted exact checkout, clears a stale recipe on switch, and omits the field for an older Home', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'happier-managed-checkout-hint-'));
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    env.patch({ HAPPIER_HOME_DIR: join(scratch, 'home'), HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    try {
      const profile = await addServerProfile({ name: 'checkout-hint-home', serverUrl: 'https://home.example.test',
        webappUrl: 'https://home.example.test', use: true });
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
        v: 1, homeServerIdentityId: 'srv_rf10_home', canonicalServerUrl: profile.serverUrl, revision: 1,
        endpoints: [{ kind: 'https', url: profile.serverUrl }],
      } });
      const checkoutPath = '/sandbox/checkouts/first';
      const accepted = materializeWorkspaceRefForManagedRoot([], { serverId: 'srv_rf10_home', managedId: 'sandbox',
        controller: { machineId: 'machine-a', installationId: 'installation' }, rootPath: checkoutPath,
        nowMs: 1, createId: () => 'exact-checkout' }).workspaceRef;
      const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/repository' };
      const ref = { ...accepted, repositoryIdentity: repository };
      const key = { kind: 'workspace-ref' as const, serverId: 'srv_rf10_home', id: ref.id };
      const row: ProjectAccountRowV1 = { key, revision: 0, content: { t: 'plain', v: { key, value: ref } } };
      const correspondence = buildSessionCreationCorrespondence({ identity: {
        callerCreationNamespace: 'owner', creationKey: 'checkout',
      }, recipe: { execution: { machineId: 'machine-a', directory: { kind: 'path', path: checkoutPath } },
        organization: { folderId: null, tagIds: [] }, agentTarget: { kind: 'agent', identity: {
          pluginId: 'happier.agent.codex', localId: 'codex',
        } }, managedGitCheckout: { repository, targetWorkspace: workspaceAddressFromRefV2(ref), checkoutPath },
      } });
      const first = createTestMetadata({ machineId: 'machine-a', path: checkoutPath,
        sessionDirectoryV1: { v: 1, kind: 'managed' }, sessionCreationCorrespondenceV1: correspondence });
      let current = first;
      let version = 0;
      let projectKey: string | null = null;
      let projectKeyNone = false;
      let workspaceId: string | null = null;
      let advertised = true;
      let rejectWorkspaceIdPatch = false;
      let switchBeforeCas = false;
      const patches: ReturnType<typeof SessionMetadataOwnerPatchV1Schema.parse>[] = [];
      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
        const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token: 'owner-token', encryption: null },
          accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: current, agentState: null });
        return { status: 200, data: { session: createSessionRecordFixture({ id: 'session', encryptionMode: 'plain',
          metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
          metadataVersion: version, agentStateVersion: version, projectKey, workspaceId,
          ...(projectKeyNone ? { projectKeyNone: true as const } : {}), share: null,
        }) } };
      });
      vi.spyOn(axios, 'post').mockImplementation(async url => {
        if (url.endsWith('/list')) {
          // A runner that starts in another folder writes its placement through this owner.
          if (switchBeforeCas) {
            current = mergeSessionMetadataForStartup({ current, mode: 'attach', nowMs: 2,
              next: { ...current, path: '/sandbox/checkouts/second' },
              attachMetadataIdentityPolicy: 'replace_with_runtime_identity' });
            version += 1;
          }
          return { status: 200, data: { status: 'listed', coverage: 'complete', rows: [row] } };
        }
        throw new Error(`Unexpected Account row request: ${url}`);
      });
      vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
        const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
        // A Home stores nothing for a write based on an older version.
        if (patch.sharedMetadata.expectedVersion !== version) return { status: 409, data: { code: 'session_metadata_version_conflict',
          metadataLayoutVersion: 1, sharedMetadata: { version }, agentState: { version } } };
        patches.push(patch);
        if (rejectWorkspaceIdPatch && patch.workspaceId !== undefined) return { status: 400, data: { error: 'Invalid parameters' } };
        if (patch.projectKey !== undefined) { projectKey = patch.projectKey; projectKeyNone = patch.projectKey === null; }
        if (patch.workspaceId !== undefined) workspaceId = patch.workspaceId;
        version += 1;
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version }, agentState: { version } } };
      });
      const register = createAcceptedSessionWorkspaceRegistration({ credentials: { token: 'owner-token', encryption: null },
        serverId: profile.id, machineId: 'machine-a', resolveServerFeaturesSnapshot: () => FeaturesResponseSchema.parse({
          features: { sessions: { enabled: true, filteredListing: { enabled: true,
            ...(advertised ? { checkoutWorkspaceSelectorVersion: 1 } : {}) } } },
        }) });
      await register(first, 'session');
      expect(patches.at(-1)).toMatchObject({ workspaceId: ref.id });
      expect(workspaceId).toBe(ref.id);
      expect(projectKey).toEqual(expect.any(String));
      projectKey = 'previous-checkout-project';
      current = { ...first, path: '/sandbox/checkouts/second' };
      await register(current, 'session');
      expect(patches.at(-1)).toMatchObject({ workspaceId: null });
      expect(workspaceId).toBeNull();
      advertised = false;
      rejectWorkspaceIdPatch = true;
      projectKey = null;
      projectKeyNone = false;
      current = first;
      await register(first, 'session');
      expect(patches.at(-1)).not.toHaveProperty('workspaceId');

      advertised = true;
      rejectWorkspaceIdPatch = false;
      current = { ...first, workspaceId: ref.id, projectId: projectKey };
      workspaceId = null;
      switchBeforeCas = true;
      const patchCountBeforeSwitch = patches.length;
      await expect(register(first, 'session')).rejects.toMatchObject({ code: 'session_publisher_authority_lost' });
      expect(workspaceId).toBeNull();
      expect(patches).toHaveLength(patchCountBeforeSwitch);
    } finally {
      env.restore();
      reloadConfiguration();
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
