import * as machineTransport from '@/session/transport/rpc/machineRpc';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, computeWorkspaceSyncPolicyDigest, createActionExecutor, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareApprovalRequest } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { markRpcRequestDisposition } from '@happier-dev/sync-client';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces';
import { workspaceAddressFromRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces';
import {
  ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema, buildProjectAccountRowPhysicalKeyV1,
  type ProjectAccountRowV1,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ProjectSetupSetOutputV1Schema } from '@happier-dev/protocol/projects/projectSetupSetV1';
import { PROJECT_SETUP_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ArtifactActionInputSchemasV1, type ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { z } from 'zod/mini';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, projectSetupSelectionV1, projectSharedSetupDigestV1,
  readAcceptedProjectSetupV1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createProjectDefinitionAction } from '@/rpc/handlers/projectDefinitions';
import { printActionCliSuccessWarning } from '@/cli/actions/commandPresentation';
import { createCliActionDeps } from './createCliActionDeps';
import { readProjectAccountRows, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { updateSettings } from '@/persistence';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { logger } from '@/ui/logger';

afterEach(() => { vi.restoreAllMocks(); withdrawActiveProjectAccountRowsSnapshot(); });
const ref = { id: 'workspace-a', serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo', projectKey: 'anchor-a', createdAtMs: 1 };
const refB = { ...ref, id: 'workspace-b', machineId: 'machine-b', rootPath: '/repo-b' };
const organizationKey = { kind: 'project-organization' as const, serverId: 'home-a', projectKey: 'anchor-a' };
const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-a' })).toString('base64url')}.signature`;

// HTTP is the external boundary. Opening, admission, mutation and graph protection remain real.
function accountRows(rows: ProjectAccountRowV1[], options?: Readonly<{ rejectAfterWrite?: boolean }>) {
  let wrote = false;
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (wrote && options?.rejectAfterWrite) throw new Error('Home went offline after acknowledging the mutation');
    if (String(url).endsWith('/v1/account/authoring-memory')) return { status: 200, data: { rows: [] } };
    if (!String(url).endsWith('/v1/account/encryption')) throw new Error(`Unexpected GET ${url}`);
    return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (String(url).endsWith('/v1/account/project-rows/list')) return projectAccountRowsReadHttpResponse(rows, String(url), body);
    if (String(url).endsWith('/v1/account/project-rows/read')) {
      const { key } = ProjectAccountRowReadRequestV1Schema.parse(body);
      const row = rows.find(prior => buildProjectAccountRowPhysicalKeyV1(prior.key) === buildProjectAccountRowPhysicalKeyV1(key));
      return { status: 200, data: row ? { status: 'present', row } : { status: 'absent' } };
    }
    if (!String(url).endsWith('/v1/account/project-rows/mutate')) throw new Error(`Unexpected POST ${url}`);
    // Axios crosses a JSON boundary; optional undefined fields do not reach the Home or its acknowledgement.
    const request = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(JSON.stringify(body)));
    const updates: ProjectAccountRowV1[] = [];
    for (const mutation of request.mutations) {
      const prior = rows.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(mutation.key));
      if (mutation.expectedRevision !== (prior?.revision ?? 'absent')) {
        return { status: 409, data: { status: 'conflict', key: mutation.key, revision: prior?.revision ?? -1 } };
      }
      updates.push({ key: mutation.key, revision: (prior?.revision ?? -1) + 1, content: mutation.content });
    }
    for (const row of updates) {
      const index = rows.findIndex(prior => buildProjectAccountRowPhysicalKeyV1(prior.key) === buildProjectAccountRowPhysicalKeyV1(row.key));
      if (index < 0) rows.push(row); else rows[index] = row;
    }
    wrote = true;
    return { status: 200, data: { status: 'updated', rows: updates, cursor: 6 } };
  });
  return { get, post, writes: () => post.mock.calls.filter(([url]) => String(url).endsWith('/mutate')) };
}
function refRow(value: WorkspaceRefV1 = ref): ProjectAccountRowV1 {
  const key = { kind: 'workspace-ref' as const, serverId: value.serverId, id: value.id };
  return { key, revision: 2, content: { t: 'plain', v: { key, value } } };
}
function dependencies(invoke = vi.fn().mockResolvedValue({ ok: true })) {
  return createCliActionDeps({ token, credentials: { token, encryption: null },
    serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test', sessionId: 'session-a', mode: 'plain', ctx: null,
    machineActionDirectTargetTransport: { machineId: 'machine-a', invoke },
  });
}
function relationship() {
  return { v: 1 as const, relationshipId: 'rel-ab', controllerMachineId: 'machine-a', alphaWorkspaceRefId: ref.id,
    betaWorkspaceRefId: refB.id, mode: 'keep_both_in_sync' as const, enabled: true, createdAtMs: 1, updatedAtMs: 1,
    contentPolicy: { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [],
      policyDigest: computeWorkspaceSyncPolicyDigest({ v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] }) } };
}
function graphRow(): ProjectAccountRowV1 {
  const key = { kind: 'relationship-graph' as const };
  return { key, revision: 5, content: { t: 'plain', v: { key, value: { relationships: [relationship()] } } } };
}

describe('credentialed Session Project mutation and Sync row ports', () => {
  it.each([
    { scenario: 'matching', present: true, sameHome: true, errorCode: null },
    { scenario: 'missing', present: false, sameHome: true, errorCode: 'workspace_ref_missing' },
    { scenario: 'different Home', present: true, sameHome: false, errorCode: 'server_scope_mismatch' },
  ])('links only the selected managed checkout through the Source Action ($scenario)', async ({ present, sameHome, errorCode }) => {
    const guest = { v: 2, kind: 'managed', id: 'guest-row', serverId: ref.serverId,
      rootPath: ref.rootPath, managedId: 'managed-a', controller: { machineId: ref.machineId, installationId: 'install-a' },
      createdAtMs: 1 } satisfies WorkspaceRefV1;
    const rows = present ? [refRow(), refRow(guest)] : [refRow()];
    const boundary = accountRows(rows);
    const repository = {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'acme/repo', cloneUrl: 'https://github.com/acme/repo.git', visibility: 'private' },
      protocol: 'https',
    };
    const sourceInput = { serverId: ref.serverId, name: 'Acme repository', requestKey: 'confirm-repository', repository };
    const acceptedSource = { id: 'confirmed-source', name: sourceInput.name, repository, revision: 2,
      owner: { kind: 'account', accountId: 'account-a' }, audience: [], createdByAccountId: 'account-a' };
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      expect(request.url).toBe('https://home-a.example.test/v1/projects/sources');
      expect(request.data).toEqual(sourceInput);
      return { status: 201, data: { ok: true, source: acceptedSource, canManage: true } };
    });

    await expect(createActionExecutor(dependencies()).execute('projects.sources.create',
      { ...sourceInput, checkout: workspaceAddressFromRefV2(sameHome ? guest : { ...guest, serverId: 'home-b' }) },
      { surface: 'cli', bypassApprovals: true })).resolves.toMatchObject({
      ok: true, result: { ok: true, source: acceptedSource, checkout: errorCode
        ? { status: 'unlinked', errorCode }
        : { status: 'linked', workspaceId: guest.id } },
    });
    expect(rows[0]).toEqual(refRow());
    expect(boundary.post.mock.calls.filter(([url]) => String(url).endsWith('/read')).map(([, body]) => body))
      .toEqual(sameHome ? [{ key: refRow(guest).key }] : []);
    const expectedGuest = errorCode ? guest : { ...guest, source: { sourceId: acceptedSource.id, revision: acceptedSource.revision } };
    expect(rows[1]?.content).toEqual(present ? { t: 'plain', v: { key: refRow(guest).key, value: expectedGuest } } : undefined);
    expect(boundary.writes()).toHaveLength(errorCode ? 0 : 1);
  });

  it('admits portable Home Account listing and exact Workspace reads while refusing lost bindings', async () => {
    await withTempDir('project-rows-portable-', async home => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
      const profileId = 'rows-local-profile';
      const homeId = 'srv_portableRows';
      const serverUrl = 'https://rows-home.test';
      try {
        scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: profileId });
        reloadConfiguration();
        const profile = { id: profileId, name: 'Rows Home', serverUrl, webappUrl: serverUrl,
          createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const,
          homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: homeId,
            canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }) };
        await updateSettings(settings => ({ ...settings, activeServerId: profileId, servers: { [profileId]: profile } }));
        // Set up from a Source: a Project the person added, so the Home's list includes it (owner 11-08).
        const portableRef = { ...ref, serverId: homeId, source: { sourceId: 'portable-source', revision: 1 } };
        const boundary = accountRows([refRow(portableRef), refRow({ ...refB, serverId: homeId }), graphRow()]);
        const invoke = vi.fn().mockImplementation(async (method, request) => method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT
            ? request.operationId === 'portable-replace' && request.replaceRelationshipId !== 'rel-ab'
              ? { error: 'Handoff target root overlaps an active operation', errorCode: 'workspace_root_in_use' }
              : { type: 'not_required' }
          : method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATION_OBSERVE ? {
              outcome: 'succeeded', relationshipId: 'rel-portable', controllerMachineId: ref.machineId,
              sourceWorkspaceRefId: ref.id, targetWorkspaceRefId: refB.id,
            }
          : method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE ? {
              v: 1, created: true, relationshipId: 'rel-portable', controllerMachineId: ref.machineId,
              sourceWorkspaceRefId: ref.id, targetWorkspaceRefId: refB.id,
              status: { relationshipId: 'rel-portable', controllerMachineId: ref.machineId, state: 'watching',
                alphaPath: ref.rootPath, betaPath: refB.rootPath, mode: 'keep_both_in_sync',
                endpointStates: { alpha: null, beta: null }, conflictCount: 0, lastCycleObservedAtMs: null },
            }
          : { status: 'page', relationshipId: 'rel-ab', conflicts: [], totalCount: 0, nextCursor: null });
        const actions = createCliActionDeps({ token, credentials: { token, encryption: null },
          serverId: profileId, serverHttpBaseUrl: serverUrl, sessionId: 'session-a', mode: 'plain', ctx: null,
          machineActionDirectTargetTransport: { machineId: 'machine-a', invoke } });
        const executor = createActionExecutor(actions);
        const context = { surface: 'cli' as const, serverId: homeId, bypassApprovals: true };
        const syncResult = await executor.execute('workspace.sync.relationship.create', {
          v: 1, sourceWorkspaceRefId: ref.id, targetMachineId: ref.machineId, targetPath: refB.rootPath,
          mode: 'keep_both_in_sync', contentPolicy: relationship().contentPolicy, destinationIntent: 'use_existing',
        }, { ...context, surface: 'agent', serverId: profileId, serverIdentityId: homeId, actionRequestId: 'portable-sync' });
        expect.soft(syncResult, JSON.stringify(syncResult))
          .toMatchObject({ ok: true, result: { created: true, relationshipId: 'rel-portable' } });
        expect(invoke).toHaveBeenCalledWith(
          RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE,
          expect.objectContaining({ operationId: 'portable-sync' }),
          expect.objectContaining({ localActionContext: expect.objectContaining({ surface: 'agent' }) }),
        );
        const replacement = await executor.execute('workspace.sync.relationship.replace', {
          v: 1, replaceRelationshipId: 'rel-ab', sourceWorkspaceRefId: ref.id,
          targetMachineId: ref.machineId, targetPath: refB.rootPath, mode: 'keep_both_in_sync',
          contentPolicy: relationship().contentPolicy, destinationIntent: 'use_existing',
        }, { ...context, surface: 'agent', serverId: profileId, serverIdentityId: homeId, actionRequestId: 'portable-replace' });
        expect(replacement, JSON.stringify(replacement)).toMatchObject({ ok: true,
          result: { created: true, relationshipId: 'rel-portable' } });
        await expect(actions.workspaceSyncRelationshipObserveCreation!({ serverId: profileId, operationId: 'portable-sync',
          input: { v: 1, sourceWorkspaceRefId: ref.id, targetMachineId: refB.machineId, targetPath: refB.rootPath,
            mode: 'keep_synced', contentPolicy: relationship().contentPolicy,
            destinationIntent: 'materialize_from_source_workspace', purpose: 'worker_clean_copy' },
        })).resolves.toMatchObject({ outcome: 'succeeded', relationshipId: 'rel-portable' });
        const syncRead = await actions.workspaceSyncConflictsList!({ input: { controllerMachineId: ref.machineId, relationshipId: 'rel-ab', limit: 50 } })
          .catch(error => ({ errorCode: error.code }));
        expect.soft(syncRead).toMatchObject({ status: 'page', relationshipId: 'rel-ab' });
        // Usage Sources go through the Home even on this computer; only that network hop is replaced.
        const usageHop = vi.spyOn(machineTransport, 'callExactMachineRpc').mockResolvedValue({ sources: [] });
        const usage = await actions.usageSourceAction!({ actionId: 'usage.sources.discover', input: { serverId: homeId, machineId: 'machine-a' } }, context)
          .catch(error => ({ errorCode: error.code }));
        expect.soft(usage).toEqual({ sources: [] });
        expect(usageHop).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine-a', method: 'usage.sources.discover' }));
        // A Stop that never left this computer keeps its own reason; one without an answer stays uncertain.
        const stopUsage = () => actions.usageSourceAction!({ actionId: 'usage.sources.stop',
          input: { serverId: homeId, machineId: 'machine-a', sourceId: 'source-a' } }, context);
        const refused = Object.assign(new Error('Machine unavailable'), { code: 'MACHINE_RPC_UNREACHABLE' });
        usageHop.mockRejectedValueOnce(markRpcRequestDisposition(refused, 'notSent'));
        expect.soft(await stopUsage()).toMatchObject({ ok: false, errorCode: 'MACHINE_RPC_UNREACHABLE' });
        usageHop.mockRejectedValueOnce(markRpcRequestDisposition(refused, 'outcomeUnknown'));
        expect.soft(await stopUsage()).toMatchObject({ ok: false, errorCode: 'usage_source_mutation_outcome_unknown' });
        usageHop.mockRestore();
        const listed = await executor.execute('projects.list', { serverId: homeId }, context);
        expect(listed, JSON.stringify(listed))
          .toMatchObject({ ok: true, result: { items: [
            { serverId: homeId, projectKey: { serverId: homeId, id: ref.id } },
            { serverId: homeId, projectKey: { serverId: homeId, id: refB.id } },
          ] } });
        expect(await executor.execute('projects.list', { serverId: profileId }, { ...context, serverId: profileId }))
          .toMatchObject({ ok: true, result: { items: [
            { serverId: homeId, projectKey: { serverId: homeId, id: ref.id } },
            { serverId: homeId, projectKey: { serverId: homeId, id: refB.id } },
          ] } });
        expect(await executor.execute('projects.workspace.update', { serverId: profileId, workspaceId: ref.id, label: 'Portable', pinned: true }, context))
          .toMatchObject({ ok: true, result: { workspaceRef: { ...portableRef, label: 'Portable' }, organization: { pinned: true } } });
        expect(boundary.writes()[0]?.[1]).toMatchObject({ mutations: [
          { key: { kind: 'workspace-ref', serverId: homeId } },
          { key: { kind: 'project-organization', serverId: homeId } },
        ] });
        expect(await executor.execute('projects.visibility.set', {
          target: { serverId: profileId, projectKey: ref.projectKey }, expectedRevision: 0, hidden: true,
        }, context)).toMatchObject({ ok: true, result: { revision: 1, row: { pinned: true, hidden: true } } });
        expect(boundary.writes()[1]?.[1]).toMatchObject({ mutations: [
          { key: { kind: 'project-organization', serverId: homeId } },
        ] });
        for (const scenario of ['wrong', 'ambiguous', 'retired'] as const) {
          await updateSettings((settings): typeof settings => ({ ...settings, servers: scenario === 'retired' ? {} : scenario === 'ambiguous'
            ? { [profileId]: profile, duplicate: { ...profile, id: 'duplicate' } } : { [profileId]: profile } }));
          const rejectedHome = scenario === 'wrong' ? 'srv_wrongRows' : homeId;
          expect(await executor.execute('projects.list', { serverId: rejectedHome }, { ...context, serverId: rejectedHome }))
            .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
          expect(await executor.execute('projects.workspace.update', { serverId: rejectedHome, workspaceId: ref.id, label: 'Rejected' },
            { ...context, serverId: rejectedHome })).toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
          expect(await actions.workspaceSyncRelationshipCreate!({ serverId: rejectedHome, operationId: 'rejected-sync',
            context: { ...context, serverId: rejectedHome },
            input: { v: 1, sourceWorkspaceRefId: ref.id, targetMachineId: refB.machineId, targetPath: refB.rootPath,
              mode: 'keep_both_in_sync', contentPolicy: relationship().contentPolicy, destinationIntent: 'use_existing' } }))
            .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
          expect(await actions.usageSourceAction!({ actionId: 'usage.sources.discover',
            input: { serverId: rejectedHome, machineId: 'machine-a' } }, { ...context, serverId: rejectedHome }))
            .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
        }
        expect(boundary.writes()).toHaveLength(2);
      } finally { scope.restore(); reloadConfiguration(); }
    });
  });

  it('observes a link from a managed Workspace on the Machine that controls it', async () => {
    const guest = { v: 2, kind: 'managed', id: 'guest-row', serverId: ref.serverId, rootPath: ref.rootPath, managedId: 'managed-a',
      controller: { machineId: ref.machineId, installationId: 'install-a' }, createdAtMs: 1 } satisfies WorkspaceRefV1;
    accountRows([refRow(guest), refRow(refB)]);
    const observed = { outcome: 'succeeded', relationshipId: 'rel-guest', controllerMachineId: ref.machineId,
      sourceWorkspaceRefId: guest.id, targetWorkspaceRefId: refB.id };
    await expect(dependencies(vi.fn().mockResolvedValue(observed)).workspaceSyncRelationshipObserveCreation!({ serverId: ref.serverId,
      operationId: 'guest-sync', input: { v: 1, sourceWorkspaceRefId: guest.id, targetMachineId: refB.machineId, targetPath: refB.rootPath,
        mode: 'keep_both_in_sync', contentPolicy: relationship().contentPolicy, destinationIntent: 'use_existing' },
    })).resolves.toMatchObject(observed);
  });

  it('dispatches public Safe metadata updates and Danger Forget through the real row owner', async () => {
    const boundary = accountRows([refRow()]);
    const update = ActionIdSchema.parse('projects.workspace.update');
    const forget = ActionIdSchema.parse('projects.workspace.forget');
    expect(getActionSpec(update)).toMatchObject({ safety: 'safe', executionPlacement: 'account',
      surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true } });
    expect(getActionSpec(forget)).toMatchObject({ safety: 'danger', executionPlacement: 'account',
      surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true } });
    const executor = createActionExecutor(dependencies());
    expect(await executor.execute(update, { serverId: 'home-a', workspaceId: ref.id, label: ' Public label ', pinned: true },
      { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: true, result: {
        workspaceRef: { ...ref, label: 'Public label' }, organization: { pinned: true },
      } });
    expect(await executor.execute(update, { serverId: 'home-a', workspaceId: ref.id, rootPath: '/unaccepted' },
      { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    const withoutApprovalPresenter = createActionExecutor({ ...dependencies(), approvalsCreate: undefined });
    expect(await withoutApprovalPresenter.execute(forget, { serverId: 'home-a', workspaceId: ref.id },
      { surface: 'agent' })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(boundary.writes()).toHaveLength(1);
    expect(await executor.execute(forget, { serverId: 'home-a', workspaceId: ref.id },
      { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: true, result: { workspaceId: ref.id } });
    expect(boundary.writes()).toHaveLength(2);
  });

  it('atomically renames and pins the accepted ref, retaining Hide and its Project anchor', async () => {
    const boundary = accountRows([refRow(), { key: organizationKey, revision: 3,
      content: { t: 'plain', v: { key: organizationKey, value: { hidden: true, promptStack: [] } } } },
      ...Array.from({ length: 1024 }, (_, index): ProjectAccountRowV1 => {
        const key = { kind: 'project-organization' as const, serverId: 'home-a', projectKey: `unrelated-${index}` };
        return { key, revision: 0, content: { t: 'plain', v: { key, value: {} } } };
      })]);
    await expect(dependencies().projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: ref.id, label: 'Renamed', pinned: true }, {
      runtimeAccountId: 'account-a',
    })).resolves.toMatchObject({
      ok: true, workspaceRef: { ...ref, label: 'Renamed' }, organization: { hidden: true, pinned: true, promptStack: [] },
    });
    expect(boundary.writes()).toHaveLength(1);
    expect(boundary.writes()[0]?.[1]).toMatchObject({ topologyChange: false, mutations: [{ expectedRevision: 2 }, { expectedRevision: 3 }] });
    expect(boundary.post.mock.calls.filter(([url]) => !String(url).endsWith('/mutate')).map(([, body]) => body)).toEqual([
      { key: { kind: 'workspace-ref', serverId: 'home-a', id: ref.id } }, { key: organizationKey },
    ]);
  });

  it('pins and unpins a service through the Home\'s one Services organization row, read by its key (projects.services.pin)', async () => {
    const services = { kind: 'services-organization' as const, serverId: 'home-a' };
    const boundary = accountRows([refRow(), { key: services, revision: 1,
      content: { t: 'plain', v: { key: services, value: { pinnedEnvironmentIds: ['env-a'] } } } }]);
    const pin = ActionIdSchema.parse('projects.services.pin');
    expect(getActionSpec(pin)).toMatchObject({ safety: 'safe', executionPlacement: 'account',
      surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true } });
    const executor = createActionExecutor(dependencies());
    expect(await executor.execute(pin, { serverId: 'home-a', environmentId: 'env-b', pinned: true },
      { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: true, result: { ok: true, pinnedEnvironmentIds: ['env-b', 'env-a'] } });
    expect(boundary.writes()).toHaveLength(1);
    expect(boundary.writes()[0]?.[1]).toMatchObject({ topologyChange: false, expectedRefs: [], mutations: [{ key: services, expectedRevision: 1 }] });
    // Already pinned: nothing is written.
    expect(await executor.execute(pin, { serverId: 'home-a', environmentId: 'env-b', pinned: true },
      { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: true, result: { pinnedEnvironmentIds: ['env-b', 'env-a'] } });
    expect(await executor.execute(pin, { serverId: 'home-a', environmentId: 'env-a', pinned: false },
      { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: true, result: { pinnedEnvironmentIds: ['env-b'] } });
    expect(boundary.writes()).toHaveLength(2);
    // Only the services row is read: never the Project census.
    expect(boundary.post.mock.calls.filter(([url]) => String(url).endsWith('/list'))).toHaveLength(0);
  });

  it('Forget tombstones the exact Home ref with the graph and retains the other Home', async () => {
    const boundary = accountRows([refRow(), refRow({ ...ref, serverId: 'home-b' })]);
    await expect(dependencies().projectsWorkspaceForget!({ serverId: 'home-a', workspaceId: ref.id })).resolves.toMatchObject({ ok: true, workspaceId: ref.id });
    expect(boundary.writes()[0]?.[1]).toMatchObject({ topologyChange: true, mutations: [
      { key: { kind: 'workspace-ref', serverId: 'home-a', id: ref.id }, content: null }, { key: { kind: 'relationship-graph' } },
    ] });
  });

  it.each([
    { projectKey: 'self', destinationKey: ref.id, pinned: true },
    { projectKey: 'anchor-b', destinationKey: 'anchor-b', pinned: false },
  ])('persists combined grouping and pin through JSON acknowledgement ($projectKey, $pinned)', async ({ projectKey, destinationKey, pinned }) => {
    const destinationOrganizationKey = { ...organizationKey, projectKey: destinationKey };
    const formerOrganization: ProjectAccountRowV1 = { key: organizationKey, revision: 3,
      content: { t: 'plain', v: { key: organizationKey, value: { pinned, hidden: false } } } };
    const rows = [refRow(), refRow({ ...refB, projectKey: 'anchor-b' }), formerOrganization,
      { key: destinationOrganizationKey, revision: 4,
        content: { t: 'plain' as const, v: { key: destinationOrganizationKey, value: { pinned: !pinned, hidden: true } } } }];
    accountRows(rows);
    await expect(createActionExecutor(dependencies()).execute(ActionIdSchema.parse('projects.workspace.update'),
      { serverId: 'home-a', workspaceId: ref.id, projectKey, pinned },
      { surface: 'cli', bypassApprovals: true })).resolves.toMatchObject({
      ok: true, result: { workspaceRef: { id: ref.id, projectKey: destinationKey }, organization: { pinned, hidden: true } },
    });
    expect(rows.find(row => row.key.kind === 'project-organization' && row.key.projectKey === destinationKey))
      .toMatchObject({ content: { t: 'plain', v: { value: { pinned, hidden: true } } } });
    expect(rows.find(row => row.key.kind === 'project-organization' && row.key.projectKey === organizationKey.projectKey))
      .toEqual(formerOrganization);
  });

  it('retains an absent Project key through JSON acknowledgement of a label change', async () => {
    const { projectKey: _projectKey, ...standalone } = ref;
    const key = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
    accountRows([{ key, revision: 1, content: { t: 'plain', v: { key, value: standalone } } }]);
    await expect(createActionExecutor(dependencies()).execute(ActionIdSchema.parse('projects.workspace.update'),
      { serverId: 'home-a', workspaceId: ref.id, label: 'Named standalone checkout' },
      { surface: 'cli', bypassApprovals: true })).resolves.toMatchObject({
      ok: true, result: { workspaceRef: { id: ref.id, label: 'Named standalone checkout' } },
    });
  });

  it('groups a checkout with another Project, separates it with self, and refuses an unknown Project (owner 11-08)', async () => {
    const separate = { ...refB, projectKey: refB.id };
    const boundary = accountRows([refRow(), refRow(separate)]);
    await expect(dependencies().projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: separate.id, projectKey: 'anchor-a' }))
      .resolves.toMatchObject({ ok: true, workspaceRef: { id: separate.id, projectKey: 'anchor-a' } });
    expect(boundary.writes().at(-1)?.[1]).toMatchObject({ topologyChange: false, mutations: [
      { key: { kind: 'workspace-ref', serverId: 'home-a', id: separate.id } }] });
    await expect(dependencies().projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: ref.id, projectKey: 'self' }))
      .resolves.toMatchObject({ ok: true, workspaceRef: { id: ref.id, projectKey: ref.id } });
    await expect(dependencies().projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: ref.id, projectKey: 'missing' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'project_not_found' });
  });

  it('keeps an acknowledged label change successful when the Home goes offline immediately afterwards', async () => {
    accountRows([refRow()], { rejectAfterWrite: true });
    await expect(dependencies().projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: ref.id, label: 'Accepted' })).resolves.toMatchObject({
      ok: true, workspaceRef: { ...ref, label: 'Accepted' },
    });
  });

  it('keeps acknowledged Forget successful when the Home goes offline immediately afterwards', async () => {
    accountRows([refRow()], { rejectAfterWrite: true });
    await expect(dependencies().projectsWorkspaceForget!({ serverId: 'home-a', workspaceId: ref.id })).resolves.toMatchObject({ ok: true, workspaceId: ref.id });
  });

  it('acknowledges already absent Forget without changing the graph or other rows', async () => {
    const boundary = accountRows([refRow(refB)]);
    expect(await createActionExecutor(dependencies()).execute(ActionIdSchema.parse('projects.workspace.forget'),
      { serverId: 'home-a', workspaceId: ref.id }, { surface: 'cli', bypassApprovals: true })).toMatchObject({
      ok: true, result: { workspaceId: ref.id },
    });
    expect(boundary.writes()).toHaveLength(0);
  });

  it('refuses Forget of a linked ref before any write', async () => {
    const boundary = accountRows([refRow(), refRow(refB), graphRow()]);
    await expect(dependencies().projectsWorkspaceForget!({ serverId: 'home-a', workspaceId: ref.id })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_ref_in_use' });
    expect(boundary.writes()).toHaveLength(0);
    expect(await createActionExecutor(dependencies()).execute(ActionIdSchema.parse('projects.workspace.forget'),
      { serverId: 'home-a', workspaceId: ref.id }, { surface: 'cli', bypassApprovals: true })).toMatchObject({
      ok: false, errorCode: 'workspace_ref_in_use', details: { relationshipIds: ['rel-ab'] },
    });
    expect(boundary.writes()).toHaveLength(0);
  });

  it('refuses wrong-Home and foreign requester mutation before opening the custodian rows', async () => {
    const warn = vi.spyOn(logger, 'warnLocalFile');
    const boundary = accountRows([refRow()]);
    const actions = dependencies();
    await expect(actions.projectsWorkspaceUpdate!({ serverId: 'home-b', workspaceId: ref.id, label: 'Wrong' })).resolves.toMatchObject({ ok: false });
    await expect(actions.projectsWorkspaceForget!({ serverId: 'home-a', workspaceId: ref.id }, { runtimeAccountId: 'foreign-account' })).resolves.toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable', details: { reason: 'runtime_account_mismatch' } });
    await expect(actions.projectsWorkspaceForget!({ serverId: 'home-a', workspaceId: ref.id }, {
      rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session-a' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable', details: { reason: 'rpc_session_without_account' } });
    // Matching public identity is not an admitted host-private requester projection.
    await expect(actions.projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: ref.id, label: 'Unadmitted' }, {
      externalActionCredential: { accountId: 'account-a', principalId: 'principal-a', credentialId: 'credential-a', grant: API_TOKEN_FULL_GRANT_V1 },
    })).resolves.toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable', details: { reason: 'external_credential_without_root' } });
    await expect(actions.projectsWorkspaceUpdate!({ serverId: 'home-a', workspaceId: ref.id, label: 'Foreign' }, {
      externalActionCredential: { accountId: 'foreign-account', principalId: 'foreign-principal', credentialId: 'foreign-credential', grant: API_TOKEN_FULL_GRANT_V1 },
    })).resolves.toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable', details: { reason: 'external_credential_without_root' } });
    await expect(actions.projectsWorkspaceForget!({ serverId: 'home-a', workspaceId: ref.id }, {
      externalActionExecutionAuthorization: { v: 1, token: 'authorization', binding: {
        accountId: 'foreign-account', custodianAccountId: 'account-a', principalId: 'foreign-principal', credentialId: 'foreign-credential',
        grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: 'home-a-identity', machineId: 'machine-a', installationId: 'installation-a',
        actionId: 'projects.workspace.forget', requestId: 'request-a', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine-a' },
      } },
    })).resolves.toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable', details: { reason: 'signed_root_projection' },
      // Approval history and the managed operation keep only the closed cause (L12 r197/r199).
      failureCause: { phase: 'project.requester_admission', errorCode: 'project_requester_authority_unavailable',
        nativeErrorReason: 'signed_root_projection' } });
    // The core executor result, which approval history records, keeps that cause.
    expect(await createActionExecutor(actions).execute(ActionIdSchema.parse('projects.workspace.forget'),
      { serverId: 'home-a', workspaceId: ref.id }, { surface: 'cli', bypassApprovals: true, runtimeAccountId: 'foreign-account' }))
      .toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable',
        failureCause: { nativeErrorReason: 'runtime_account_mismatch' } });
    await expect(actions.projectsVisibilitySet!({ target: { serverId: 'home-a', projectKey: 'anchor-a' }, expectedRevision: 'absent', hidden: true },
      { runtimeAccountId: 'foreign-account' })).resolves.toMatchObject({ ok: false, errorCode: 'project_visibility_access_denied' });
    const contextInput = { target: { serverId: 'home-a', projectKey: 'anchor-a' }, expectedRevision: 'absent' as const,
      intent: { kind: 'detach' as const, entryId: 'entry' } };
    await expect(actions.projectsContextUpdate!(contextInput, { serverId: 'home-b' }))
      .resolves.toEqual({ ok: false, errorCode: 'project_context_access_denied' });
    await expect(actions.projectsContextUpdate!(contextInput, { rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session-a' } }))
      .resolves.toEqual({ ok: false, errorCode: 'project_context_access_denied' });
    expect(warn).toHaveBeenCalledWith('[ProjectAdmission] requester authority refused', { reason: 'signed_root_projection' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('foreign-credential');
    expect(boundary.get).not.toHaveBeenCalled();
    expect(boundary.post).not.toHaveBeenCalled();
  });

  it('prepares the add question for the Session requester and refuses another Account', async () => {
    const actionId = PROJECT_SETUP_SET_ACTION_ID_V1;
    const serverHttpBaseUrl = 'https://home-a.example.test';
    const requesterToken = 'requester-private-token';
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-root', binding: {
      accountId: 'account-b', custodianAccountId: 'account-a', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: ref.serverId, machineId: ref.machineId, installationId: 'installation-a',
      actionId, requestId: 'add-names', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'session', sessionId: 'session-a' },
    } });
    // The Home supplies the real requester's private organization and protected setup detail.
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === `/v1/artifacts/${artifactId}`) {
        expect(config?.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, authorization.token);
        return { status: 200, data: { id: artifactId, ownerAccountId: 'account-b', access: 'owner',
          publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ...revision, seq: 1, createdAt: 1, updatedAt: 1,
          header: encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify({
            kind: PROJECT_SETUP_ARTIFACT_KIND_V1, setupOverrides: { version: 1, environmentVariables: [] },
          }) }),
        } };
      }
      expect(config?.headers).toHaveProperty('Authorization', `Bearer ${requesterToken}`);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, headers: {}, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error(`Unexpected GET ${url}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      expect(url).toBe(`${serverHttpBaseUrl}/v1/account/project-rows/read`);
      expect(body).toEqual({ key: organizationKey });
      expect(config?.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, authorization.token);
      return { status: 200, data: { status: 'present', row: { key: organizationKey, revision: 1, content: {
        t: 'plain', v: { key: organizationKey, value: { setupContent: { artifactId, ...revision } } },
      } } } };
    });
    const admitted = await projectRequesterAccountActionAuthorization({
      authorization, serverIdentityId: ref.serverId, bootstrap: {
        credentials: { token: requesterToken, encryption: null }, serverHttpBaseUrl, isCurrent: async () => true,
        attribution: { accountId: 'account-b', serverId: ref.serverId, machineId: ref.machineId, installationId: 'installation-a' },
      },
    });
    if (!admitted) throw new Error('Requester custody was not admitted');
    const privateKey = nacl.sign.keyPair().secretKey;
    const carrier = await projectExternalActionRequesterHttpAuthorization({
      authorization: admitted, serverId: ref.serverId, serverIdentityId: ref.serverId, serverHttpBaseUrl,
      target: authorization.binding.target, installationId: 'installation-a', privateKey, rootAdmitted: true,
    });
    if (!carrier) throw new Error('Requester HTTP custody was not admitted');
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, mode: 'plain', ctx: null,
      serverId: ref.serverId, serverIdentityId: ref.serverId, sessionId: 'session-a', serverHttpBaseUrl,
      externalActionMachineInstallationId: 'installation-a', externalActionMachineRequestPrivateKey: privateKey });
    const input = {
      projectRef: { serverId: ref.serverId, projectKey: ref.projectKey },
      workspace: workspaceAddressFromRefV1(ref), expectedRevision: 1,
      intent: { kind: 'addVariableNames', names: ['BUILD_KEY', 'SIGNING_KEY'] },
    };
    const context = { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'session-a', starterDepth: 0, turnDepth: 0 },
      serverId: ref.serverId, serverIdentityId: ref.serverId, externalActionTarget: authorization.binding.target,
      externalActionExecutionAuthorization: carrier } as const;
    const prepare = (runtimeAccountId: string) => prepareApprovalRequest({
      deps, actionId, input, actionArgs: input, context: { ...context, runtimeAccountId },
    });
    const question = await prepare('account-b');
    expect(question, JSON.stringify(question)).toMatchObject({
      preview: { summary: expect.stringContaining('BUILD_KEY, SIGNING_KEY') },
    });
    expect(question).toMatchObject({
      preview: { summary: expect.stringContaining('If the Project has other keys, they will be used again.') },
    });
    const requests = get.mock.calls.length + post.mock.calls.length;
    await expect(prepare('account-c')).resolves.toMatchObject({
      ok: false, errorCode: 'project_requester_authority_unavailable',
    });
    expect(get.mock.calls.length + post.mock.calls.length).toBe(requests);
  });

  it('preserves a signed root refusal as partial Machine reboot review evidence', async () => {
    const boundary = accountRows([]);
    const input = { serverId: 'home-a', machineId: 'machine-a', expectedInstallationId: 'installation-a' };
    const actionId = 'machines.reboot';
    await expect(prepareApprovalRequest({ deps: dependencies(), actionId, input, actionArgs: input,
      context: { surface: 'cli', externalActionExecutionAuthorization: { v: 1, token: 'authorization', binding: {
        accountId: 'foreign-account', custodianAccountId: 'account-a', principalId: 'foreign-principal', credentialId: 'foreign-credential',
        grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: 'home-a-identity', machineId: 'machine-a', installationId: 'installation-a',
        actionId, requestId: 'request-a', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine-a' },
      } } },
    })).resolves.toMatchObject({ preview: { machineRebootReview: { deploymentReferences: {
      homeId: 'home-a', machineId: 'machine-a', coverage: 'partial', references: [], nextCursor: null,
      failureCause: { phase: 'project.requester_admission', errorCode: 'project_requester_authority_unavailable',
        nativeErrorReason: 'signed_root_projection' },
    } } } });
    expect(boundary.get).not.toHaveBeenCalled();
    expect(boundary.post).not.toHaveBeenCalled();
  });

  it('returns partial Managed Machine references with the typed requester refusal', async () => {
    const boundary = accountRows([]);
    const deps = dependencies();
    const target = { homeId: 'home-a', managedId: 'managed-a' };
    const context = { surface: 'cli' as const, bypassApprovals: true, runtimeAccountId: 'foreign-account' };
    const partial = {
      homeId: 'home-a', machineId: null, coverage: 'partial', references: [], unavailable: ['requester_authority'],
      failureCause: { phase: 'project.requester_admission', errorCode: 'project_requester_authority_unavailable',
        nativeErrorReason: 'runtime_account_mismatch' },
    };
    await expect(createActionExecutor(deps).execute('machines.managed.references.get', target, context))
      .resolves.toMatchObject({ ok: true, result: partial });
    const actionId = 'machines.managed.delete';
    const input = { ...target, expectedRevision: 2, when: 'now', intent: 'delete', reviewedDependencies: true };
    await expect(deps.buildApprovalPreview!({ actionId, input, context,
      defaultPreview: { actionId, actionArgs: input, summary: 'Delete managed Machine' },
    })).resolves.toMatchObject({ machineReferences: partial });
    expect(boundary.get).not.toHaveBeenCalled();
    expect(boundary.post).not.toHaveBeenCalled();
  });

  it('retains the requester refusal in the Project Setup result without opening Project rows', async () => {
    const boundary = accountRows([refRow()]);
    const result = await dependencies().projectsSetupSet!({
      input: {
        projectRef: { serverId: ref.serverId, projectKey: ref.projectKey },
        workspace: { serverId: ref.serverId, workspaceId: ref.id, machineId: ref.machineId, rootPath: ref.rootPath },
        expectedRevision: 'absent',
        intent: { kind: 'detach' },
      },
      context: { runtimeAccountId: 'foreign-account' },
      executeCanonicalAction: async () => { throw new Error('Refused Project Setup must not execute a child'); },
    });
    expect(ProjectSetupSetOutputV1Schema.parse(result)).toEqual({
      ok: false, errorCode: 'project_requester_authority_unavailable', details: { reason: 'runtime_account_mismatch' },
    });
    expect(boundary.get).not.toHaveBeenCalled();
    expect(boundary.post).not.toHaveBeenCalled();
  });

  it('keeps private setup and warns when detaching Shared setup from a checkout with an invalid Project file', async () => {
    await withTempDir('project-setup-detach-', async rootPath => {
      const checkout = { ...ref, rootPath };
      const workspace = workspaceAddressFromRefV1(checkout);
      const projectRef = { serverId: ref.serverId, projectKey: ref.projectKey };
      const revision = { headerVersion: 1, bodyVersion: 1 };
      const manifest = { version: 1 as const };
      const setupOverrides = { ...manifest, scripts: { personal: { source: { kind: 'command' as const, command: 'echo personal' } } } };
      const acceptedSharedSetup = { sourceId: 'original-source', contentRevision: revision, digest: projectSharedSetupDigestV1(manifest), manifest };
      const originalId = 'original-setup';
      const artifacts = new Map<string, z.infer<typeof ArtifactDocumentV1Schema>>();
      const artifact = (artifactId: string, body: string) => ({
        artifactId, body, header: { kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }, revision, ownerAccountId: 'account-a',
        access: 'owner' as const, publicAudience: 'none' as const, seq: 1, createdAt: 1, updatedAt: 1,
      });
      artifacts.set(originalId, artifact(originalId, JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, acceptedSharedSetup, setupOverrides })));
      accountRows([refRow(checkout), { key: organizationKey, revision: 1, content: { t: 'plain',
        v: { key: organizationKey, value: { setupSelection: projectSetupSelectionV1(acceptedSharedSetup),
          setupContent: { artifactId: originalId, ...revision } } } } }]);
      const manifestPath = join(rootPath, '.happier', 'project.json');
      await mkdir(join(rootPath, '.happier'));
      await writeFile(manifestPath, '{');
      const producer = createProjectDefinitionAction({ serverId: ref.serverId, machineId: ref.machineId,
        workingDirectory: rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } });
      const base = createCliActionDeps({ token, credentials: { token, encryption: null }, mode: 'plain', ctx: null,
        serverId: ref.serverId, sessionId: 'session-a', serverHttpBaseUrl: 'https://home-a.example.test', projectDefinitionAction: producer });
      const context = { surface: 'cli', authority: 'present_user', serverId: ref.serverId,
        actionCaller: { kind: 'host' } } as const;
      const result = await base.projectsSetupSet!({
        input: { projectRef, workspace, expectedRevision: 1, intent: { kind: 'detach' } }, context,
        executeCanonicalAction: async (actionId, input) => {
          if (actionId === 'projects.inspect') return { ok: true, result: await producer({ actionId, input, context }) };
          // The Home Artifact transport is the boundary. The CLI's checkout, inspection and row CAS stay real.
          if (actionId === 'artifact.get') {
            return { ok: true, result: { artifact: artifacts.get(ArtifactActionInputSchemasV1['artifact.get'].parse(input).artifactId) ?? null } };
          }
          if (actionId !== 'artifact.create') throw new Error(`Unexpected Artifact Action ${actionId}`);
          const create = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
          if (!('body' in create) || typeof create.body !== 'string') throw new Error('Expected setup detail bytes');
          const artifactId = 'detached-setup';
          artifacts.set(artifactId, artifact(artifactId, create.body));
          return { ok: true, result: { artifactId, revision } };
        },
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, revision: 2,
        compositionUnavailable: { code: 'invalid_manifest' }, effectiveDefinition: null });
      const stored = await readProjectAccountRows({ credentials: { token, encryption: null }, serverId: ref.serverId,
        selection: { key: organizationKey } });
      const detail = await readAcceptedProjectSetupV1({ ...stored.organizations[0]?.value,
        readArtifact: async id => artifacts.get(id) ?? null });
      expect(detail).toEqual({ kind: 'ready', setupOverrides });
      const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
      await printActionCliSuccessWarning(PROJECT_SETUP_SET_ACTION_ID_V1, result);
      expect(warning).toHaveBeenCalledWith(expect.stringMatching(/combined.*unavailable.*project file needs fixing/i));
      expect(await producer({ actionId: 'projects.manifest.update', context,
        input: { workspace, expectedBasis: { kind: 'absent' }, bytes: 'invalid replacement' },
      })).toMatchObject({ status: 'refused', code: 'invalid_manifest' });
      await expect(readFile(manifestPath, 'utf8')).resolves.toBe('{');
    });
  });

  it('selects the Sync controller from Account rows without accessing settings', async () => {
    accountRows([refRow(), refRow(refB), graphRow()]);
    const invoke = vi.fn().mockResolvedValue({ status: 'page', relationshipId: 'rel-ab', conflicts: [], totalCount: 0, nextCursor: null });
    const signal = new AbortController().signal;
    await expect(dependencies(invoke).workspaceSyncConflictsList!({ input: { controllerMachineId: ref.machineId, relationshipId: 'rel-ab', limit: 50 }, signal })).resolves.toMatchObject({ status: 'page' });
    expect(invoke).toHaveBeenCalledWith(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST, { relationshipId: 'rel-ab', limit: 50 }, { signal });
  });

  it('returns cancellation without accessing rows for a cancelled metadata intent', async () => {
    const boundary = accountRows([refRow()]);
    const controller = new AbortController();
    controller.abort();
    await expect(createActionExecutor(dependencies()).execute(ActionIdSchema.parse('projects.workspace.update'),
      { serverId: 'home-a', workspaceId: ref.id, label: 'Cancelled' },
      { surface: 'cli', bypassApprovals: true, signal: controller.signal }))
      .resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(boundary.get).not.toHaveBeenCalled();
    expect(boundary.post).not.toHaveBeenCalled();
  });
});
