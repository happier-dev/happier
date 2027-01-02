import axios from 'axios';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { z } from 'zod/v4-mini';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { writeConnectedAccountPurposeDefault } from '@happier-dev/protocol/account/settings/connected-services';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { GITHUB_SCM_HOSTING_PROVIDER_ID, githubHostingProviderAdapter, PLUGIN_MANIFEST as GITHUB_MANIFEST } from '@happier-dev/plugins-scm-github';
import { getGitlabSourceEntryAction, GITLAB_TRIAGE_ACTION_IDS, GITLAB_SCM_HOSTING_PROVIDER_ID, gitlabHostingProviderAdapter, PLUGIN_MANIFEST as GITLAB_MANIFEST } from '@happier-dev/plugins-scm-gitlab';
import { createStubGitlabTransport, GITLAB_TEST_ACCOUNT, gitlabTestConfiguredInstance } from '../../../../../packages/plugins/scm-gitlab/src/triage/testkit/gitlabTriage.test-support';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import tweetnacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectSessionStartCopyAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { prepareWorkspaceSyncRequestV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import type { MachineWorkspaceRefV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { retainRequesterWorkspaceSyncRows, retainSessionCopyDestinationRows } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { WorkspaceSyncSourceExecutionV1Schema, WorkspaceSyncSourceRoutingV1Schema, WorkspaceSyncSourceWriterTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import {
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol/machines/machineStoredContent';
import {
  OpenProjectInputV1Schema, OpenProjectResultV1Schema,
  type OpenProjectInputV1,
} from '@happier-dev/protocol/projects/openProjectV1';

import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import {
  createBareRemoteRepository,
  makeCloneTargetDescription,
  makeProviderRegistry,
  makeRequest,
  runGit,
} from '../../../../../packages/plugins/scm-git/src/operations/repositoryCloneOperations.test-support';
import {
  createScmHostingProviderRuntimeServicesForTest,
  runWithRealGitScmRuntime,
} from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { currentWorkspaceSource, runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createAccountInvocationContext } from '@/plugins/runtime/invocation/createAccountInvocationContext';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { resolveScmSelectionOutcome } from '@/scm/resolveScmSelection';
import { resolveWorkspaceReplicationSourceInputsWithScmWorkspace } from '@/scm/workspace/workspaceTransferResolution';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createExternalActionMachineRpcExecution, projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { WorkspaceSyncController } from '@/workspaces/sync/workspaceSyncController';
import { createWorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { createWorkspaceSyncMutagenAdapter } from '@/workspaces/sync/workspaceSyncMutagenAdapter';
import { deriveWorkspaceSyncRelationshipId } from '@/workspaces/sync/workspaceSyncRelationshipIdentity';
import { createWorkspaceRootOwnershipManager } from '@/workspaces/sync/workspaceSyncRootOwnership';
import { materializeLocalWorkspaceSyncSeed, resolveWorkspaceSyncSeedTransfer } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { createWorkspaceSyncTargetAuthority } from '@/workspaces/sync/workspaceSyncTargetAuthority';
import { createPlainProjectAccountRefRow, createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { resolveProjectSetupAcceptedWorkspace } from '@/workspaces/projectSetup/projectSetupAcceptedWorkspace';
import { reviewProjectSetupEffect } from '@/workspaces/projectSetup/projectSetupPreparation';
import { createProjectSetupSuccessStore } from '@/workspaces/projectSetup/projectSetupSuccess';
import { logger } from '@/ui/logger';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import type { ProjectRequesterSecretRuntime } from '@/workspaces/projectSetup/projectSetupRequesterInputs';

await import('@/scm/workspace/workspaceCheckoutOperations');
const { openProject } = await import('./openProject');

const temporaryRoots: string[] = [];

async function plainAccountRead(url: string) {
  if (url.endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1))
    return { status: 200, data: AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 0,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 }) };
  if (!url.includes('/v1/machines/'))
    return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
  const id = url.slice(url.lastIndexOf('/') + 1);
  return {
    status: 200,
    data: {
      machine: {
        id,
        active: true,
        installationId: 'installation',
        metadataVersion: 1,
        daemonStateVersion: 0,
        daemonState: null,
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        metadata: encodePlainMachineStoredContent({
          host: id,
          platform: 'linux',
          homeDir: '/home/user',
          happyCliVersion: 'test',
          happyHomeDir: '/home/user/.happier',
        }),
      },
    },
  };
}

describe('openProject with a subfolder the repository lacks', () => {
  beforeEach(async () => {
    await seedTestServerProfile({
      id: 'srv_test_home',
      homeId: 'srv_test_home',
      serverUrl: 'https://home.example',
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      temporaryRoots
        .splice(0)
        .map((root) => rm(root, { recursive: true, force: true })),
    );
  });


  it.each(['copied', 'wrong Machine at preflight', 'wrong Machine at prepare', 'refused with failing cleanup', 'source offline', 'unconfirmed transfer', 'encrypted requester on a friend’s receiving Machine'] as const)(
    'settles an admitted plain-folder Copy to a fresh path (%s)', async outcome => {
      const fixture = await realpath(await mkdtemp(join(tmpdir(), 'happier-remote-open-copy-')));
      temporaryRoots.push(fixture);
      const sourceRoot = join(fixture, 'source');
      const targetRoot = join(fixture, 'target');
      await mkdir(join(sourceRoot, 'secrets'), { recursive: true });
      await writeFile(join(sourceRoot, 'payload.txt'), 'visible bytes');
      await writeFile(join(sourceRoot, 'secrets', 'ignored.txt'), 'ignored fixture');
      const serverId = 'srv_test_home';
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`, encryption: null };
      const guestCopy = outcome === 'encrypted requester on a friend’s receiving Machine';
      const targetAccountId = guestCopy ? 'friend' : 'account';
      const targetCredentials = guestCopy
        ? { token: `header.${Buffer.from(JSON.stringify({ sub: targetAccountId })).toString('base64url')}.signature`, encryption: null }
        : credentials;
      const rows: ProjectAccountRowV1[] = [];
      const http = createProjectAccountRowsHttpBoundary(rows);
      vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
      // Home refuses every request once the Source has refused, so the new
      // Copy row's cleanup cannot settle.
      let homeRefuses = false;
      vi.spyOn(axios, 'post').mockImplementation(async (...args: Parameters<typeof http>) => {
        if (homeRefuses) throw Object.assign(new Error('Home refused the fixture request'), { response: { status: 403, data: {} } });
        return await http(...args);
      });
      const registry = createScmBackendRegistry([]);
      const accountRows = { credentials, serverId };
      const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
      const machineAdmission = (machineId: string, encrypted = guestCopy) => ({
        machineId, installationId: 'installation', actorAccountId: 'account',
        custodianAccountId: machineId === 'target' ? targetAccountId : 'account',
        role: 'manage' as const, encryptionMode: encrypted ? 'e2ee' as const : 'plain' as const,
      });
      const context = { signal: new AbortController().signal, callerAuthority: 'present_user' as const,
        machineAdmission: machineAdmission('source', false), verifyMachineAdmissionCurrent: async () => true };
      const runtime = { serverId, machineId: 'source', serverHttpBaseUrl: 'https://home.example',
        accountId: 'account', registry, readCredentials: async () => credentials };
      const attached = await openProject({ serverId, machineId: 'source', source: { kind: 'folder', path: sourceRoot },
        materialization: { kind: 'attach' } }, runtime, context);
      if (attached.kind !== 'opened') throw new Error(`Plain folder Attach did not open: ${attached.kind}`);
      const checkout = attached.workspace;
      const fields = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: ['secrets/**'], extraIncludePatterns: [] };
      const contentPolicy = { ...fields, policyDigest: computeWorkspaceSyncPolicyDigest(fields) };
      const request = OpenProjectInputV1Schema.parse({ serverId, machineId: 'target',
        source: { kind: 'workspace', workspaceId: checkout.workspaceId, checkout },
        materialization: { kind: 'sync', targetPath: targetRoot, workspaceAction: { kind: 'copy_once', contentPolicy } } });
      const operationId = 'admitted-fresh-copy';
      const envelope = { v: 1 as const, requestId: operationId,
        target: { kind: 'machine' as const, machineId: 'target' }, input: StrictJsonValueSchema.parse(request) };
      const admitted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-test-root', binding: {
        accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: guestCopy ? 'e2ee' : 'plain',
        serverIdentityId: serverId, actionId: 'projects.open', machineId: 'target', installationId: 'installation',
        custodianAccountId: targetAccountId, requestId: operationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        target: envelope.target, workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(operationId),
          sourceWorkspaceRefId: checkout.workspaceId, source: machineAdmission('source') },
      } });
      const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) });
      const projectedRows: { sent: { workspaceRefs: [] }; current: WorkspaceRefV1[] } = { sent: { workspaceRefs: [] }, current: [] };
      Object.defineProperty(admitted, 'requesterAccountProjection', { value: {
        accountId: 'account', serverId, accountEncryptionMode: guestCopy ? 'e2ee' : 'plain', projectAccountRowCipher: cipher,
        ...(guestCopy ? { projectRequestRows: projectedRows } : {}),
        resolveMachineContentEncryptionContext: () => ({ encryptionMode: 'plain' }), isCurrent: async () => true,
      } });
      const keyPair = tweetnacl.sign.keyPair();
      const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted, serverId,
        serverIdentityId: serverId, serverHttpBaseUrl: runtime.serverHttpBaseUrl, target: envelope.target,
        installationId: 'installation', privateKey: keyPair.secretKey, rootAdmitted: true, isCurrent: async () => true });
      if (!authorization) throw new Error('The admitted Copy HTTP projection was unavailable');
      if (guestCopy) {
        const prepared = await prepareWorkspaceSyncRequestV1({ actionId: 'projects.open', actionInput: request, requestId: operationId,
          device: { read: async () => ({ workspaceRefs: (await readProjectAccountRows({ ...accountRows, selection: { kinds: ['workspace-ref'] } })).workspaceRefs, relationships: [] }),
            write: async () => { throw new Error('Finite Copy settles through Project Open'); }, createId: () => 'target', nowMs: () => 1 } });
        retainRequesterWorkspaceSyncRows(authorization, prepared.rows);
      }
      const sourceRouting = WorkspaceSyncSourceRoutingV1Schema.parse({ v: 1, phase: 'prepare', operationId, accountServerId: serverId,
        sourceMachineId: 'source', sourceRootPath: sourceRoot, originalActionEnvelope: envelope,
        sourceContext: { machineAdmission: machineAdmission('source'), callerAuthority: 'present_user', workspaceWrites: 'allow' } });
      const method = `source:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
      const sourceExecution = WorkspaceSyncSourceExecutionV1Schema.parse({ method, requestId: 'admitted-source-call', params: request,
        externalActionExecution: createExternalActionMachineRpcExecution({ context: { externalActionExecutionAuthorization: admitted,
          externalActionTarget: envelope.target }, effectActionId: 'projects.open', installationId: 'installation',
          method, requestId: 'admitted-source-call', params: request, workspaceSyncSourceRouting: sourceRouting, privateKey: keyPair.secretKey }) });
      const targetContext = { ...context, machineAdmission: machineAdmission('target'), callerInputAuthorization: authorization,
        workspaceSyncSourceExecution: sourceExecution };
      const routingFor = (phase: 'preflight' | 'prepare' | 'release') => WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({
        v: 1, sourceWriter: { machineId: 'source', installationId: 'installation' }, source: sourceRouting,
        target: { v: 1, phase, operationId, accountServerId: serverId, targetMachineId: 'target', targetRootPath: targetRoot },
      });
      const existingTarget = { id: 'existing-target', serverId, machineId: 'target', rootPath: targetRoot, createdAtMs: 1 };
      if (outcome === 'wrong Machine at prepare') rows.push(createPlainProjectAccountRefRow(existingTarget));
      const readRows = () => readProjectAccountRows({ ...accountRows, selection: { kinds: ['workspace-ref', 'relationship-graph'] } });
      const initial = await readRows();
      expect(initial.workspaceRefs).toMatchObject([{ id: checkout.workspaceId },
        ...(outcome === 'wrong Machine at prepare' ? [existingTarget] : [])]);
      const wrongMachine = { id: 'other-checkout', serverId, machineId: 'other', rootPath: targetRoot, createdAtMs: 1 };
      const misplacedRefs = initial.workspaceRefs.filter(ref => ref.id !== existingTarget.id).concat(wrongMachine);
      let installed = guestCopy ? { ...initial, workspaceRefs: [] } : initial;
      const failingCleanup = outcome === 'refused with failing cleanup';
      let wrongPlacement = outcome === 'wrong Machine at preflight' || failingCleanup;
      const target = createWorkspaceSyncTargetAuthority({
        localServerId: serverId, localMachineId: 'target', localAccountId: targetAccountId,
        getProjectSnapshot: () => installed,
        refreshProjectSnapshot: async () => {
          const snapshot = await readRows();
          installed = wrongPlacement ? { ...snapshot, workspaceRefs: misplacedRefs } : snapshot;
          return installed;
        },
        callMachineRpc: async () => { throw new Error('Unexpected nested Machine RPC'); },
        bootstrap: { rootOwnershipManager, materializationDirectory: join(fixture, 'materialization') },
      });
      onTestFinished(() => target.releaseAllRetainedBootstraps());
      const sync = new WorkspaceSyncController({ localServerId: serverId, localMachineId: 'target', rootOwnershipManager,
        resolveWorkspaceRef: async () => null,
        adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef: async () => null,
          send: async () => { throw new Error('A remote finite Copy must not start local Mutagen'); } }),
        lifecycle: { start: async () => undefined, stop: async () => undefined } });
      onTestFinished(() => sync.shutdown());
      let qualifiedId: string | undefined;
      let publishedBeforeDispatch = false;
      const adapter = createWorkspaceSyncHandoffAdapter({ sync, bootstrap: async () => {
        throw new Error('Remote Project Open must bootstrap on the Source route');
      } });
      const opened = await openProject(request, { ...runtime, machineId: 'target',
        accountId: targetAccountId, readCredentials: async () => targetCredentials, readAgentIsolation: () => ({ enabled: false }),
        workspaceSyncAdapter: adapter,
        callWorkspaceSource: async ({ machineId, operationId: sentOperation, request: sentRequest, copyTarget }) => {
          expect(machineId).toBe('source');
          expect(sentOperation).toBe(operationId);
          publishedBeforeDispatch = (guestCopy ? projectedRows.current : (await readRows()).workspaceRefs).some(ref =>
            ref.machineId === 'target' && ref.rootPath === targetRoot);
          if (outcome === 'source offline') {
            throw createRpcCallError({ error: 'RPC target unavailable', errorCode: 'target_unavailable', effectAttempted: false,
              machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
          }
          if (outcome === 'unconfirmed transfer') {
            return { kind: 'outcomeUnknown', failureCause: { phase: 'projects.open', errorClass: 'Error',
              errorCode: 'machine_carrier_unavailable', httpStatus: null } };
          }
          const callbackContext = { ...targetContext, ...(copyTarget ? { projectOpenCopyTarget: copyTarget } : {}) };
          try {
            const preflight = await target.preflightHandoffTargetReplacementHere({ v: 1, serverId,
              machineId: 'target', operationId, targetPath: targetRoot, destinationIntent: 'materialize_from_source_workspace',
            }, context.signal, { ...callbackContext, workspaceSyncSourceWriterTargetRouting: routingFor('preflight') });
            qualifiedId = preflight.targetWorkspace?.id;
            if (!qualifiedId) throw new Error('The target preflight did not qualify a row');
            if (outcome === 'wrong Machine at prepare') {
              wrongPlacement = true;
              installed = { ...installed, workspaceRefs: misplacedRefs };
            }
            await target.prepareBootstrapHere({ v: 1, bootstrapOperationId: operationId, targetWorkspaceRefId: qualifiedId,
              endpointRole: 'beta', policyDigest: contentPolicy.policyDigest, createIfMissing: true, seedRequestKey: 'a'.repeat(64),
              targetBootstrap: 'materialize_from_source_workspace',
              owner: { kind: 'copy_once', operation: { v: 1, operationId, controllerMachineId: 'source',
                alphaWorkspaceRefId: checkout.workspaceId, betaWorkspaceRefId: qualifiedId, contentPolicy } },
            }, context.signal, { ...callbackContext, workspaceSyncSourceWriterTargetRouting: routingFor('prepare') });
            // The Source's external transfer process is the boundary in this
            // fixture. Use production plain-folder selection and write the
            // selected bytes into the bootstrapped root without replacing it.
            const sent = sentRequest.materialization;
            if (sent.kind !== 'sync' || sent.workspaceAction.kind !== 'copy_once') throw new Error('Unexpected Source operation');
            const { entries } = await resolveWorkspaceReplicationSourceInputsWithScmWorkspace({
              sourcePath: sourceRoot, workspaceTransfer: resolveWorkspaceSyncSeedTransfer(sent.workspaceAction.contentPolicy), registry,
            });
            for (const entry of entries) {
              const destination = join(targetRoot, entry.relativePath);
              await mkdir(dirname(destination), { recursive: true });
              await copyFile(entry.sourcePath, destination);
            }
            await target.releaseBootstrapHere({ v: 1, bootstrapOperationId: operationId,
              targetWorkspaceRefId: qualifiedId, reason: 'copy_committed',
            }, context.signal, { ...context, workspaceSyncSourceWriterTargetRouting: routingFor('release') });
            return { kind: 'materialized' };
          } catch (error) {
            // This is a finite Source RPC boundary. Carry the actual receiver
            // cause the same way the Source's wire settlement does.
            if (!(error instanceof Error) || !('code' in error)) throw error;
            homeRefuses = failingCleanup;
            return { kind: 'refused', code: error.code, ...('failureCause' in error ? { failureCause: error.failureCause } : {}) };
          }
        },
      }, targetContext);
      homeRefuses = false;
      const final = await readRows();
      if (guestCopy) {
        expect(opened).toMatchObject({ kind: 'opened', workspace: { workspaceId: qualifiedId, machineId: 'target', rootPath: targetRoot },
          accountRows: [{ id: qualifiedId, machineId: 'target', projectKey: checkout.workspaceId }] });
        expect(await readFile(join(targetRoot, 'payload.txt'), 'utf8')).toBe('visible bytes');
        expect(final.workspaceRefs).toEqual(initial.workspaceRefs);
        // The receiving side saves its own folder and never the requester's parent Project.
        expect(projectedRows.current.map(ref => ref.id)).toEqual([qualifiedId]);
      } else if (outcome === 'copied') {
        expect(opened).toMatchObject({ kind: 'opened', workspace: { workspaceId: qualifiedId, machineId: 'target', rootPath: targetRoot } });
        expect(await readFile(join(targetRoot, 'payload.txt'), 'utf8')).toBe('visible bytes');
        await expect(access(join(targetRoot, 'secrets', 'ignored.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
        // Without a Git remote only the copy's source says which Project the copied folder belongs to.
        expect(final.workspaceRefs).toMatchObject([{ id: checkout.workspaceId, projectKey: checkout.workspaceId },
          { id: qualifiedId, machineId: 'target', projectKey: checkout.workspaceId }]);
        const otherRoot = join(fixture, 'other');
        await mkdir(otherRoot);
        const other = await openProject({ serverId, machineId: 'target', source: { kind: 'folder', path: otherRoot },
          materialization: { kind: 'attach' } }, { ...runtime, machineId: 'target' }, { ...context, machineAdmission: machineAdmission('target') });
        if (other.kind !== 'opened') throw new Error(`Ordinary folder did not open: ${other.kind}`);
        expect(other.workspace.workspaceId).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4})-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
        expect((await readRows()).workspaceRefs.find(ref => ref.rootPath === otherRoot))
          .toMatchObject({ id: other.workspace.workspaceId, projectKey: other.workspace.workspaceId });
      } else if (outcome === 'source offline') {
        expect(opened).toMatchObject({ kind: 'refused', code: 'target_unavailable', effectAttempted: false,
          unavailableMachine: { machineId: 'source', diagnostic: { reason: 'machine_offline' } } });
        expect(final.workspaceRefs).toMatchObject(initial.workspaceRefs);
        await expect(access(targetRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      } else if (outcome === 'unconfirmed transfer') {
        expect(OpenProjectResultV1Schema.parse(opened)).toMatchObject({ kind: 'outcomeUnknown',
          failureCause: { phase: 'projects.open', errorCode: 'machine_carrier_unavailable' } });
        expect(final.workspaceRefs).toContainEqual(expect.objectContaining({ machineId: 'target', rootPath: targetRoot }));
      } else {
        // The Source's typed refusal survives a cleanup that cannot settle.
        expect(opened).toMatchObject({ kind: 'refused', code: 'workspace_sync_child_unavailable', failureCause: {
          phase: outcome === 'wrong Machine at prepare' ? 'workspace_sync.target.prepare.qualification' : 'workspace_sync.target.preflight.qualification',
          errorCode: 'workspace_sync_child_unavailable',
        } });
        if (!failingCleanup) expect(final.workspaceRefs).toMatchObject(initial.workspaceRefs);
        await expect(access(targetRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      expect(publishedBeforeDispatch).toBe(true);
    });

  /** A guest's Session start that brings a folder from the guest's own computer to a shared one. */
  async function sessionCopyFixture(restricted: boolean) {
    const fixture = await realpath(await mkdtemp(join(tmpdir(), 'happier-session-copy-')));
    temporaryRoots.push(fixture);
    const [sourceRoot, targetRoot] = [join(fixture, 'source'), join(fixture, 'target')];
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'payload.txt'), 'guest bytes');
    const serverId = 'srv_test_home';
    const requestId = 'guest-start';
    const executionTarget = { serverId, machineId: 'target' };
    const spawnInput = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey: requestId, executionTarget,
      directory: { kind: 'managed' }, permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'copy_once' },
        projectFilesSource: { target: { serverId, machineId: 'source' }, directory: sourceRoot } } }));
    const scope = readSessionStartCopySourceV1(spawnInput, requestId);
    if (!scope) throw new Error('Expected the chosen folder');
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target: { kind: 'machine', machineId: 'target' }, input: spawnInput,
      workspaceSyncAdmission: projectSessionStartCopyAdmissionInputV1('session.spawn_new', spawnInput, requestId) });
    const admission = (machineId: string) => ({ machineId, installationId: `${machineId}-installation`, actorAccountId: 'guest',
      custodianAccountId: machineId === 'target' ? 'owner' : 'guest', role: machineId === 'target' ? 'use' as const : 'manage' as const, encryptionMode: 'plain' as const });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
      accountId: 'guest', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId: serverId,
      actionId: 'session.spawn_new', machineId: 'target', installationId: 'target-installation', custodianAccountId: 'owner', requestId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target,
      ...(restricted ? { restrictedTarget: true } : {}), workspaceSyncAdmission: {
        relationshipId: deriveWorkspaceSyncRelationshipId(requestId), sourceWorkspaceRefId: scope.source.workspaceId, source: admission('source') },
    } });
    retainSessionCopyDestinationRows(authorization, scope.source);
    const request = OpenProjectInputV1Schema.parse({ ...executionTarget,
      source: { kind: 'workspace', workspaceId: scope.source.workspaceId, checkout: scope.source },
      materialization: { kind: 'sync', targetPath: targetRoot, workspaceAction: { kind: 'copy_once', contentPolicy: scope.contentPolicy } } });
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary([]));
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    const ownerRows = await readProjectAccountRows({ serverId, selection: { kinds: ['workspace-ref', 'relationship-graph'] },
      credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null } });
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const target = createWorkspaceSyncTargetAuthority({ localServerId: serverId, localMachineId: 'target', localAccountId: 'owner',
      getProjectSnapshot: () => ownerRows, refreshProjectSnapshot: async () => ownerRows,
      callMachineRpc: async () => { throw new Error('Unexpected nested Machine RPC'); },
      bootstrap: { rootOwnershipManager, materializationDirectory: join(fixture, 'materialization'),
        // The transfer process is the boundary here; its bytes go through the real folder replacement.
        materializeRemoteSeed: async ({ operationId, canonicalRoot, materializationReceiptPath, targetFence }) =>
          await materializeLocalWorkspaceSyncSeed({ operationId, activeServerDir: fixture, sourcePath: sourceRoot, targetPath: canonicalRoot,
            materializationReceiptPath, targetFence, workspaceTransfer: { includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: [] },
            registry: createScmBackendRegistry([]) }) } });
    onTestFinished(() => target.releaseAllRetainedBootstraps());
    const context = { signal: new AbortController().signal, callerAuthority: 'present_user' as const, machineAdmission: admission('target'),
      verifyMachineAdmissionCurrent: async () => true, callerInputAuthorization: authorization, originalActionEnvelope: envelope, sessionCopyScope: scope };
    const sourceRouting = WorkspaceSyncSourceRoutingV1Schema.parse({ v: 1, phase: 'prepare', operationId: requestId, accountServerId: serverId,
      sourceMachineId: 'source', sourceRootPath: sourceRoot, originalActionEnvelope: envelope,
      sourceContext: { machineAdmission: admission('source'), callerAuthority: 'present_user', workspaceWrites: 'allow' } });
    const routing = (phase: 'preflight' | 'prepare' | 'release') => WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1, source: sourceRouting,
      sourceWriter: { machineId: 'source', installationId: 'source-installation' },
      target: { v: 1, phase, operationId: requestId, accountServerId: serverId, targetMachineId: 'target', targetRootPath: targetRoot } });
    const method = `source:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
    const workspaceSyncSourceExecution = WorkspaceSyncSourceExecutionV1Schema.parse({ method, requestId: 'copy-call', params: request,
      externalActionExecution: createExternalActionMachineRpcExecution({ context: { externalActionExecutionAuthorization: authorization,
        externalActionTarget: envelope.target }, effectActionId: 'session.spawn_new', installationId: 'target-installation', method,
        requestId: 'copy-call', params: request, workspaceSyncSourceRouting: sourceRouting, privateKey: tweetnacl.sign.keyPair().secretKey }) });
    /** What the shared computer hands its target owner for one call from the guest's computer. */
    const called = (copyTarget: MachineWorkspaceRefV1, phase: 'preflight' | 'prepare') => ({ ...context, workspaceSyncSourceExecution,
      projectOpenCopyTarget: copyTarget, workspaceSyncSourceWriterTargetRouting: routing(phase) });
    const preflight = (copyTarget: MachineWorkspaceRefV1) => target.preflightHandoffTargetReplacementHere({ v: 1, serverId, machineId: 'target',
      operationId: requestId, targetPath: targetRoot, destinationIntent: 'materialize_from_source_workspace' }, context.signal, called(copyTarget, 'preflight'));
    return { sourceRoot, targetRoot, serverId, requestId, scope, request, context, target, rootOwnershipManager, routing, admission, called, preflight };
  }

  it('tells the guest\'s computer which folder the Session start chose', async () => {
    const copy = await sessionCopyFixture(true);
    const chosen = { id: 'chosen', serverId: copy.serverId, machineId: 'target', rootPath: copy.targetRoot, createdAtMs: 1 };
    expect((await copy.preflight(chosen)).targetWorkspace).toEqual(chosen);
  });

  it.each(['Full', 'Full with one shared Agent user', 'Restricted without a ready user'] as const)('puts a guest Session\'s copied folder where that Session runs (%s)', async shared => {
    const { targetRoot, serverId, requestId, scope, request, context, target, rootOwnershipManager, routing, admission, called,
      preflight } = await sessionCopyFixture(shared === 'Restricted without a ready user');
    const sync = new WorkspaceSyncController({ localServerId: serverId, localMachineId: 'target', rootOwnershipManager,
      resolveWorkspaceRef: async () => null, adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef: async () => null,
        send: async () => { throw new Error('A remote finite Copy must not start local Mutagen'); } }),
      lifecycle: { start: async () => undefined, stop: async () => undefined } });
    onTestFinished(() => sync.shutdown());
    const asked: string[] = [];
    const opened = await openProject(request, { serverId, machineId: 'target', serverHttpBaseUrl: 'https://home.example', accountId: 'owner',
      registry: createScmBackendRegistry([]), readCredentials: async () => null,
      readAgentIsolation: () => ({ enabled: shared !== 'Full' }),
      workspaceSyncAdapter: createWorkspaceSyncHandoffAdapter({ sync, bootstrap: async () => { throw new Error('The guest\'s computer prepares this copy'); } }),
      callWorkspaceSource: async ({ operationId, copyTarget }) => {
        asked.push(operationId);
        if (!copyTarget) throw new Error('The start did not name its folder');
        expect((await preflight(copyTarget)).targetWorkspace).toEqual(copyTarget);
        await target.prepareBootstrapHere({ v: 1, bootstrapOperationId: operationId, targetWorkspaceRefId: copyTarget.id, endpointRole: 'beta',
          policyDigest: scope.contentPolicy.policyDigest, createIfMissing: true, seedRequestKey: 'a'.repeat(64), targetBootstrap: 'materialize_from_source_workspace',
          owner: { kind: 'copy_once', operation: { v: 1, operationId, controllerMachineId: 'source', alphaWorkspaceRefId: scope.source.workspaceId,
            betaWorkspaceRefId: copyTarget.id, contentPolicy: scope.contentPolicy } } }, context.signal,
          called(copyTarget, 'prepare'));
        await target.releaseBootstrapHere({ v: 1, bootstrapOperationId: operationId, targetWorkspaceRefId: copyTarget.id, reason: 'copy_committed' },
          context.signal, { signal: context.signal, callerAuthority: 'present_user', machineAdmission: admission('source'),
            verifyMachineAdmissionCurrent: async () => true, workspaceSyncSourceWriterTargetRouting: routing('release') });
        return { kind: 'materialized' };
      } }, context);
    if (shared === 'Full') {
      expect(opened, JSON.stringify(opened)).toMatchObject({ kind: 'opened', directory: targetRoot });
      expect(await readFile(join(targetRoot, 'payload.txt'), 'utf8')).toBe('guest bytes');
      expect(asked).toEqual([requestId]);
    } else {
      expect(opened, JSON.stringify(opened)).toMatchObject({ kind: 'refused', code: 'agent_isolation_unavailable', effectAttempted: false });
      expect(asked).toEqual([]);
      await expect(access(targetRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('returns copied and refused paths to the Agent calling Project Open while preserving the previous strict reader', async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'happier-open-worktree-summary-')));
    temporaryRoots.push(directory);
    runGit(directory, ['init', '-b', 'main']);
    runGit(directory, ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'source']);
    await writeFile(join(directory, '.git/info/exclude'), '.env.local\n.worktreeinclude\n');
    await writeFile(join(directory, '.env.local'), 'APP_MODE=fixture\n');
    await writeFile(join(directory, '.worktreeinclude'), '.env.local\n../outside.cfg\n');
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(makeProviderRegistry(makeCloneTargetDescription(directory))),
    })]);
    const rows: ProjectAccountRowV1[] = [];
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const request = (displayName: string): OpenProjectInputV1 => ({
      serverId: 'srv_test_home', machineId: 'machine', source: { kind: 'folder', path: directory },
      materialization: { kind: 'worktree', checkout: { kind: 'git_worktree', displayName, baseRef: 'main', branchMode: 'new' } },
    });
    // The Machine transport is in-process here. It supplies the fixture's admitted Machine context.
    const executor = createActionExecutor({
      projectsOpen: (input, context) => runWithRealGitScmRuntime(() => openProject(input, {
        serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'account',
        registry, readCredentials: async () => ({ token, encryption: null }),
      }, {
        signal: context.signal ?? new AbortController().signal, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      })),
    });
    const legacy = await executor.execute('projects.open', request('legacy-reader'), {
      surface: 'ui', authority: 'present_user', presentUserConfirmation: { actionId: 'projects.open' },
    });
    const bridge = createActionToolExecutorBridge({ executor, surface: 'agent', actionsSettings: {
      v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.open': ['agent'] },
    } });
    const current = await bridge.executeActionByToolName('action_execute', {
      actionId: 'projects.open', input: { ...request('current-reader'), includeWorktreeSummary: true },
    }, 'source-session');
    expect(current).toMatchObject({ ok: true, result: { kind: 'opened', worktreeInclude: {
      copiedPaths: ['.env.local'], skippedPaths: [], refusedPaths: [{ path: '../outside.cfg', reason: 'path_traversal' }],
    } } });
    if (!legacy.ok || !current.ok) throw new Error('Expected successful Project Open Action results');
    const opened = OpenProjectResultV1Schema.parse(current.result);
    if (opened.kind !== 'opened') throw new Error('Expected a worktree');
    await expect(readFile(join(opened.directory, '.env.local'), 'utf8')).resolves.toBe('APP_MODE=fixture\n');
    // Before the opt-in, the opened branch had this same strict shape without the summary.
    const { worktreeInclude: _summary, ...legacyShape } = OpenProjectResultV1Schema.def.options[0].shape;
    const legacyReader = z.strictObject(legacyShape);
    expect(legacyReader.parse(legacy.result)).toMatchObject({ kind: 'opened' });
    expect(legacyReader.safeParse(current.result).success).toBe(false);
  });

  it.each(['named', 'detached', 'no-remote', 'credentialed'] as const)('projects credential-free clone facts from the admitted source folder: %s', async state => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-open-clone-source-'));
    temporaryRoots.push(directory);
    runGit(directory, ['init', '-b', 'feature/source']);
    runGit(directory, ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'source']);
    if (state !== 'no-remote') runGit(directory, ['remote', 'add', 'origin', state === 'credentialed' ? 'https://x-access-token:secret@github.com/owner/source.git' : 'https://github.com/owner/source.git']);
    if (state === 'detached') runGit(directory, ['checkout', '--detach']);
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(makeProviderRegistry(makeCloneTargetDescription(directory))),
    })]);
    const rows: ProjectAccountRowV1[] = [];
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const result = await runWithRealGitScmRuntime(() => openProject({
      serverId: 'srv_test_home', machineId: 'machine', source: { kind: 'folder', path: directory },
      materialization: { kind: 'attach' }, cloneSource: true,
    }, { serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'account',
      registry, readCredentials: async () => ({ token, encryption: null }) }, {
      signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true,
    }));
    expect(result).toMatchObject({ kind: 'opened', cloneSource: {
      source: state === 'no-remote' || state === 'credentialed' ? null : { repository: { nameWithOwner: 'owner/source' }, protocol: 'https' },
      branch: state === 'detached' ? null : 'feature/source',
    } });
    if (state === 'named') expect(result).toMatchObject({ facts: { repositoryIdentity: {
      kind: 'github', deployment: 'https://github.com', repository: 'owner/source',
    } } });
    expect(JSON.stringify(result)).not.toContain('secret');
    OpenProjectResultV1Schema.parse(result);
  });

  it('identifies a self-managed GitLab MR checkout only after the hosting sign-in is selected and the Project reopens', async () => {
    const deployment = 'https://gitlab.example.test:39763';
    const repository = 'qa/fixture';
    const source = gitlabTestConfiguredInstance({ localInstanceKey: deployment });
    const transport = createStubGitlabTransport({ origin: deployment, respond: request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/user')) return { status: 200, body: { id: 8, username: 'viewer' } };
      if (path.endsWith('/pipelines')) return { status: 200, body: [] };
      if (path.endsWith('/projects/3/merge_requests/7')) return { status: 200, body: {
        id: 22, iid: 7, project_id: 3, title: 'Review the registered checkout', state: 'opened',
        web_url: `${deployment}/${repository}/-/merge_requests/7`, references: { full: `${repository}!7` },
        source_branch: 'fix-login-padding', target_branch: 'main', author: { id: 8, username: 'viewer' },
      } };
      return undefined;
    } });
    const accountContext = createAccountInvocationContext({
      ...transport.context,
      invokedAtMs: 1,
      services: {
        ...createUnavailablePluginServices(),
        connectedAccounts: transport.context.services.connectedAccounts,
        http: transport.context.services.http,
      },
    });
    const entry = await getGitlabSourceEntryAction({ v: 1, instance: source, localRef: {
      kindId: 'merge-request', collisionScope: `gitlab:${Buffer.from(deployment).toString('base64url')}:3`, entryId: '7',
    } }, accountContext);
    expect(entry).toMatchObject({ kind: 'present', repository: { kind: 'gitlab', deployment, repository } });
    if (entry.kind !== 'present' || !entry.repository) throw new Error('GitLab MR lacks its repository identity');

    const discoveryAccount = GITLAB_TEST_ACCOUNT;
    const hostingAccount = { ...discoveryAccount, accountId: 'repository-hosting-account' };
    let persistedBindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [{
      purpose: { consumer: { pluginId: discoveryAccount.service.pluginId, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
        purpose: source.binding.purpose },
      target: { kind: 'account', account: discoveryAccount },
    }] };
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => persistedBindings,
        update: async () => { throw new Error('Opening a checkout cannot change its sign-in selection'); },
        subscribe: () => ({ dispose() {} }) },
      selectTarget: async () => { throw new Error('Opening a checkout cannot select credentials'); },
      resolveTarget: async target => target.kind === 'account' ? { displayName: 'Connected GitLab', account: target.account } : null,
      materializeAccount: async () => { throw new Error('Opening an existing checkout cannot materialize credentials'); },
      assertTargetAccountMaterializable: async () => undefined,
      projectTargetAccounts: async ({ target }) => {
        if (target.kind !== 'account' || target.account.accountId !== hostingAccount.accountId) {
          throw new Error('Checkout inspection requested metadata through the wrong sign-in');
        }
        return {
          status: 'complete', accounts: [{ account: target.account, displayName: 'Connected GitLab', state: 'connected',
            connectedAccountOrigins: [deployment], connectedAccountBases: [deployment] }],
        };
      },
    });
    const providers = [
      { manifest: PluginManifestV2Schema.parse(GITHUB_MANIFEST), id: GITHUB_SCM_HOSTING_PROVIDER_ID, routing: githubHostingProviderAdapter },
      { manifest: PluginManifestV2Schema.parse(GITLAB_MANIFEST), id: GITLAB_SCM_HOSTING_PROVIDER_ID, routing: gitlabHostingProviderAdapter },
    ].map(provider => {
      const definition = provider.manifest.contributes.scmHostingProviders?.[0];
      if (!definition) throw new Error('Checkout placement requires the declared hosting provider');
      return { ...provider, definition };
    });
    const hostingProviderRuntimeServices = createHostScmHostingProviderRuntimeServices({
      contributes: {
        scmHostingProviders: providers.map(({ manifest, definition }) => ({
          pluginId: manifest.id, id: definition.id, provenance: 'external' as const, source: { kind: 'path' as const }, definition,
        })),
        connectedAccountDescriptors: providers.flatMap(({ manifest }) => (manifest.contributes.connectedAccountDescriptors ?? []).map(definition => ({
          pluginId: manifest.id, provenance: 'external' as const, source: { kind: 'path' as const }, definition,
        }))),
      },
      scmHostingProvidersById: new Map(providers.map(({ manifest, definition, id, routing }) => [id, { pluginId: manifest.id,
        occurrenceId: 'checkout-placement-fixture', registration: {
          id: definition.id, adapter: { routing },
        } }])),
      resolveConnectedAccountPurposeBindingOwner: () => owner,
    });
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime, registration, hostingProviderRuntimeServices,
    })]);
    const serverId = 'srv_test_home';
    const machineId = 'machine';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`, encryption: null };
    const rows: ProjectAccountRowV1[] = [];
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
    const runtime = { serverId, serverHttpBaseUrl: 'https://home.example', machineId, accountId: 'account',
      registry, readCredentials: async () => credentials };
    const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId,
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true };
    const checkouts = [
      { remote: 'https://github.com/qa/fixture.git',
        repositoryIdentity: { kind: 'github', deployment: 'https://github.com', repository } },
      { remote: `${deployment}/${repository}.git`, repositoryIdentity: entry.repository },
    ];
    const expected = [];
    for (const checkout of checkouts) {
      const rootPath = await realpath(await mkdtemp(join(tmpdir(), 'happier-project-mr-placement-')));
      temporaryRoots.push(rootPath);
      runGit(rootPath, ['init', '-b', 'fix-login-padding']);
      runGit(rootPath, ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'fixture']);
      runGit(rootPath, ['remote', 'add', 'origin', checkout.remote]);
      const opened = await runWithRealGitScmRuntime(() => openProject({ serverId, machineId,
        source: { kind: 'folder', path: rootPath }, materialization: { kind: 'attach' },
      }, runtime, context));
      expect(opened).toMatchObject({ kind: 'opened', directory: rootPath });
      expected.push({ rootPath, machineId, repositoryIdentity: checkout.repositoryIdentity });
    }
    const readWorkspaceRefs = () => runWithServerHttpBaseUrl(runtime.serverHttpBaseUrl, () =>
      readProjectAccountRows({ serverId, credentials, selection: { kinds: ['workspace-ref'], serverId } }));
    const reopened = await readWorkspaceRefs();
    const github = expected[0]!;
    expect(reopened.workspaceRefs).toContainEqual(expect.objectContaining(github));
    const gitlab = expected[1]!;
    const readGitlab = (refs: typeof reopened.workspaceRefs) =>
      refs.find(ref => ref.rootPath === gitlab.rootPath && ref.machineId === machineId);
    const before = readGitlab(reopened.workspaceRefs);
    expect(before).toBeDefined();
    expect(before?.repositoryIdentity).toBeUndefined();

    const provider = providers.find(candidate => candidate.id === GITLAB_SCM_HOSTING_PROVIDER_ID);
    if (!provider?.definition.authService) throw new Error('GitLab has no repository hosting sign-in');
    const { purpose, serviceRefs: [service] } = resolveScmHostingConnectedAccountPurposeV1({ pluginId: provider.manifest.id,
      localId: provider.definition.id }, provider.definition.authService);
    async function readStatus(rootPath: string) {
      return await runWithRealGitScmRuntime(async () => {
        const selection = await resolveScmSelectionOutcome({ workingDirectory: rootPath, cwd: rootPath, registry });
        if (selection.kind !== 'selected') throw new Error('Registered Git checkout was not selected');
        const status = await selection.selection.backend.statusSnapshot({
          context: selection.context, request: { cwd: rootPath, includeWorktreeStatus: false },
        });
        expect(status.success).toBe(true);
        return status.snapshot;
      });
    }
    const beforeStatus = await readStatus(gitlab.rootPath);
    expect(beforeStatus).toMatchObject({ repo: { isRepo: true, rootPath: gitlab.rootPath }, hostingProvider: null });
    expect(await readStatus(github.rootPath)).toMatchObject({ hostingProvider: { kind: 'github' } });
    expect(beforeStatus).toMatchObject({ repositoryIdentificationFailures: expect.arrayContaining([{
      code: 'plugin_host_access_resource_not_selected', providerKind: 'gitlab', hostingSignIn: { service, purpose },
    }]) });

    persistedBindings = writeConnectedAccountPurposeDefault({ purposeBindings: persistedBindings,
      purpose, target: { kind: 'account', account: hostingAccount },
    }).connectedAccountPurposeBindingsV1;
    const reopenedProject = await runWithRealGitScmRuntime(() => openProject({ serverId, machineId,
      source: { kind: 'folder', path: gitlab.rootPath }, materialization: { kind: 'attach' },
    }, runtime, context));
    expect(reopenedProject).toMatchObject({ kind: 'opened', directory: gitlab.rootPath });
    const after = await readWorkspaceRefs();
    expect(readGitlab(after.workspaceRefs)?.repositoryIdentity).toEqual(entry.repository);
    const afterStatus = await readStatus(gitlab.rootPath);
    expect(afterStatus).toMatchObject({ hostingProvider: { kind: 'gitlab', baseUrl: deployment, nameWithOwner: repository } });
    expect(afterStatus).not.toHaveProperty('repositoryIdentificationFailures');
    expect(after.workspaceRefs).toContainEqual(expect.objectContaining(github));
  });

  it.each([
    { kind: 'valid', manifest: '{"version":1}', setup: 'notRequired' },
    { kind: 'invalid', manifest: '{', setup: 'failed' },
  ])('reads the $kind setup manifest once during passive Open', async ({ kind, manifest, setup }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-open-setup-'));
    temporaryRoots.push(directory);
    await mkdir(join(directory, '.happier'));
    await writeFile(join(directory, '.happier/project.json'), manifest);
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary([]));
    const warning = vi.spyOn(logger, 'warnLocalFile');
    const source = currentWorkspaceSource();
    const manifestReads: string[] = [];
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const result = await runWithWorkspaceSource({ ...source, readFile: path => {
      if (path.endsWith(join('.happier', 'project.json'))) manifestReads.push(path);
      return source.readFile(path);
    } }, () => runWithRealGitScmRuntime(() => openProject({
      serverId: 'srv_test_home', machineId: 'machine', source: { kind: 'folder', path: directory },
      materialization: { kind: 'attach' },
    }, { serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine',
      accountId: 'account', readCredentials: async () => ({ token, encryption: null }),
    }, { signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true,
    })));
    expect(result).toMatchObject({ kind: 'opened', setup });
    expect.soft(manifestReads).toHaveLength(1);
    if (kind === 'invalid') {
      expect(warning).toHaveBeenCalledWith('[Project Open] Passive setup failed', {
        kind: 'refused', code: 'invalid_manifest',
      });
    }
  });

  it('opens the requested folder and retains its own workspace identity', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-open-plain-folder-')));
    temporaryRoots.push(root);
    const directory = join(root, 'notes');
    await mkdir(directory);
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(makeProviderRegistry(makeCloneTargetDescription(directory))),
    })]);
    const rows = createProjectAccountRowsHttpBoundary([]);
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => url.includes('trust')
      ? { status: 200, data: { status: 'absent' } } : rows(url, body));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const invoke = async (path: string) => OpenProjectResultV1Schema.parse(await runWithRealGitScmRuntime(() => openProject(
      OpenProjectInputV1Schema.parse({ serverId: 'srv_test_home', machineId: 'machine',
        source: { kind: 'folder', path }, materialization: { kind: 'attach' },
      }), { serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'account',
      registry, readCredentials: async () => ({ token, encryption: null }),
    }, { signal: new AbortController().signal, callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'account',
      custodianAccountId: 'account', machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: async () => true })));
    expect(await invoke(directory)).toMatchObject({ kind: 'opened', directory, noRepository: true });
    runGit(directory, ['init', '-b', 'main']);
    const repository = await invoke(directory);
    if (repository.kind !== 'opened') throw new Error(JSON.stringify(repository));
    expect(repository).not.toHaveProperty('noRepository');

    // Win32 treats trailing spaces in ordinary folder names as aliases.
    if (process.platform !== 'win32') {
      const spacedDirectory = join(root, 'notes ');
      await mkdir(spacedDirectory);
      const spaced = await invoke(spacedDirectory);
      if (spaced.kind !== 'opened') throw new Error(JSON.stringify(spaced));
      expect(spaced).toMatchObject({ directory: spacedDirectory, workspace: { rootPath: spacedDirectory }, noRepository: true });
      expect(spaced.workspace.workspaceId).not.toBe(repository.workspace.workspaceId);
      expect(await invoke(spacedDirectory)).toMatchObject({ workspace: spaced.workspace });
      expect(await invoke(directory)).toMatchObject({ workspace: repository.workspace });
    }
  });

  it('refuses an encrypted guest whose folders didn\'t come with the request before it clones anything', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-open-guest-'));
    temporaryRoots.push(root);
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('No work may start'));
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const person = { accountId: 'guest', serverId: 'srv_test_home', accountEncryptionMode: 'e2ee' as const, isCurrent: async () => true };
    const authorization = { ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: {
      accountId: 'guest', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', serverIdentityId: 'srv_test_home',
      actionId: 'projects.open', machineId: 'machine', installationId: 'installation', custodianAccountId: 'account', requestId: 'guest-open',
      requestEnvelopeDigest: 'a'.repeat(43), target } }),
    requesterAccountProjection: { ...person, projectRequestRows: null, readArtifact: async () => null,
      projectAccountRowCipher: { open: () => { throw new Error('closed on this computer'); } } },
    requesterHttpProjection: { ...person, serverIdentityId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example',
      createRequestHeaders: async () => ({}) } };
    const opened = await openProject({ serverId: 'srv_test_home', machineId: 'machine',
      source: { kind: 'repository', selector: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'team/app' }, protocol: 'https' } },
      materialization: { kind: 'clone', destinationParentPath: root, destinationDirectoryName: 'app' } },
    { serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'account',
      registry: createScmBackendRegistry([]), readCredentials: async () => { throw new Error('Never the owner\'s sign-in'); } },
    { signal: new AbortController().signal, callerAuthority: 'present_user', callerInputAuthorization: authorization,
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'account', machineId: 'machine', installationId: 'installation',
        role: 'use', encryptionMode: 'e2ee' }, verifyMachineAdmissionCurrent: async () => true });
    expect(opened).toMatchObject({ kind: 'refused', code: 'requester_account_material_unavailable', effectAttempted: false });
    expect(post).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual([]);
  });

  it('projects already completed setup on Open only while its native inputs still match', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-open-completed-setup-'));
    temporaryRoots.push(root);
    const directory = join(root, 'checkout');
    await mkdir(join(directory, '.happier'), { recursive: true });
    const writeSetup = (command: string) => writeFile(join(directory, '.happier/project.json'), JSON.stringify({ version: 1,
      workspace: { setup: [{ kind: 'command', command }] } }));
    await writeSetup('echo first');
    const rows = createProjectAccountRowsHttpBoundary([]);
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => url.includes('trust')
      ? { status: 200, data: { status: 'absent' } } : rows(url, body));
    const serverId = 'srv_test_home';
    const machineId = 'machine';
    const serverHttpBaseUrl = 'https://home.example';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const preparation = { nativeIo: { resolveTool: async () => null }, platform: { os: 'linux', arch: 'x64' }, successHomeDir: join(root, 'state') };
    const signal = new AbortController().signal;
    const invoke = () => runWithRealGitScmRuntime(() => openProject({ serverId, machineId,
      source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' },
    }, { serverId, serverHttpBaseUrl, machineId, accountId: 'account', setupPreparation: preparation,
      readCredentials: async () => credentials,
    }, { signal, callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account',
      machineId, installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true }));
    const opened = await invoke();
    expect(opened).toMatchObject({ kind: 'opened', setup: 'approvalRequired' });
    if (opened.kind !== 'opened' || !('machineId' in opened.workspace)) throw new Error('Expected a native checkout');
    const association = await resolveProjectSetupAcceptedWorkspace({ address: opened.workspace, serverId, serverHttpBaseUrl, credentials, signal });
    const reviewed = await reviewProjectSetupEffect({ ...preparation, projectAssociation: association, workspace: association.workspace,
      purpose: 'setup', requester: { credentials, serverHttpBaseUrl }, signal });
    if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
    const target = { serverId, machineId, workspaceRefId: association.workspace.id };
    await createProjectSetupSuccessStore({ homeDir: preparation.successHomeDir }).recordCompletion(target, {
      v: 1, workspaceRefId: target.workspaceRefId, ...reviewed.plan.successBasis, confirmedCommandCount: 1, completedAtMs: 1,
    });
    expect(await invoke()).toMatchObject({ kind: 'opened', setup: 'notRequired' });
    await writeSetup('echo changed');
    expect(await invoke()).toMatchObject({ kind: 'opened', setup: 'approvalRequired' });
  });

  it('reviews an implicit secret requirement on Open with the requester runtime\'s own saved binding', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-open-secret-setup-'));
    temporaryRoots.push(root);
    const directory = join(root, 'checkout');
    await mkdir(join(directory, '.happier'), { recursive: true });
    await writeFile(join(directory, '.happier/project.json'), JSON.stringify({ version: 1,
      environmentVariables: [{ name: 'TOKEN', required: true }],
      workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } }));
    const rows: ProjectAccountRowV1[] = [];
    const accountRows = createProjectAccountRowsHttpBoundary(rows);
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => url.includes('trust')
      ? { status: 200, data: { status: 'absent' } } : accountRows(url, body));
    const serverId = 'srv_test_home';
    const machineId = 'machine';
    const serverHttpBaseUrl = 'https://home.example';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    // The installed Project runtime owner selects whose saved secrets this requester may use.
    const materialized: unknown[] = [];
    const requesterRuntime: ProjectRequesterSecretRuntime = { credentials, resolveSecretEnvironment: async bindings => {
      materialized.push(bindings);
      return withSavedSecretMaterializer({ settingsSecretsReadKeys: [], accountSettings: { secrets: [{ id: 'requester-token',
        name: 'Requester token', encryptedValue: { _isSecretValue: true, value: 'requester-private-value' } }] } });
    } };
    const resolveProjectRuntime = vi.fn(async (_context: RpcHandlerContext) => requesterRuntime);
    const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId, installationId: 'installation',
        role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
    const invoke = () => runWithRealGitScmRuntime(() => openProject({ serverId, machineId,
      source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' },
    }, { serverId, serverHttpBaseUrl, machineId, accountId: 'account', resolveProjectRuntime,
      setupPreparation: { nativeIo: { resolveTool: async () => null }, platform: { os: 'linux', arch: 'x64' }, successHomeDir: join(root, 'state') },
      readCredentials: async () => credentials }, context));
    const first = await invoke();
    if (first.kind !== 'opened' || !first.facts?.projectKey) throw new Error('Expected an opened Project');
    // The requester's own Project organization row binds the declared secret to its saved Secret.
    const key = { kind: 'project-organization' as const, serverId, projectKey: first.facts.projectKey };
    const existing = rows.findIndex(row => JSON.stringify(row.key) === JSON.stringify(key));
    const current = existing < 0 ? undefined : rows[existing]!;
    const value = { ...(current?.content?.t === 'plain' ? (current.content.v as { value: object }).value : {}),
      environmentBindings: { v: 1, bindings: { TOKEN: { ref: 'requester-token' } } } };
    const row = { key, revision: (current?.revision ?? 0) + 1, content: { t: 'plain', v: { key, value } } } as ProjectAccountRowV1;
    if (existing < 0) rows.push(row); else rows[existing] = row;
    const opened = await invoke();
    expect(opened).toMatchObject({ kind: 'opened', setup: 'approvalRequired' });
    expect(resolveProjectRuntime).toHaveBeenCalledWith(context);
    // The first Open had no saved binding yet; the second binds only the requester's own reference.
    expect(materialized).toEqual([undefined, { v: 1, bindings: { TOKEN: { ref: 'requester-token' } } }]);
    expect(JSON.stringify(opened)).not.toContain('requester-private-value');
  });

  it.each(['clone-failed', 'native-auth-refused', 'subfolder-missing'] as const)('writes no Project for %s and retains only completed clones', async failure => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-open-subfolder-'));
    temporaryRoots.push(parent);
    const remote = createBareRemoteRepository();
    temporaryRoots.push(join(remote, '..'));
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime)
      throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([
      createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' },
        qualifiedId: 'happier.scm.git/git',
        executableDefinition: registration.runtime,
        registration,
        hostingProviderRuntimeServices:
          createScmHostingProviderRuntimeServicesForTest(
            makeProviderRegistry(makeCloneTargetDescription(failure === 'clone-failed' ? join(remote, 'missing.git') : remote),
              failure === 'native-auth-refused' ? { describeCloneTargets: async () => {
                // The provider is the external boundary; its typed refusal must survive the real SCM and Project owners.
                throw new PluginError({ code: 'plugin_connected_account_native_unavailable',
                  message: 'native output https://secret@example.invalid/private',
                  remediation: { kind: 'selectAccount', service: {
                    pluginId: 'happier.scm.forge.github', localId: 'github',
                  } } });
              } } : undefined),
          ),
      }),
    ]);
    // Account HTTP is the boundary; row admission, materialization and Git stay real.
    const rows: unknown[] = [];
    const accountRows = createProjectAccountRowsHttpBoundary(rows);
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(accountRows);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const request = makeRequest(parent, remote, 'checkout');
    const input = {
      serverId: 'srv_test_home',
      machineId: 'machine',
      source: {
        kind: 'repository',
        selector: {
          provider: request.provider,
          repository: request.repository,
          protocol: request.protocol,
        },
      },
      subdir: 'not-in-the-repository',
      materialization: {
        kind: 'clone',
        destinationParentPath: parent,
        destinationDirectoryName: 'checkout',
      },
    } as OpenProjectInputV1;
    const context: RpcHandlerContext = {
      signal: new AbortController().signal,
      callerAuthority: 'present_user',
      machineAdmission: {
        actorAccountId: 'account',
        custodianAccountId: 'account',
        machineId: 'machine',
        installationId: 'installation',
        role: 'manage',
        encryptionMode: 'plain',
      },
      verifyMachineAdmissionCurrent: async () => true,
    };

    const result = await runWithRealGitScmRuntime(() =>
      openProject(
        input,
        {
          serverId: 'srv_test_home',
          serverHttpBaseUrl: 'https://home.example',
          machineId: 'machine',
          accountId: 'account',
          registry,
          readCredentials: async () => ({ token, encryption: null }),
        },
        context,
      ),
    );

    if (failure === 'clone-failed' || failure === 'native-auth-refused') {
      expect(result).toMatchObject({ kind: 'refused',
        code: failure === 'clone-failed' ? 'REMOTE_NOT_FOUND' : 'REMOTE_AUTH_REQUIRED', effectAttempted: false });
      if (failure === 'native-auth-refused') {
        expect(result).toMatchObject({ failureCause: { phase: 'scm.hosting_provider',
          errorCode: 'plugin_connected_account_native_unavailable' }, remediation: { kind: 'auth_required' } });
        expect(JSON.stringify(result)).not.toContain('secret@example.invalid');
      }
      await expect(access(join(parent, 'checkout'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(rows).toEqual([]);
      return;
    }
    expect(result).toMatchObject({
      kind: 'refused',
      code: 'repository_subfolder_missing',
      effectAttempted: true,
    });
    expect(OpenProjectResultV1Schema.parse(result)).toEqual(result);
    await access(join(parent, 'checkout', '.git'));
    expect(rows).toEqual([]);
    // A folder already at the clone's destination is never taken over, even a checkout of this same repository
    // (COR4B 11-15: a new deploy adopted another lane's checkout and fetched in it). The refusal names the folder;
    // the person picks another name, or opens that folder as it is. Git's origin is the system fact: the fixture's
    // file:// remote stands in for the hosted URL a real clone records.
    const open = (next: OpenProjectInputV1) => runWithRealGitScmRuntime(() => openProject(next, { serverId: 'srv_test_home',
      serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'account', registry,
      readCredentials: async () => ({ token, encryption: null }) }, context));
    const { subdir: _wrong, ...retryInput } = input;
    const checkout = join(parent, 'checkout');
    for (const origin of ['https://github.com/someone-else/another-repository.git', 'https://github.com/happier-dev/happier.git']) {
      runGit(checkout, ['remote', 'set-url', 'origin', origin]);
      expect(await open(retryInput as OpenProjectInputV1)).toMatchObject({ kind: 'refused', code: 'destination_exists',
        effectAttempted: false });
      expect(rows).toEqual([]);
    }
    expect(await open({ ...(retryInput as OpenProjectInputV1), source: { kind: 'folder', path: checkout },
      materialization: { kind: 'attach' } } as OpenProjectInputV1)).toMatchObject({ kind: 'opened', directory: checkout });
    expect(rows.length).toBeGreaterThan(0);
  });

  it('lists an explicitly selected managed Git clone as a Project for the requester', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-session-project-clone-'));
    temporaryRoots.push(parent);
    const remote = createBareRemoteRepository();
    temporaryRoots.push(join(remote, '..'));
    const registration = createGitScmBackendRuntimeRegistration();
    if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(
        makeProviderRegistry(makeCloneTargetDescription(remote))),
    })]);
    const rows: ProjectAccountRowV1[] = [];
    vi.spyOn(axios, 'get').mockImplementation(plainAccountRead);
    vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const request = makeRequest(parent, remote, 'checkout');
    const result = await runWithRealGitScmRuntime(() => openProject({
      serverId: 'srv_test_home', machineId: 'machine',
      source: { kind: 'repository', selector: { provider: request.provider,
        repository: request.repository, protocol: request.protocol } },
      materialization: { kind: 'clone', destinationParentPath: parent,
        destinationDirectoryName: 'checkout', managedSessionCheckout: true,
        initialCheckout: { branch: 'main' } },
    } as OpenProjectInputV1, { serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example',
      machineId: 'machine', accountId: 'account', registry,
      readCredentials: async () => ({ token, encryption: null }) }, {
      signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true,
      sessionProjectOpenRows: { credentials: { token, encryption: null }, serverId: 'srv_test_home',
        sessionCustody: { serverId: 'srv_test_home', accountId: 'account', serverHttpBaseUrl: 'https://home.example',
          isCurrent: async () => true } },
    }));
    expect(result).toMatchObject({ kind: 'opened', facts: { repositoryIdentity: {
      kind: 'github', repository: request.repository.nameWithOwner } } });
    if (result.kind !== 'opened') return;
    expect(rows.find(row => row.key.kind === 'project-organization'
      && row.key.projectKey === result.facts?.projectKey)).toMatchObject({
        content: { t: 'plain', v: { value: { hidden: false } } },
      });
  });

  it('batches workspace-ref and project-organization mutation, falls back on org conflict, deduplicates machine reads, and skips redundant accepted-workspace reads', async () => {
    const fixture = await realpath(await mkdtemp(join(tmpdir(), 'happier-open-rank6-')));
    temporaryRoots.push(fixture);
    const folderA = join(fixture, 'folder-a');
    const folderB = join(fixture, 'folder-b');
    const copyTarget = join(fixture, 'copy-target');
    await mkdir(folderA, { recursive: true });
    await mkdir(folderB, { recursive: true });
    await writeFile(join(folderA, 'hello.txt'), 'hello');
    await writeFile(join(folderB, 'hello.txt'), 'hello-b');
    const serverId = 'srv_test_home';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`, encryption: null };
    const rows: ProjectAccountRowV1[] = [];
    const http = createProjectAccountRowsHttpBoundary(rows);
    const machineReads: string[] = [];
    const postPaths: string[] = [];
    const readKinds: string[] = [];
    const mutatedKinds: string[] = [];
    let failOrgBatchOnce = false;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/v1/machines/')) machineReads.push(url.slice(url.lastIndexOf('/') + 1));
      return await plainAccountRead(url);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body?: unknown) => {
      const path = new URL(url).pathname;
      postPaths.push(path);
      if (path.endsWith('/project-rows/read') && body && typeof body === 'object') {
        const key = (body as { key?: { kind?: string } }).key;
        if (typeof key?.kind === 'string') readKinds.push(key.kind);
      }
      if (path.endsWith('/project-rows/mutate') && body && typeof body === 'object' && 'mutations' in body
        && Array.isArray((body as { mutations?: unknown[] }).mutations)) {
        for (const m of (body as { mutations: Array<{ key?: { kind?: string } }> }).mutations) {
          if (typeof m.key?.kind === 'string') mutatedKinds.push(m.key.kind);
        }
      }
      const orgMut = failOrgBatchOnce && path.endsWith('/mutate') && body && typeof body === 'object' && 'mutations' in body
        && Array.isArray((body as { mutations?: unknown[] }).mutations)
        ? (body as { mutations: Array<{ key?: { kind?: string } }> }).mutations.find(m => m.key?.kind === 'project-organization')
        : undefined;
      if (orgMut?.key) {
        failOrgBatchOnce = false;
        return { status: 200, data: { status: 'conflict', key: orgMut.key, revision: 0 } };
      }
      return await http(url, body);
    });
    const registry = createScmBackendRegistry([]);
    const machineAdmission = (machineId: string) => ({
      machineId, installationId: 'installation', actorAccountId: 'account', custodianAccountId: 'account',
      role: 'manage' as const, encryptionMode: 'plain' as const,
    });
    const context = { signal: new AbortController().signal, callerAuthority: 'present_user' as const,
      machineAdmission: machineAdmission('source'), verifyMachineAdmissionCurrent: async () => true };
    const runtime = { serverId, machineId: 'source', serverHttpBaseUrl: 'https://home.example',
      accountId: 'account', registry, readCredentials: async () => credentials };

    // Case A: local attach batches workspace-ref + project-organization into 1 /mutate and skips workspace-ref /read.
    const openedA = await openProject({ serverId, machineId: 'source', source: { kind: 'folder', path: folderA },
      materialization: { kind: 'attach' } }, runtime, context);
    expect(openedA).toMatchObject({ kind: 'opened', directory: folderA });
    expect(postPaths.filter(p => p.endsWith('/project-rows/mutate'))).toHaveLength(1);
    expect(readKinds.filter(k => k === 'workspace-ref')).toHaveLength(0);
    expect(readKinds.filter(k => k === 'project-organization')).toHaveLength(1);
    expect(rows.some(r => r.key.kind === 'workspace-ref')).toBe(true);
    expect(rows.some(r => r.key.kind === 'project-organization')).toBe(true);

    // Case B: project-organization conflict during batched /mutate falls back cleanly without failing workspace-ref acceptance.
    postPaths.length = 0;
    readKinds.length = 0;
    failOrgBatchOnce = true;
    const openedB = await openProject({ serverId, machineId: 'source', source: { kind: 'folder', path: folderB },
      materialization: { kind: 'attach' } }, runtime, context);
    expect(openedB).toMatchObject({ kind: 'opened', directory: folderB });
    expect(postPaths.filter(p => p.endsWith('/project-rows/mutate'))).toHaveLength(3); // 1 org-conflicted batch + 1 workspace-ref retry + 1 listOpenedProject fallback
    expect(rows.filter(r => r.key.kind === 'workspace-ref')).toHaveLength(2);
    expect(rows.filter(r => r.key.kind === 'project-organization')).toHaveLength(2);

    // Case C: sync open deduplicates readWorkspaceSyncChildMachineFacts (at most 1 GET /v1/machines/target),
    // deduplicates acceptDestination via publishedPreDispatch (1 /mutate), and skips redundant accepted-workspace /read.
    if (openedA.kind !== 'opened') throw new Error('expected openedA');
    machineReads.length = 0;
    postPaths.length = 0;
    readKinds.length = 0;
    mutatedKinds.length = 0;
    const fields = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const contentPolicy = { ...fields, policyDigest: computeWorkspaceSyncPolicyDigest(fields) };
    const targetRequest = OpenProjectInputV1Schema.parse({ serverId, machineId: 'target',
      source: { kind: 'workspace', workspaceId: openedA.workspace.workspaceId, checkout: openedA.workspace },
      materialization: { kind: 'sync', targetPath: copyTarget, workspaceAction: { kind: 'copy_once', contentPolicy } } });
    const operationId = 'rank6-sync-dedupe';
    const envelope = { v: 1 as const, requestId: operationId, target: { kind: 'machine' as const, machineId: 'target' }, input: StrictJsonValueSchema.parse(targetRequest) };
    const admitted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-test-root', binding: {
      accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      serverIdentityId: serverId, actionId: 'projects.open', machineId: 'target', installationId: 'installation',
      custodianAccountId: 'account', requestId: operationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      target: envelope.target, workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(operationId),
        sourceWorkspaceRefId: openedA.workspace.workspaceId, source: machineAdmission('source') },
    } });
    const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) });
    Object.defineProperty(admitted, 'requesterAccountProjection', { value: {
      accountId: 'account', serverId, accountEncryptionMode: 'plain', projectAccountRowCipher: cipher,
      resolveMachineContentEncryptionContext: () => ({ encryptionMode: 'plain' }), isCurrent: async () => true,
    } });
    const keyPair = tweetnacl.sign.keyPair();
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted, serverId,
      serverIdentityId: serverId, serverHttpBaseUrl: 'https://home.example', target: envelope.target,
      installationId: 'installation', privateKey: keyPair.secretKey, rootAdmitted: true, isCurrent: async () => true });
    if (!authorization) throw new Error('expected authorization');
    const sourceRouting = WorkspaceSyncSourceRoutingV1Schema.parse({ v: 1, phase: 'prepare', operationId, accountServerId: serverId,
      sourceMachineId: 'source', sourceRootPath: folderA, originalActionEnvelope: envelope,
      sourceContext: { machineAdmission: machineAdmission('source'), callerAuthority: 'present_user', workspaceWrites: 'allow' } });
    const method = `source:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
    const sourceExecution = WorkspaceSyncSourceExecutionV1Schema.parse({ method, requestId: 'admitted-rank6-call', params: targetRequest,
      externalActionExecution: createExternalActionMachineRpcExecution({ context: { externalActionExecutionAuthorization: admitted,
        externalActionTarget: envelope.target }, effectActionId: 'projects.open', installationId: 'installation',
        method, requestId: 'admitted-rank6-call', params: targetRequest, workspaceSyncSourceRouting: sourceRouting, privateKey: keyPair.secretKey }) });
    const targetResult = await openProject(targetRequest, {
      serverId, machineId: 'target', serverHttpBaseUrl: 'https://home.example', accountId: 'account', registry,
      readCredentials: async () => credentials,
      workspaceSyncAdapter: {} as never,
      callWorkspaceSource: async () => {
        await mkdir(copyTarget, { recursive: true });
        await writeFile(join(copyTarget, 'hello.txt'), 'hello');
        return { kind: 'materialized' };
      },
    }, {
      signal: new AbortController().signal, callerAuthority: 'present_user',
      machineAdmission: machineAdmission('target'), verifyMachineAdmissionCurrent: async () => true,
      callerInputAuthorization: authorization, workspaceSyncSourceExecution: sourceExecution,
    });
    expect(targetResult).toMatchObject({ kind: 'opened', directory: copyTarget });
    expect(machineReads.filter(id => id === 'target')).toHaveLength(1);
    expect(mutatedKinds.filter(k => k === 'workspace-ref')).toHaveLength(1);
    expect(readKinds.filter(k => k === 'workspace-ref')).toHaveLength(0);
  });
});
