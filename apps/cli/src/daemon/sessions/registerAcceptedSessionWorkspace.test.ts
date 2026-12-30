import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setImmediate } from 'node:timers/promises';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowMutationResponseV1Schema, ProjectAccountRowReadRequestV1Schema, buildProjectAccountRowPhysicalKeyV1, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { projectWorkspaceRefV1, workspaceAddressFromRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { mutateProjectAccountOrganization, getActiveProjectAccountRowsSnapshot, createProjectAccountSnapshotMutation } from '@/workspaces/projectAccountRows';
import { materializeWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { inspectWorkspaceLocationWithScmWorkspace } from '@/scm/workspace/workspaceLocationInspection';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest, runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { githubHostingProviderAdapter, GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../../../packages/plugins/scm-github/src/adapter';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { createAcceptedSessionWorkspaceRegistration } from './registerAcceptedSessionWorkspace';
import { readManagedCheckoutAccountUse } from './readManagedCheckoutAccountUse';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';

const execFileAsync = promisify(execFile);
afterEach(() => vi.restoreAllMocks());

describe('accepted Session workspace registration', () => {
  it.each([
    { name: 'settles accepted-workspace status reads after in-flight registration', checkStatus: true },
    { name: 'registers true SCM roots and joins only a unique proven hosting anchor without resurrecting Hide', checkStatus: false },
    { name: 'links an accepted managed Git clone to its Project', checkStatus: false, managedCase: true },
    { name: 'links a Session in a copied folder to the Project it was copied from', checkStatus: false, copyCase: 'once' },
    { name: 'links a Session in a synced folder to the Project it is synced with', checkStatus: false, copyCase: 'sync' },
    { name: 'publishes the accepted remote checkout for a controller Agent', checkStatus: false, controllerCase: 'exact' },
    { name: 'keeps the Source without a write when Home features are pending and the checkout is unchanged', checkStatus: false, controllerCase: 'exact', sourceCase: 'unchanged' },
    { name: 'clears the old Source when the checkout changes while Home features are pending', checkStatus: false, controllerCase: 'exact', sourceCase: 'changed' },
    { name: 'clears the Source when a known Home omits support', checkStatus: false, controllerCase: 'exact', sourceCase: 'unsupported' },
    { name: 'links a Session whose Agent works in the server folder to its Project', checkStatus: false, controllerCase: 'exact', agent: 'workspace' },
    { name: 'leaves checkout occupancy unproved for a controller Agent whose accepted address changed', checkStatus: false, controllerCase: 'changed' },
  ])('$name', async ({ checkStatus, managedCase, copyCase, controllerCase, agent, sourceCase }) => {
    const scratch = await mkdtemp(join(tmpdir(), 'happier-accepted-workspace-'));
    const root = await realpath(scratch);
    const directory = join(root, 'packages', 'app');
    await mkdir(directory, { recursive: true });
    await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: root });
    await execFileAsync('git', ['remote', 'add', 'origin', 'https://github.com/Owner/Repository.git'], { cwd: root });
    const other = { id: 'other-home-ref', serverId: 'home-b', machineId: 'machine-a', rootPath: root, createdAtMs: 1 };
    const otherKey = { kind: 'workspace-ref' as const, serverId: 'home-b', id: other.id };
    const organizationKey = { kind: 'project-organization' as const, serverId: 'srv_rf10_home', projectKey: 'hidden-project' };
    const organization: ProjectAccountRowV1 = { key: organizationKey, revision: 2, content: { t: 'plain', v: { key: organizationKey, value: { hidden: true, pinned: true } } } };
    const rows: ProjectAccountRowV1[] = [{ key: otherKey, revision: 0, content: { t: 'plain', v: { key: otherKey, value: other } } }, organization];
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    env.patch({ HAPPIER_HOME_DIR: join(root, 'cli-home'), HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const profile = await addServerProfile({ name: 'daemon-local', serverUrl: 'https://home.example.test', webappUrl: 'https://home.example.test', use: true });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
      v: 1, homeServerIdentityId: 'srv_rf10_home', canonicalServerUrl: profile.serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: profile.serverUrl }],
    } });
    const requesterKey = { kind: 'workspace-ref' as const, serverId: 'srv_rf10_home', id: 'requester-anchor' };
    const requesterRef = { id: requesterKey.id, serverId: 'srv_rf10_home', machineId: 'machine-a', rootPath: root, createdAtMs: 1 };
    const requesterOrganizationKey = { kind: 'project-organization' as const, serverId: 'srv_rf10_home', projectKey: requesterKey.id };
    const requesterOrganization: ProjectAccountRowV1 = { key: requesterOrganizationKey, revision: 4,
      content: { t: 'plain', v: { key: requesterOrganizationKey, value: { hidden: true, pinned: true } } } };
    const requesterRows: ProjectAccountRowV1[] = [{ key: requesterKey, revision: 0,
      content: { t: 'plain', v: { key: requesterKey, value: requesterRef } } }, requesterOrganization];
    let requesterCurrent = true;
    let requesterSessionId = 'accepted-session';
    let requesterAvailable = false;
    let revokeRequesterOnList = false;
    const requester = { credentials: { token: 'requester-token', encryption: null }, serverHttpBaseUrl: profile.serverUrl,
      attribution: { serverId: profile.id, accountId: 'requester', machineId: 'machine-a', installationId: 'installation' },
      getBoundSessionId: () => requesterSessionId, isCurrent: async () => requesterCurrent, release: async () => {} };
    let ownerProjection: 'owner' | 'recipient' | 'missing' = 'owner';
    let publishedProjectKey: string | null = null;
    let publishedWorkspaceId: string | null = null;
    let publishedProjectKeyNone = false;
    let currentSessionMetadata = createTestMetadata({ path: directory, machineId: 'machine-a' });
    let currentSessionVersion = 0;
    let conflictOnNextMetadataPatch: (() => void) | null = null;
    let atNextRowWrite: (() => Promise<'conflict' | 'refused'>) | undefined;
    let registrationConflicts = 0;
    const metadataPatches: ReturnType<typeof SessionMetadataOwnerPatchV1Schema.parse>[] = [];
    vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
      const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
      metadataPatches.push(patch);
      if (conflictOnNextMetadataPatch) {
        const applyConcurrentUpdate = conflictOnNextMetadataPatch;
        conflictOnNextMetadataPatch = null;
        applyConcurrentUpdate();
        currentSessionVersion += 1;
        return { status: 409, data: { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: currentSessionVersion }, agentState: { version: currentSessionVersion } } };
      }
      if (patch.projectKey !== undefined) {
        publishedProjectKey = patch.projectKey;
        publishedProjectKeyNone = patch.projectKey === null;
      }
      if (patch.workspaceId !== undefined) publishedWorkspaceId = patch.workspaceId;
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: patch.sharedMetadata.expectedVersion + 1 },
        agentState: { version: patch.agentState.expectedVersion + 1 } } };
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      const requesterRead = config?.headers?.Authorization === 'Bearer requester-token';
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token: 'project-token', encryption: null },
        accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: currentSessionMetadata, agentState: null });
      const session = createSessionRecordFixture({ id: 'accepted-session', encryptionMode: 'plain',
        metadataVersion: currentSessionVersion, agentStateVersion: currentSessionVersion,
        ...(requesterRead || ownerProjection === 'owner' ? {
          metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
          ...(checkStatus && fields.displayProjectionV1 ? {
            displayProjectionV1: { ...fields.displayProjectionV1, sourceMetadataVersion: currentSessionVersion },
          } : {}),
        } : {}),
        projectKey: publishedProjectKey,
        workspaceId: publishedWorkspaceId,
        ...(publishedProjectKeyNone ? { projectKeyNone: true as const } : {}),
        ...(requesterRead || ownerProjection === 'owner' ? { share: null } : ownerProjection === 'recipient' ? {
          share: { accessLevel: 'edit', canApprovePermissions: false },
        } : {}),
      });
      return { status: 200, data: { session } };
    });
    const requests: ReturnType<typeof ProjectAccountRowMutationRequestV1Schema.parse>[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const accountRows = config?.headers?.Authorization === 'Bearer requester-token' ? requesterRows : rows;
      if (url.endsWith('/list')) {
        if (accountRows === requesterRows && revokeRequesterOnList) requesterCurrent = false;
        return { status: 200, data: { status: 'listed', coverage: 'complete', rows: accountRows } };
      }
      if (url.endsWith('/read')) {
        const request = ProjectAccountRowReadRequestV1Schema.parse(body);
        const row = accountRows.find(candidate => buildProjectAccountRowPhysicalKeyV1(candidate.key) === buildProjectAccountRowPhysicalKeyV1(request.key));
        return { status: 200, data: row ? { status: 'present', row } : { status: 'absent' } };
      }
      const request = ProjectAccountRowMutationRequestV1Schema.parse(body);
      if (atNextRowWrite) {
        const settleWrite = atNextRowWrite;
        atNextRowWrite = undefined;
        const outcome = await settleWrite();
        if (outcome === 'refused') return { status: 200, data: ProjectAccountRowMutationResponseV1Schema.parse({ status: 'invalid-request' }) };
        registrationConflicts = 3;
      }
      if (registrationConflicts > 0) {
        registrationConflicts--;
        return { status: 200, data: ProjectAccountRowMutationResponseV1Schema.parse({
          status: 'conflict', key: request.mutations[0]!.key, revision: -1,
        }) };
      }
      requests.push(request);
      const acknowledged: ProjectAccountRowV1[] = [];
      for (const mutation of request.mutations) {
        const index = accountRows.findIndex(row => JSON.stringify(row.key) === JSON.stringify(mutation.key));
        const row = { key: mutation.key, revision: mutation.expectedRevision === 'absent' ? 0 : mutation.expectedRevision + 1, content: mutation.content };
        if (index < 0) accountRows.push(row); else accountRows[index] = row;
        acknowledged.push(row);
      }
      // The canonical mutate response acknowledges only this batch, never the whole list census.
      return { status: 200, data: { status: 'updated', rows: acknowledged, cursor: 1 } };
    });
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime, registration,
    })]);
    const hostingProviderRuntimeServices = createScmHostingProviderRuntimeServicesForTest(createScmHostingProviderRegistry({
      providers: [{ id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID, pluginId: GITHUB_PLUGIN_ID, kind: 'github', displayName: 'GitHub', capabilities: [] }],
      runtimeRegistrations: [{ pluginId: GITHUB_PLUGIN_ID, occurrenceId: 'test-generation',
        registration: { id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID, adapter: { routing: githubHostingProviderAdapter } } }],
    }));
    const inspectLocation: typeof inspectWorkspaceLocationWithScmWorkspace = input => runWithRealGitScmRuntime(
      () => inspectWorkspaceLocationWithScmWorkspace({ ...input, registry }), { hostingProviderRuntimeServices },
    );
    const registrationOwner = createAcceptedSessionWorkspaceRegistration({
      credentials: { token: 'project-token', encryption: null }, serverId: profile.id, machineId: 'machine-a',
      inspectLocation,
      requesterSessionCustody: { resolve: async () => requesterAvailable ? requester : null },
      ...(sourceCase ? { resolveServerFeaturesSnapshot: () => sourceCase === 'unsupported'
        ? FeaturesResponseSchema.parse({ features: {} }) : null }
        : controllerCase ? { resolveServerFeaturesSnapshot: () => FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, filteredListing: { enabled: true, checkoutWorkspaceSelectorVersion: 1 } } },
      }) } : {}),
    });
    const register: typeof registrationOwner = async (metadata, sessionId) => {
      currentSessionMetadata = { ...metadata, machineId: 'machine-a' };
      await registrationOwner(metadata, sessionId);
    };
    const metadata = createTestMetadata({ path: directory });
    try {
      if (controllerCase) {
        const remoteCheckout = { v: 2 as const, kind: 'managed' as const, id: 'guest-worktree', serverId: 'srv_rf10_home',
          managedId: 'machine-b', controller: { machineId: 'machine-a', installationId: 'installation' },
          rootPath: '/guest/archived-worktree', createdAtMs: 3 };
        const sibling = { ...remoteCheckout, id: 'guest-other-worktree', rootPath: '/guest/other-worktree' };
        const actualCheckout = sourceCase === 'changed' ? sibling : remoteCheckout;
        const { v, kind, id: workspaceId, serverId, managedId, controller, rootPath } = actualCheckout;
        for (const checkout of [remoteCheckout, sibling]) {
          const key = { kind: 'workspace-ref' as const, serverId, id: checkout.id };
          rows.push({ key, revision: 0, content: { t: 'plain', v: { key, value: {
            ...checkout, ...(sourceCase ? { source: { sourceId: `${checkout.id}-source`, revision: 1 } } : {}),
          } } } });
        }
        const correspondence = buildSessionCreationCorrespondence({
          identity: { callerCreationNamespace: 'owner', creationKey: 'controller-worktree' },
          recipe: { execution: { machineId: 'machine-a', directory: { kind: 'managed' } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            inPlaceWorkspace: { v, kind, workspaceId, serverId, managedId, controller,
              rootPath: controllerCase === 'exact' ? rootPath : sibling.rootPath, agent: agent === 'workspace' ? agent : 'controller' } },
        });
        if (sourceCase) {
          publishedWorkspaceId = publishedProjectKey = remoteCheckout.id;
        }
        const originalSource = `${remoteCheckout.id}-source`;
        await register(createTestMetadata({ path: directory, sessionDirectoryV1: { v: 1, kind: 'managed' },
          sessionCreationCorrespondenceV1: correspondence,
          ...(sourceCase ? { projectSourceId: originalSource,
            ...(sourceCase === 'changed' ? {} : { workspaceId: remoteCheckout.id, projectId: remoteCheckout.id }),
          } : {}),
        }), 'accepted-session');
        if (sourceCase === 'unchanged') {
          expect(metadataPatches).toHaveLength(0);
          expect(currentSessionMetadata.projectSourceId).toBe(originalSource);
          return;
        }
        if (sourceCase) {
          expect(metadataPatches).toHaveLength(1);
          const patch = metadataPatches[0]!;
          expect(JSON.parse(patch.sharedMetadata.ciphertext)).not.toHaveProperty('projectSourceId');
          if (sourceCase === 'changed') expect(patch).toMatchObject({ projectKey: sibling.id,
            ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: sibling.id } } } });
          return;
        }

        const active = { id: 'accepted-session', workspaceId: publishedWorkspaceId, computerMachineBinding: { machineId: controller.machineId } };
        const fetchPage = vi.fn(async () => ({ sessions: [active], hasNext: false }));
        const checkoutInUse = (id: string) => readManagedCheckoutAccountUse({
          sessionId: `archived-${id}`, machineId: controller.machineId, managedId, workspaceId: id,
          readManagedId: async () => managedId, fetchPage,
          // The Home selector returns matching and unclassified active rows.
          fetchExactPage: async () => ({ sessions: active.workspaceId === id || active.workspaceId === null ? [active] : [],
            hasNext: false }),
        });
        await expect(checkoutInUse(remoteCheckout.id)).resolves.toBe(true);
        if (controllerCase === 'exact') {
          await expect(checkoutInUse(sibling.id)).resolves.toBe(false);
          expect(fetchPage).not.toHaveBeenCalled();
          expect(metadataPatches.at(-1)).toMatchObject({ workspaceId: remoteCheckout.id, projectKey: remoteCheckout.id,
            ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: remoteCheckout.id } } } });
        } else {
          await expect(checkoutInUse(sibling.id)).resolves.toBe(true);
          expect(fetchPage).toHaveBeenCalled();
          expect(metadataPatches.at(-1)).toMatchObject({ workspaceId: null, projectKey: null });
        }
        return;
      }
      if (copyCase) {
        const source = materializeWorkspaceRefForMachineRoot([], { serverId: 'srv_rf10_home', machineId: 'machine-b',
          rootPath: '/home/person/project', nowMs: 3, createId: () => 'copied-from' });
        const sourceWorkspace = workspaceAddressFromRefV1(source.workspaceRef);
        const { workspaceRefs, workspaceRef: copy } = materializeWorkspaceRefForMachineRoot(source.workspaceRefs, {
          serverId: 'srv_rf10_home', machineId: 'machine-a', rootPath: '/managed/copy', parentWorkspace: sourceWorkspace,
          nowMs: 3, createId: () => 'copied-to' });
        for (const ref of workspaceRefs) {
          const key = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
          rows.push({ key, revision: 0, content: { t: 'plain', v: { key, value: ref } } });
        }
        await register(createTestMetadata({
          path: '/managed/copy', sessionDirectoryV1: { v: 1, kind: 'managed' },
          sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'owner', creationKey: 'copied-project' },
            recipe: { execution: { machineId: 'machine-a', directory: { kind: 'path', path: '/managed/copy' } },
              organization: { folderId: null, tagIds: [] },
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
              ...(copyCase === 'sync' ? { projectFiles: { kind: 'sync', mode: 'keep_synced' } }
                : { projectFilesOrigin: { sourceWorkspace, targetWorkspace: workspaceAddressFromRefV1(copy) } }) },
          }) }), 'accepted-session');
        expect(metadataPatches.at(-1)).toMatchObject({ projectKey: 'copied-from',
          ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: 'copied-to', projectId: 'copied-from' } } } });
        return;
      }
      if (managedCase) {
        const managedCheckout = materializeWorkspaceRefForMachineRoot([], {
          serverId: 'srv_rf10_home', machineId: 'machine-a', rootPath: '/managed/repository',
          repositoryIdentity: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repository' },
          nowMs: 3, createId: () => 'managed-git-checkout',
        }).workspaceRef;
        const managedKey = { kind: 'workspace-ref' as const, serverId: managedCheckout.serverId, id: managedCheckout.id };
        rows.push({ key: managedKey, revision: 0, content: { t: 'plain', v: { key: managedKey, value: managedCheckout } } });
        const correspondence = buildSessionCreationCorrespondence({
          identity: { callerCreationNamespace: 'owner', creationKey: 'managed-git' },
          recipe: { execution: { machineId: 'machine-a', directory: { kind: 'path', path: '/managed/repository' } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            managedGitCheckout: { repository: managedCheckout.repositoryIdentity!,
              targetWorkspace: workspaceAddressFromRefV2(managedCheckout), checkoutPath: '/managed/repository' } },
        });
        await register(createTestMetadata({ path: '/managed/repository', sessionDirectoryV1: { v: 1, kind: 'managed' },
          sessionCreationCorrespondenceV1: correspondence }), 'accepted-session');
        expect(metadataPatches.at(-1)).toMatchObject({ projectKey: managedCheckout.projectKey,
          ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: managedCheckout.id,
            projectId: managedCheckout.projectKey } } } });
        return;
      }
      if (checkStatus) {
        const statusMetadata = { ...metadata, path: root, machineId: 'machine-a' };
        currentSessionMetadata = statusMetadata;
        const credentials = {
          token: `header.${Buffer.from(JSON.stringify({ sub: 'project-owner' })).toString('base64url')}.signature`,
          encryption: null,
        };
        const statusExecutor = createActionExecutor(createCliActionDeps({
          credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain', ctx: null,
          serverId: profile.id, serverHttpBaseUrl: profile.serverUrl,
        }));
        const readStatus = (signal?: AbortSignal) => statusExecutor.execute(
          'session.status.get', { sessionId: 'accepted-session', includeAcceptedWorkspace: true },
          { surface: 'ui', authority: 'present_user', ...(signal ? { signal } : {}) },
        );
        const startPendingRegistration = async () => {
          const writing = Promise.withResolvers<void>();
          const settledWrite = Promise.withResolvers<'conflict' | 'refused'>();
          atNextRowWrite = () => {
            writing.resolve();
            return settledWrite.promise;
          };
          const registration = register(statusMetadata, 'accepted-session');
          void registration.catch(() => {});
          await Promise.race([writing.promise, registration]);
          return { registration, settleWrite: settledWrite.resolve };
        };
        const beforeRegistration = await readStatus();
        expect(beforeRegistration).toMatchObject({ ok: true, result: { session: { id: 'accepted-session' } } });
        expect(beforeRegistration).not.toHaveProperty('result.acceptedWorkspace');

        const refused = await startPendingRegistration();
        const refusedRead = readStatus();
        const statusBeforeRefusedWrite = await Promise.race([refusedRead, setImmediate('waiting' as const)]);
        refused.settleWrite('refused');
        await expect(refused.registration).rejects.toMatchObject({ code: 'project_account_rows_invalid-request' });
        expect(statusBeforeRefusedWrite).toBe('waiting');
        expect(await refusedRead).toEqual(beforeRegistration);

        const pending = await startPendingRegistration();
        const checkoutRead = readStatus();
        const reader = new AbortController();
        const cancelledRead = readStatus(reader.signal);
        await setImmediate();
        reader.abort();
        const cancelled = await cancelledRead;
        pending.settleWrite('conflict');
        await pending.registration;
        expect(cancelled).toMatchObject({ ok: false, errorCode: 'cancelled' });
        // The Project the checkout belongs to comes with it, so a reader never derives that itself.
        const statusRow = rows.flatMap(row => row.content?.t === 'plain' && row.content.v.key.kind === 'workspace-ref'
          && 'rootPath' in row.content.v.value && row.content.v.value.rootPath === root
          && row.content.v.value.serverId === 'srv_rf10_home' ? [row.content.v.value] : [])[0]!;
        expect(await checkoutRead).toMatchObject({ ok: true, result: { acceptedWorkspace: {
          checkout: { rootPath: root, serverId: 'srv_rf10_home', machineId: 'machine-a' },
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repository' },
        }, acceptedProject: { serverId: 'srv_rf10_home', projectKey: statusRow.projectKey ?? statusRow.id } } });
        return;
      }
      ownerProjection = 'recipient';
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'workspace_registration_requester_channel_unavailable' });
      ownerProjection = 'missing';
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'workspace_registration_owner_unavailable' });
      expect(requests).toHaveLength(0);
      ownerProjection = 'owner';
      // A Session-private managed folder is classified once as in no Project, never as a Project row.
      await register({ ...metadata, sessionDirectoryV1: { v: 1, kind: 'managed' } }, 'accepted-session');
      expect(requests).toHaveLength(0);
      expect(metadataPatches).toEqual([expect.objectContaining({ mode: 'owner', projectKey: null })]);
      await register({ ...metadata, sessionDirectoryV1: { v: 1, kind: 'managed' } }, 'accepted-session');
      expect(metadataPatches).toHaveLength(1);
      metadataPatches.length = 0;
      await register(metadata, 'accepted-session');
      const accepted = rows.flatMap(row => row.content?.t === 'plain' && row.content.v.key.kind === 'workspace-ref'
        && 'id' in row.content.v.value && row.content.v.value.serverId === 'srv_rf10_home' ? [row.content.v.value] : []);
      expect(accepted).toHaveLength(1);
      expect(accepted[0]).toMatchObject({ rootPath: root, serverId: 'srv_rf10_home', machineId: 'machine-a' });
      expect(accepted[0]?.repositoryIdentity).toEqual({ kind: 'github', deployment: 'https://github.com', repository: 'owner/repository' });
      // The real accepted-root owner used by Open, on a client without this profile alias,
      // must reuse the daemon's row rather than assigning a second anchor.
      const reopened = materializeWorkspaceRefForMachineRoot(accepted, { serverId: 'srv_rf10_home', machineId: 'machine-a',
        rootPath: root, nowMs: 2, createId: () => 'incorrect-second-anchor' });
      expect(reopened).toMatchObject({ created: false, workspaceRef: { id: accepted[0]!.id, serverId: 'srv_rf10_home' } });
      expect(projectProjectListV1({ serverId: 'srv_rf10_home', workspaceRefs: accepted }).items)
        .toMatchObject([{ workspaceAddress: { serverId: 'srv_rf10_home', workspaceId: accepted[0]!.id, rootPath: root } }]);
      expect(projectWorkspaceRefV1(accepted[0]!)).toEqual({ serverId: 'srv_rf10_home', projectKey: accepted[0]!.id });
      expect(metadataPatches).toHaveLength(1);
      expect(metadataPatches[0]).toMatchObject({ mode: 'owner', projectKey: accepted[0]!.id,
        ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: accepted[0]!.id, projectId: accepted[0]!.id } } } });
      expect(metadataPatches[0]?.sharedMetadata.ciphertext).not.toContain(root);
      expect(metadata.path).toBe(directory);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.topologyChange).toBe(true);
      const project = projectWorkspaceRefV1(accepted[0]!);
      await mutateProjectAccountOrganization({
        credentials: { token: 'project-token', encryption: null }, ...project,
        mutate: value => ({ ...value, hidden: true, pinned: true }),
      });
      const acceptedOrganization = rows.find(row => row.key.kind === 'project-organization'
        && row.key.serverId === project.serverId && row.key.projectKey === project.projectKey);
      expect(acceptedOrganization?.content).toEqual({ t: 'plain', v: {
        key: { kind: 'project-organization', ...project }, value: { hidden: true, pinned: true },
      } });
      await register({ ...metadata, workspaceId: accepted[0]!.id, projectId: project.projectKey }, 'accepted-session');
      expect(requests).toHaveLength(2);
      expect(metadataPatches).toHaveLength(1);
      // One currentness read per owner write: the managed "no Project" publication and the Project key.
      expect(vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness'))).toHaveLength(2);
      // A retained accepted checkout remains authoritative in a sandbox whose
      // execution directory cannot itself be inspected as a repository.
      publishedProjectKey = null;
      await register({ ...metadata, path: join(root, 'unavailable-sandbox'), workspaceId: accepted[0]!.id,
        projectId: project.projectKey }, 'accepted-session');
      expect(metadataPatches).toHaveLength(2);
      expect(metadataPatches[1]?.projectKey).toBe(project.projectKey);
      expect(requests).toHaveLength(2);
      expect(rows.find(row => row.key.kind === 'project-organization'
        && row.key.serverId === project.serverId && row.key.projectKey === project.projectKey))
        .toEqual(acceptedOrganization);
      expect(rows.find(row => row.key.kind === 'project-organization' && row.key.projectKey === 'hidden-project')).toEqual(organization);
      expect(rows.find(row => row.key.kind === 'workspace-ref' && row.key.serverId === 'home-b')?.content)
        .toEqual({ t: 'plain', v: { key: otherKey, value: other } });
      await register(createTestMetadata({ path: tmpdir() }), 'accepted-session');
      expect(requests).toHaveLength(2);

      // Open can accept an ordinary directory without SCM or an existing metadata workspaceId.
      const plainRoot = await realpath(await mkdtemp(join(tmpdir(), 'happier-accepted-plain-workspace-')));
      try {
        // Before any Project accepts it, an unclassified plain folder publishes "no Project" once.
        publishedProjectKey = null;
        const beforeNone = metadataPatches.length;
        await register(createTestMetadata({ path: plainRoot, machineId: 'machine-a' }), 'accepted-session');
        expect(metadataPatches).toHaveLength(beforeNone + 1);
        expect(metadataPatches.at(-1)?.projectKey).toBeNull();
        expect(publishedProjectKeyNone).toBe(true);
        await register(createTestMetadata({ path: plainRoot, machineId: 'machine-a' }), 'accepted-session');
        expect(metadataPatches).toHaveLength(beforeNone + 1);
        const plainRef = materializeWorkspaceRefForMachineRoot([], { serverId: 'srv_rf10_home', machineId: 'machine-a',
          rootPath: plainRoot, nowMs: 1, createId: () => 'accepted-plain-checkout' }).workspaceRef;
        const key = { kind: 'workspace-ref' as const, serverId: plainRef.serverId, id: plainRef.id };
        rows.push({ key, revision: 0, content: { t: 'plain', v: { key, value: plainRef } } });
        // New Sessions lack a key; Handoff can retain the previous accepted
        // anchor until this same target-acceptance callback publishes its ref.
        for (const previousKey of [null, project.projectKey]) {
          publishedProjectKey = previousKey;
          const before = metadataPatches.length;
          await register(createTestMetadata({ path: plainRoot, machineId: 'machine-a' }), 'accepted-session');
          expect(metadataPatches).toHaveLength(before + 1);
          expect(metadataPatches.at(-1)).toMatchObject({ projectKey: plainRef.projectKey,
            ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: plainRef.id, projectId: plainRef.projectKey } } } });
          expect(requests).toHaveLength(2);
          // Gaining a Project later replaces the published "no Project".
          expect(publishedProjectKeyNone).toBe(false);
        }
      } finally { await rm(plainRoot, { recursive: true, force: true }); }
      publishedProjectKey = project.projectKey;

      const registrationElsewhere = createAcceptedSessionWorkspaceRegistration({
        credentials: { token: 'project-token', encryption: null }, serverId: profile.id, machineId: 'machine-b', inspectLocation,
      });
      const registerElsewhere: typeof registrationElsewhere = async (metadata, sessionId) => {
        currentSessionMetadata = { ...metadata, machineId: 'machine-b' };
        await registrationElsewhere(metadata, sessionId);
      };
      const checkout = async (name: string, remote?: string) => {
        const checkoutRoot = join(root, name);
        await mkdir(join(checkoutRoot, 'nested'), { recursive: true });
        await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: checkoutRoot });
        if (remote) await execFileAsync('git', ['remote', 'add', 'origin', remote], { cwd: checkoutRoot });
        return checkoutRoot;
      };
      const refAt = (checkoutRoot: string) => rows.flatMap(row => row.content?.t === 'plain'
        && row.content.v.key.kind === 'workspace-ref' && 'id' in row.content.v.value
        && row.content.v.value.serverId === 'srv_rf10_home' && row.content.v.value.rootPath === checkoutRoot ? [row.content.v.value] : [])[0];
      const secondRoot = await checkout('second', 'git@github.com:owner/repository.git');
      await registerElsewhere(createTestMetadata({ path: '/agent/checkout', sessionWorkspaceLocationV1: {
        v: 1, machineId: 'machine-b', agentPath: '/agent/checkout', machinePath: join(secondRoot, 'nested'),
      } }), 'accepted-session');
      expect(refAt(secondRoot)).toMatchObject({ machineId: 'machine-b', rootPath: secondRoot, projectKey: project.projectKey,
        repositoryIdentity: accepted[0]?.repositoryIdentity });
      expect(metadataPatches.at(-1)).not.toHaveProperty('projectKey');
      expect(metadataPatches.at(-1)).toMatchObject({ ownerMetadata: { t: 'plain', v: {
        workspace: { workspaceId: refAt(secondRoot)!.id, projectId: project.projectKey },
      } } });
      expect(rows.find(row => row.key.kind === 'project-organization'
        && row.key.serverId === project.serverId && row.key.projectKey === project.projectKey)).toEqual(acceptedOrganization);

      const unknownRoot = await checkout('unknown');
      await registerElsewhere(createTestMetadata({ path: unknownRoot }), 'accepted-session');
      const unknown = refAt(unknownRoot)!;
      expect(unknown.projectKey).toBe(unknown.id);
      expect(unknown.projectKey).not.toBe(project.projectKey);
      expect(unknown.repositoryIdentity).toBeUndefined();
      await execFileAsync('git', ['remote', 'add', 'origin', 'https://github.com/owner/repository.git'], { cwd: unknownRoot });
      await registerElsewhere(createTestMetadata({ path: unknownRoot }), 'accepted-session');
      // A checkout that first learns its repository joins that repository's Project (owner ruling of 8 November).
      expect(refAt(unknownRoot)).toMatchObject({ id: unknown.id, projectKey: project.projectKey,
        repositoryIdentity: accepted[0]?.repositoryIdentity });
      const thirdRoot = await checkout('third', 'https://github.com/owner/repository.git');
      const beforeThird = requests.length;
      await registerElsewhere(createTestMetadata({ path: thirdRoot }), 'accepted-session');
      expect(refAt(thirdRoot)).toMatchObject({ machineId: 'machine-b', rootPath: thirdRoot,
        projectKey: project.projectKey, repositoryIdentity: accepted[0]?.repositoryIdentity });
      expect(refAt(secondRoot)?.projectKey).toBe(project.projectKey);
      expect(refAt(unknownRoot)?.projectKey).toBe(project.projectKey);
      expect(rows.find(row => row.key.kind === 'project-organization'
        && row.key.serverId === project.serverId && row.key.projectKey === project.projectKey)).toEqual(acceptedOrganization);
      expect(rows.find(row => row.key.kind === 'project-organization' && row.key.projectKey === 'hidden-project')).toEqual(organization);
      expect(requests).toHaveLength(beforeThird + 1);

      // A linked checkout observed first has the main checkout's one local anchor.
      const mainRoot = await checkout('z-local-main');
      await execFileAsync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'initial'], { cwd: mainRoot });
      const linkedRoot = join(root, 'a-local-linked');
      await execFileAsync('git', ['worktree', 'add', '-b', 'local-feature', linkedRoot], { cwd: mainRoot });
      await registerElsewhere(createTestMetadata({ path: linkedRoot }), 'accepted-session');
      expect(refAt(mainRoot)).toBeDefined();
      expect(refAt(linkedRoot)?.projectKey).toBe(refAt(mainRoot)?.projectKey);
      const familyAnchor = refAt(linkedRoot)!.projectKey;
      await registerElsewhere(createTestMetadata({ path: mainRoot }), 'accepted-session');
      expect(refAt(mainRoot)?.projectKey).toBe(familyAnchor);
      const localClone = join(root, 'independent-local-clone');
      await execFileAsync('git', ['clone', mainRoot, localClone], { cwd: root });
      await registerElsewhere(createTestMetadata({ path: localClone }), 'accepted-session');
      expect(refAt(localClone)?.projectKey).not.toBe(familyAnchor);
      // Existing accepted anchors win before discovering an absent main ref.
      const mainIndex = rows.findIndex(row => row.key.kind === 'workspace-ref' && row.key.id === refAt(mainRoot)!.id);
      rows.splice(mainIndex, 1);
      const hiddenLinked = refAt(linkedRoot)!;
      const beforeAccepted = requests.length;
      await registerElsewhere(createTestMetadata({ path: linkedRoot, workspaceId: hiddenLinked.id, projectId: hiddenLinked.projectKey }), 'accepted-session');
      expect(refAt(mainRoot)).toBeUndefined();
      expect(refAt(linkedRoot)?.projectKey).toBe(familyAnchor);
      expect(requests).toHaveLength(beforeAccepted);

      const custodianRows = structuredClone(rows);
      const daemonSnapshot = getActiveProjectAccountRowsSnapshot();
      ownerProjection = 'recipient';
      requesterAvailable = true;
      await register(metadata, 'accepted-session');
      expect(requesterRows.find(row => row.key.kind === 'workspace-ref')?.content).toMatchObject({ t: 'plain', v: {
        value: { ...requesterRef, repositoryIdentity: accepted[0]?.repositoryIdentity },
      } });
      expect(vi.mocked(axios.patch).mock.lastCall?.[2]?.headers).toMatchObject({ Authorization: 'Bearer requester-token' });
      expect(requesterRows.find(row => row.key.kind === 'project-organization')).toEqual(requesterOrganization);
      expect(rows).toEqual(custodianRows);
      expect(getActiveProjectAccountRowsSnapshot()).toBe(daemonSnapshot);
      ownerProjection = 'missing';
      // The custodian need not be permitted to read this private Session at all.
      await register(metadata, 'accepted-session');
      expect(rows).toEqual(custodianRows);
      const beforeRefusal = requests.length;
      requesterCurrent = false;
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'workspace_registration_requester_channel_unavailable' });
      requesterCurrent = true;
      requesterSessionId = 'another-session';
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'workspace_registration_requester_channel_unavailable' });
      requesterSessionId = 'accepted-session';
      for (const field of ['serverId', 'machineId'] as const) {
        const original = requester.attribution[field];
        requester.attribution[field] = 'wrong-target';
        await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'workspace_registration_requester_channel_unavailable' });
        requester.attribution[field] = original;
      }
      revokeRequesterOnList = true;
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'project_requester_authority_unavailable' });
      revokeRequesterOnList = false;
      requesterCurrent = true;
      expect(requests).toHaveLength(beforeRefusal);
      expect(rows).toEqual(custodianRows);
      expect(getActiveProjectAccountRowsSnapshot()).toBe(daemonSnapshot);
      ownerProjection = 'owner';
      requesterAvailable = false;
      await expect(createAcceptedSessionWorkspaceRegistration({ credentials: { token: 'project-token', encryption: null },
        serverId: 'unbound-profile', machineId: 'machine-a', inspectLocation })(metadata, 'accepted-session'))
        .rejects.toMatchObject({ code: 'workspace_registration_home_unavailable' });
      const legacyKey = { kind: 'workspace-ref' as const, serverId: profile.id, id: 'retained-local-anchor' };
      const legacyRoot = await checkout('retained-local');
      rows.push({ key: legacyKey, revision: 3, content: { t: 'plain', v: { key: legacyKey,
        value: { id: legacyKey.id, serverId: profile.id, machineId: 'machine-a', rootPath: legacyRoot, createdAtMs: 1 } } } });
      const retained = structuredClone(rows);
      await expect(register(createTestMetadata({ path: legacyRoot }), 'accepted-session')).rejects.toMatchObject({ code: 'project_home_reconciliation_required' });
      expect(rows).toEqual(retained);
      expect(requests).toHaveLength(beforeRefusal);
      await expect(createProjectAccountSnapshotMutation({ credentials: { token: 'project-token', encryption: null }, serverId: profile.id })(snapshot => ({
        ...snapshot, workspaceRefs: snapshot.workspaceRefs.map(ref => ref.id === legacyKey.id ? { ...ref, label: 'Retained checkout' } : ref),
      }))).resolves.toMatchObject({ status: 'applied' });
      expect(rows.find(row => row.key.kind === 'workspace-ref' && row.key.id === legacyKey.id)?.content)
        .toMatchObject({ t: 'plain', v: { value: { id: legacyKey.id, serverId: profile.id, rootPath: legacyRoot, label: 'Retained checkout' } } });
      const unrelatedRoot = await checkout('unrelated-new');
      await register(createTestMetadata({ path: unrelatedRoot }), 'accepted-session');
      expect(refAt(unrelatedRoot)).toMatchObject({ serverId: 'srv_rf10_home', rootPath: unrelatedRoot });

      publishedProjectKey = null;
      conflictOnNextMetadataPatch = () => {
        currentSessionMetadata = { ...currentSessionMetadata, summary: { text: 'A newer summary', updatedAt: 10 } };
      };
      await register(metadata, 'accepted-session');
      expect(metadataPatches.at(-1)).toMatchObject({ projectKey: project.projectKey,
        ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: accepted[0]!.id, projectId: project.projectKey } } } });
      expect(JSON.parse(metadataPatches.at(-1)!.sharedMetadata.ciphertext))
        .toMatchObject({ summary: { text: 'A newer summary', updatedAt: 10 } });

      publishedProjectKey = null;
      conflictOnNextMetadataPatch = () => {
        currentSessionMetadata = { ...currentSessionMetadata, workspaceId: accepted[0]!.id, projectId: project.projectKey,
          machineId: 'sandbox-machine', path: '/sandbox/execution' };
      };
      await register({ ...metadata, workspaceId: accepted[0]!.id, projectId: project.projectKey }, 'accepted-session');
      expect(metadataPatches.at(-1)).toMatchObject({ projectKey: project.projectKey,
        ownerMetadata: { t: 'plain', v: { workspace: { workspaceId: accepted[0]!.id, projectId: project.projectKey,
          machineId: 'sandbox-machine', path: '/sandbox/execution' } } } });

      publishedProjectKey = null;
      conflictOnNextMetadataPatch = () => {
        const unrelated = refAt(unrelatedRoot)!;
        currentSessionMetadata = { ...currentSessionMetadata, workspaceId: unrelated.id, projectId: unrelated.projectKey };
      };
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'session_publisher_authority_lost' });
      expect(publishedProjectKey).toBeNull();

      publishedProjectKey = null;
      conflictOnNextMetadataPatch = () => {
        currentSessionMetadata = mergeSessionMetadataForStartup({ mode: 'attach', attachMetadataIdentityPolicy: 'replace_with_runtime_identity', nowMs: 1,
          current: { ...currentSessionMetadata, workspaceId: accepted[0]!.id, projectId: project.projectKey },
          next: createTestMetadata({ path: unrelatedRoot, machineId: 'machine-a' }) });
        expect(currentSessionMetadata.workspaceId).toBeUndefined();
      };
      await expect(register(metadata, 'accepted-session')).rejects.toMatchObject({ code: 'session_publisher_authority_lost' });
      expect(publishedProjectKey).toBeNull();

    } finally {
      env.restore();
      reloadConfiguration();
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
