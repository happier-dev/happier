import { otherAgentTarget, otherEngine, workspace, accepted, harness } from './builtins.composed.testkit';
import { createAccountInvocationContext } from '@/plugins/runtime/invocation/createAccountInvocationContext';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createDaemonExternalActionContributedInvoker, createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginMachineMaterializationExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { normalizeGithubAutomationEvent } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { getInternalTask, internalTaskLocalRefV1 } from '../../../../../packages/plugins/triage/src/internalTasks/source';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../../../packages/plugins/triage/src/internalTasks/configuration';
import { readInternalTaskDetailDataV1 } from '../../../../../packages/plugins/triage/src/internalTasks/detailData';
import { registeredTriageActionHandler } from '../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import axios from 'axios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { AccountSettingsSchema, createActionExecutor, type JsonValue, StrictJsonValueSchema } from '@happier-dev/protocol';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '@happier-dev/plugins-scm-github/manifest';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { bindApiSessionSocketMock, createApiSessionSocketStub, createAvailableSessionSpawnMachineSnapshot, respondToExactMachineSessionSpawnRpc } from '@/testkit/backends/apiSessionSocketHarness';
import { createCliActionHost } from '@/session/actions/createCliActionExecutor';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows';
import { resolveAutomationWorkflowOccurrenceSeed } from './input';
import { buildWorkflowActionContext } from './workflowActionContext';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createAccountEncryptionCurrentnessFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { readTriageActionsForSurface } from '../../../../../packages/plugins/triage/src/actions/actionsCatalog';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../../../packages/plugins/triage/src/settings/actions';
import { createTestkitAccountKv } from '../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it('records the assigned issue source refusal in the Fix Run step', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-assigned-issue');
    const declaration = TRIAGE_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId);
    if (!starter?.eventSeed || !declaration) throw new Error('Expected the assigned issue starter and its Action');
    const action = projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, declaration);
    const source = { pluginId: GITHUB_MANIFEST.id, localId: 'github-forge' };
    const sourceInstanceId = '00000000-0000-4000-8000-000000000033';
    const repository = { repositoryId: '77', nameWithOwner: 'octo/private-repo' };
    const assignment = normalizeGithubAutomationEvent({ kind: 'issueAssigned', repository,
      issue: { id: '26', number: 26, title: 'Private issue' }, assigneeLogin: 'viewer' });
    const triggerId = 'watch-assignments';
    const firing = { v: 1, kind: 'pluginEvent', ...assignment, sourceSelectorId: '00000000-0000-4000-8000-000000000034',
      occurrenceId: 'issue-26-assigned', occurredAt: 1 } as const;
    const occurrence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
      ...firing, sourceInstanceId, sourceContractVersion: 1,
      observationReceivedAt: 1, filter: { version: 1, result: 'matched' },
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: firing }), occurredAt: occurrence.occurredAt,
      evidence: { eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
    });
    const evidence = resolveAutomationWorkflowOccurrenceSeed({
      automationId: 'fix-watched-issues', cause, openedEvidence: occurrence.payload, matchedPluginEvent: occurrence,
    });
    const localRef = { kindId: 'issue', collisionScope: 'github:77', entryId: '26' };
    const instance = { v: 1, instance: { source, sourceInstanceId }, localInstanceKey: 'octo/private-repo',
      configuration: { v: 1, token: 'repo-77' }, binding: { purpose: 'github-source', source: 'native',
        service: { pluginId: GITHUB_MANIFEST.id, localId: 'github' } } };
    const login = 'machine-cli-user';
    const detail = `The GitHub sign-in on this computer (${login}) cannot read the issue.`;
    const refusal = { class: 'authentication', code: 'github_unauthorized', detail,
      signIn: { kind: 'machine', login } } as const;
    const { collections, control } = createTestkitCorpusCollections();
    control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: `a${'0'.repeat(42)}`,
      sourceQualifiedId: `${source.pluginId}/${source.localId}`, lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: 1, configured: instance }));
    const executeGet = vi.fn(async (_operation: unknown, input: unknown) => {
      expect(input).toMatchObject({ instance, localRef });
      return { kind: 'unresolved', localRef, failure: refusal };
    });
    const runId = 'assigned-issue-run';
    const context = {
      signal: new AbortController().signal,
      caller: { kind: 'automationRun', runId, automationId: 'watch-assignments' },
      services: {
        storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
          ? collections.sourceInstances : id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks : collections.userMarks } },
        targetedContributions: { observeForSelf: () => ({
          readCurrent: async () => ({ contributions: [{
            contributor: { pluginId: source.pluginId, contributionId: source.localId },
            descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, operations: { get: {} },
          }] }), dispose() {},
        }) },
        actions: {
          executeAdmittedTargetedOperation: executeGet,
          async execute(ref: { pluginId: string; localId: string }, input: JsonValue) {
            if (ref.pluginId !== TRIAGE_MANIFEST.id) throw new Error('The refused issue must not launch a Session');
            return registeredTriageActionHandler(ref.localId)(input, context);
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const h = harness({ contributedActions: [action],
      invokeContributedAction: async ({ input }) => {
        try {
          return { ok: true, result: await registeredTriageActionHandler(declaration.id)(StrictJsonValueSchema.parse(input), context) };
        } catch (error) {
          const refusal = readPluginActionError(error);
          if (!refusal) throw error;
          return projectContributedActionFailure({ ...refusal, errorCode: refusal.code, error: refusal.message });
        }
      },
    });
    const snapshot = await accepted(starter.definition, evidence, false, false, {
      contributedActions: [action], admission: { kind: 'trigger', workDepth: 0,
        eventOccurrence: { event: occurrence.eventRef, payload: occurrence.payload },
        admitLeaf: async () => { throw new Error('The starter has no Agent step'); },
      } });
    const run = await h.runAccepted(snapshot, false, runId);
    const step = h.store.list().find(row => row.blockId === 'fix');
    expect(executeGet, JSON.stringify({ run, step })).toHaveBeenCalledTimes(1);
    if (!step) throw new Error('The Fix step did not record its failure');
    expect(await h.store.readInvocationBindingRow(step.recordId)).toMatchObject({
      index: { lifecycle: 'failed' },
      progress: { reason: { code: refusal.code,
        message: `Reconnect the source account in PRs & Issues, then try the pull request again. ${detail}` } },
    });
    expect(run.reason).toBe(refusal.code);
    expect(h.launches).toEqual([]);
  });

  it.each([
    { origin: 'automation', decision: 'approve' },
    { origin: 'automation', decision: 'reject' },
    { origin: 'direct', decision: 'approve' },
  ] as const)('settles the assigned issue Fix in Ask after $decision for $origin origin', async ({ origin, decision }) => {
    const question = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<TargetActionApprovalRequestV1>();
    const fixInputs: unknown[] = [];
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-assigned-issue')!;
    const declaration = TRIAGE_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId)!;
    const actionDefinition = projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, declaration);
    const automationId = 'fix-assignments';
    const triggerId = 'watch-assignments';
    const runId = origin === 'direct' ? '00000000-0000-4000-8000-000000000ec6'
      : decision === 'approve' ? '00000000-0000-4000-8000-000000000ec4' : '00000000-0000-4000-8000-000000000ec5';
    const sourceInstanceId = '00000000-0000-4000-8000-000000000033';
    const source = { pluginId: GITHUB_MANIFEST.id, localId: 'github-forge' };
    const localRef = { kindId: 'issue', collisionScope: 'github:77', entryId: '26' };
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'octo/private-repo' };
    const assignment = normalizeGithubAutomationEvent({ kind: 'issueAssigned', repository: { repositoryId: '77', nameWithOwner: repository.repository },
      issue: { id: '26', number: 26, title: 'Private issue' }, assigneeLogin: 'viewer' });
    const firing = { v: 1, kind: 'pluginEvent', ...assignment, sourceSelectorId: '00000000-0000-4000-8000-000000000034',
      occurrenceId: 'issue-26-assigned', occurredAt: 1 } as const;
    const occurrence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
      ...firing, sourceInstanceId, sourceContractVersion: 1,
      observationReceivedAt: 1, filter: { version: null, result: 'matched' },
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: firing }), occurredAt: occurrence.occurredAt,
      evidence: { eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
    });
    const accountId = 'assigned-issue-requester';
    const serverId = 'assigned-issue-home';
    const serverIdentityId = 'srv_assigned-issue-home';
    const target = { serverId, machineId: workspace.machineId };
    const custody = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId, storedSession: true }, foreign: { accountId: 'foreign' }, sessionId: 'assignment-origin' });
    const installed = custody.installed.credentials;
    const requester = custody.requester.credentials;
    const profileId = 'fix-full-access';
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Fix Full access',
      checkout: 'reuse_workspace', extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: { [otherEngine]: 'bypassPermissions' },
      defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: { [otherEngine]: true }, createdAt: 1, updatedAt: 1 });
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, enabled: true, promptStack: [], secretBindings: {},
      definition: { kind: 'inline', profile } });
    const page = ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ id: record.id, revision: 1,
      content: sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record }) }],
      nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } });
    const launches: unknown[] = [];
    let started: ReturnType<typeof createCurrentSessionProjectionRecordFixture> | undefined;
    const recordLaunch = (raw: unknown) => {
      const request = SpawnDaemonSessionRequestSchema.parse(raw);
      launches.push(request);
      const fields = buildSessionMetadataEnvelopeCreateFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain' }), credentials: requester, accountEncryptionMode: 'plain',
        storedContentMode: 'plain', agentState: null, metadata: { path: workspace.directory, host: 'fixture', machineId: target.machineId,
          permissionMode: request.permissionMode, sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence },
      });
      started = createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('assigned-issue-fix'),
        encryptionMode: 'plain', active: true, machineId: target.machineId, dataEncryptionKey: null,
        metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata });
    };
    const machineRead = (method: string) => {
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return preparedDirectory;
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
          claude: { id: 'claude', title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        'cli.claude': { ok: true, checkedAt: 1, data: { installed: true, version: '1.0.0', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } },
      } };
      return undefined;
    };
    bindApiSessionSocketMock(socket.io, createApiSessionSocketStub({
      async emitWithAck(event, payload) {
        const method = payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string'
          ? payload.method.replace(`${target.machineId}:`, '') : '';
        const result = machineRead(method);
        if (result !== undefined) return { ok: true, result };
        return new Promise(resolve => {
          if (!respondToExactMachineSessionSpawnRpc({ event, args: [payload, resolve], machineId: target.machineId,
            sessionId: 'assigned-issue-fix', onSpawnRequest: recordLaunch })) {
            resolve({ ok: false, error: 'Unexpected Machine method' });
          }
        });
      },
    }));
    onTestFinished(() => { socket.io.mockReset(); });
    const home = 'https://assigned-issue.test';
    const inHome = <T>(run: () => T) => runWithServerHttpBaseUrl({ serverId, serverApiUrl: home }, run);
    if (origin === 'direct') {
      resetActiveAccountSettingsSnapshotForTests();
      inHome(() => publishAccountActionSettings(requester.token, { v: 1 }));
      onTestFinished(resetActiveAccountSettingsSnapshotForTests);
    }
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === PROFILE_ROWS_ROUTE_V1) {
        expect(options?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
        return { status: 200, data: page };
      }
      if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
        expect(options?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
        return { status: 200, data: { status: 'present', revision: 1,
          content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      }
      if (path === `/v1/machines/${target.machineId}`) return { status: 200, data: { machine: {
        ...createAvailableSessionSpawnMachineSnapshot(target.machineId), storageMode: 'plain', active: true,
      } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 1 }) };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v2/sessions/assigned-issue-fix' && started) return { status: 200, data: { session: started } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 1 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1 || path.endsWith('/lastUsedProfile')) return { status: 200, data: { status: 'absent' } };
      throw new Error(`Unexpected Home read: ${path}`);
    });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return Response.json({ id: accountId });
      if (path === '/v1/features') return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId },
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } });
      throw new Error(`Unexpected Home fetch: ${path}`);
    });
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const path = new URL(String(config.url)).pathname;
      if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
      throw new Error(`Unexpected Home request: ${path}`);
    });
    const projectRows = [createPlainProjectAccountRefRow({ id: 'private-checkout', serverId,
      machineId: target.machineId, rootPath: workspace.directory, createdAtMs: 1, projectKey: 'private-repo' })];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      const path = new URL(String(url)).pathname;
      if (path === `${PROFILE_ROWS_ROUTE_V1}/records/read`) {
        expect(body).toMatchObject({ id: profileId });
        expect(options?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
        return { status: 200, data: { row: { status: 'present', revision: 1, content: page.rows[0]!.content },
          transferControl: { status: 'absent' } } };
      }
      if (path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`)) return projectAccountRowsReadHttpResponse(projectRows, path, body);
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      throw new Error(`Unexpected Home write: ${path}`);
    });
    const preparedDirectory = { ok: true, directory: workspace.directory, directoryKind: 'path',
      directoryCreationRequired: false, checkout: null } as const;
    const directoryRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async ({ method }) => {
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return preparedDirectory;
      throw new Error(`Unexpected directory request: ${method}`);
    });
    onTestFinished(() => { http.mockRestore(); fetch.mockRestore(); request.mockRestore(); post.mockRestore(); directoryRpc.mockRestore(); });

    const nestedHost = createCliActionHost({
      token: requester.token, credentials: requester, isCredentialCurrent: async () => true, sessionId: '', serverId, serverIdentityId,
      serverHttpBaseUrl: home, mode: 'plain', ctx: null,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({}) }),
      machineAdmissionTransport: async () => { throw new Error('The fixture stops at native launch'); },
      machineActionDirectTargetTransport: { machineId: target.machineId, async invoke(method) {
        const result = machineRead(method);
        if (result === undefined) throw new Error(`Unexpected Machine request: ${method}`);
        return result;
      } },
      sessionSpawnDirectTargetTransport: {
        machineId: target.machineId,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        prepare: async () => preparedDirectory,
        spawnedSession: {
          spawn: async request => {
            recordLaunch(request);
            return { type: 'success', sessionId: 'assigned-issue-fix', sessionCreationOutcome: {
              disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
            } };
          },
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        },
      },
    });
    const taskRows = new Map<string, AccountJsonKvRow>();
    const readTaskRow = (key: string) => structuredClone(taskRows.get(key) ?? { key, value: null, version: -1 });
    const taskPort: AccountJsonKvCollectionPort = {
      read: async key => readTaskRow(key),
      list: async prefix => [...taskRows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const errors = mutations.map(row => readTaskRow(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
        if (errors.length > 0) return { success: false, errors };
        const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) taskRows.set(row.key, row);
        return { success: true, results };
      },
    };
    let handlerError: string | undefined;
    let handlerResult: unknown;
    let taskReadContext: Parameters<typeof getInternalTask>[1] | undefined;
    const actionCalls: unknown[] = [];
    const artifactId = 'assigned-issue-fix-approval';
    const questions: TargetActionApprovalRequestV1[] = [];
    let stored: TargetActionApprovalRequestV1 | null = null;
    const runTaskAction = (actionId: 'tasks.internal.create' | 'tasks.internal.list' | 'tasks.internal.read',
      input: unknown, workflowTakeRunId?: string) =>
      executeInternalTaskAction({ actionId, input, scope: { serverId, accountId }, port: taskPort,
        requireCurrent() {}, createId: () => 'assigned-task', workflowTakeRunId });
    const nested = createActionExecutor({
      ...nestedHost.deps,
      internalTaskAction: ({ actionId, input, workflowTakeRunId }) => {
        if (actionId === 'tasks.internal.create' || actionId === 'tasks.internal.list' || actionId === 'tasks.internal.read') {
          return runTaskAction(actionId, input, workflowTakeRunId);
        }
        throw new Error(`Unexpected Task Action: ${actionId}`);
      },
      sessionSendMessage: async input => {
        fixInputs.push(input);
        return { status: 'accepted', localId: 'fix-input' };
      },
      readSessionMachineId: async () => target.machineId,
    });
    const { collections, control } = createTestkitCorpusCollections();
    const instance = { v: 1, instance: { source, sourceInstanceId }, localInstanceKey: repository.repository,
      configuration: { v: 1, token: 'repo-77' }, binding: { purpose: 'github-source', source: 'native',
        service: { pluginId: GITHUB_MANIFEST.id, localId: 'github' } } };
    control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: `a${'0'.repeat(42)}`,
      sourceQualifiedId: `${source.pluginId}/${source.localId}`, lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: 1, configured: instance }));
    const savedActions = await readTriageActionsForSurface({ v: 1 },
      { catalog: createTestkitAccountKv().catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) });
    const manifest = PluginPortableReleaseManifestV1Schema.parse(TRIAGE_MANIFEST);
    const occurrenceId = createPluginRuntimeOccurrenceId(manifest.id);
    const definitions = createTargetActionInvocationRegistry({
      actions: [{
        pluginId: manifest.id, pluginVersion: manifest.version, localId: declaration.id, occurrenceId,
        sourceCustody: { kind: 'development', registeredRootId: manifest.id },
        definition: declaration, handler: async (input, context) => {
          try {
            taskReadContext = createAccountInvocationContext(context, { serverId, accountId });
            const result = await registeredTriageActionHandler(declaration.id)(input, taskReadContext);
            handlerResult = result;
            return result;
          }
          catch (error) {
            handlerError = error instanceof Error ? error.stack : String(error);
            throw error;
          }
        },
      }],
      readCurrentPluginOccurrenceId: pluginId => pluginId === manifest.id ? occurrenceId : null,
      readMachineLocalDatabaseAgentLevel: async () => undefined,
      resolveAuthorizationFacts: ({ occurrenceId }) => ({
        generation: { targetGeneration: occurrenceId, appliedGeneration: occurrenceId, desiredGeneration: occurrenceId },
        resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
      }),
      resolveHostBinding: async action => ({
        action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'triage-test-binding'),
      }),
      createServices: seed => {
        expect(seed.admittedRequesterAccountId).toBe(accountId);
        const actions = createPluginInvocationActionsService({ seed,
          actionExecutor: { ...nested, execute: (actionId, input, context) =>
            nested.execute(actionId, input, nestedHost.resolveContext(context, actionId)),
          },
          async invokeContributedAction() { throw new Error('The Fix launches a built-in Session Action'); },
        });
        const pluginContext = {
          signal: seed.signal, caller: seed.caller, accountScope: { serverId, accountId },
          services: {
            storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
              ? collections.sourceInstances : id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks : collections.userMarks } },
            targetedContributions: { observeForSelf: () => ({
              readCurrent: async () => ({ contributions: [{
                contributor: { pluginId: source.pluginId, contributionId: source.localId },
                descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, operations: { get: {} },
              }] }), dispose() {},
            }) },
            actions: {
              async executeAdmittedTargetedOperation(_operation: unknown, operand: unknown) {
                expect(operand).toMatchObject({ instance, localRef });
                return { kind: 'present', localRef, repository,
                  locator: { v: 1, webUrl: 'https://github.com/octo/private-repo/issues/26' },
                  snapshot: { v: 1, title: 'Private issue', scopeLabel: repository.repository,
                    state: { presentation: 'active', nativeLabel: 'Open' }, facts: [] },
                  viewer: { involvement: [] },
                };
              },
              async execute(ref: string | { pluginId: string; localId: string }, value: JsonValue, options?: unknown) {
                if (typeof ref !== 'string') {
                  if (ref.localId === 'actions/read-v1') return { ...savedActions, actions: savedActions.actions.map(item => ({ ...item, profileId })) };
                  return registeredTriageActionHandler(ref.localId)(value, pluginContext);
                }
                actionCalls.push(ref);
                if (ref === 'projects.list') return { items: [{ projectKey: { id: 'private-repo' }, serverId,
                  machineId: target.machineId, rootPath: workspace.directory, reachable: true, forge: repository,
                  worktrees: [{ path: workspace.directory, branch: 'main', isMain: true, isCurrent: true }] }], truncated: false };
                if (ref === 'agents.backends.list') return { defaultTargetKey: otherEngine, items: [{ targetKey: otherEngine,
                  agentTarget: otherAgentTarget, label: 'Claude', enabled: true }] };
                if (ref === 'sessions.spawn.profiles.list') return { items: [{ id: profileId, name: profile.name,
                  preferredAgentTargetKey: otherEngine, placement: { fixed: target, directoryIntent: { kind: 'path', path: workspace.directory } },
                  checkout: 'reuse_workspace' }], coverage: 'complete' };
                if (ref === 'tasks.internal.read' || ref === 'tasks.internal.list') {
                  const result = await runTaskAction(ref, value);
                  return StrictJsonValueSchema.parse(JSON.parse(JSON.stringify(result)));
                }
                if (ref !== 'tasks.internal.create' && ref !== 'session.spawn_new' && ref !== 'session.message.send') {
                  throw new Error(`Unexpected Action: ${ref}`);
                }
                try {
                  const result = await actions.execute(ref, value as Parameters<typeof actions.execute<typeof ref>>[1],
                    options as Parameters<typeof actions.execute<typeof ref>>[2]);
                  actionCalls.push({ ref, result });
                  return result;
                } catch (error) {
                  actionCalls.push({ ref, error: error instanceof Error ? error.message : String(error), details: error });
                  throw error;
                }
              },
            },
          },
        } as unknown as PluginInvocationContext;
        return pluginContext.services;
      },
    });
    const loadedPlugin = {
      pluginId: manifest.id,
      pluginRootPath: `/plugins/${manifest.id}`,
      manifestPath: `/plugins/${manifest.id}/.happier-plugin/plugin.json`,
      daemonEntryPath: `/plugins/${manifest.id}/daemon.mjs`,
      devDaemonEntryPath: null,
      sourceSpec: { kind: 'path', locator: `/plugins/${manifest.id}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
      manifest: normalizePluginManifestV2(manifest),
    } satisfies LoadedPlugin;
    const normalized = buildPluginContributionRegistry({ loadedPlugins: [loadedPlugin] });
    const contributes = createResolvedContributionRegistry({
      actions: normalized.actions.map(entry => ({ ...entry, provenance: 'external', source: { kind: entry.sourceSpec.kind } })),
    });
    const baseRuntime = createExternalActionRuntime();
    const registry = {
      ...baseRuntime, executionRealm: 'account' as const, contributes, declarationContributes: contributes,
      targetActionInvocations: { ...baseRuntime.targetActionInvocations, ...definitions },
      readPluginOccurrenceId: (pluginId: string) => pluginId === manifest.id ? occurrenceId : null,
      resolveCurrentPluginExecutionOrigin: async (pluginId: string) => PluginMachineMaterializationExecutionOriginV1Schema.parse({
        serverIdentityId, materializationRef: { pluginId, machineId: target.machineId, materializationId: 'triage-test-installation' },
      }),
      resolveCurrentPluginApprovalReplayPlacement: async () => target,
    };
    onTestFinished(async () => { definitions.dispose(); await baseRuntime.dispose(); });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
      registry, source: 'active', durableRevision: 1, release: async () => {},
    });
    const read = async (id: string) => id === artifactId ? stored : null;
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
      read,
      create: async request => {
        questions.push(request);
        stored = TargetActionApprovalRequestV1Schema.parse(request);
        question.resolve();
        return { artifactId };
      },
    });
    const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const policy = { authority: 'account_automation', approvalProfileSource: 'trigger', approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } as const;
    const retained = origin === 'direct' ? await accepted(starter.definition,
      resolveAutomationWorkflowOccurrenceSeed({
        automationId, cause, openedEvidence: occurrence.payload, matchedPluginEvent: occurrence,
      }), false, false, {
        contributedActions: [actionDefinition], admission: { kind: 'trigger', workDepth: 0,
          eventOccurrence: { event: occurrence.eventRef, payload: occurrence.payload },
          admitLeaf: async () => { throw new Error('The starter has no Agent step'); },
        },
      }) : undefined;
    const acceptedEnvelope = retained ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...retained, origin: {
        kind: 'direct', actionPolicy: policy,
        actionRequestAttributionV1: {
          requestRef: 'agent-rerun', requester: { serverId: serverIdentityId, accountId },
          persona: { serverId: serverIdentityId, sessionId: 'requesting-agent-session' }, origin: null,
        },
      } },
    })) : undefined;
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: target.machineId,
      origin: origin === 'direct' ? { kind: 'direct' } : { kind: 'automation', automationId, cause },
      state: 'claimed', ...(acceptedEnvelope ? { acceptedEnvelope } : {}) });
    const list = () => [actionDefinition];
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease, requestCurrentIntent }),
      approvalsGet: ({ artifactId }) => read(artifactId),
      targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
        credentials: requester, acquireRuntimeRegistryLease,
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
          accountId, machineId: target.machineId, serverId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId }),
          resolveTarget: createDaemonExternalActionTargetResolver({ credentials: requester }),
          isAccountCurrent: async () => true,
          isAutomationRunCurrent: () => true,
          listAccountApiTokens: async () => { throw new Error('Native requester has no API token'); },
          isPluginInstalled: async pluginId => pluginId === manifest.id,
          readWorkflowActionAdmission: createWorkflowActionAdmissionReader({ nativeAccountId: accountId, storage,
            resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }) }),
        }),
        targetActionApprovals: {
          targetActionApprovalsGet: ({ artifactId }) => read(artifactId),
          targetActionApprovalsUpdate: async ({ request }) => {
            stored = TargetActionApprovalRequestV1Schema.parse(request);
            if (stored.status === 'executed' || stored.status === 'failed' || stored.status === 'rejected' || stored.status === 'outcome_unknown') {
              settled.resolve(stored);
            }
            return { ok: true };
          },
        },
      }),
    });
    const action = { executor, buildContext: async (params: Parameters<typeof buildWorkflowActionContext>[0]) => ({ ...buildWorkflowActionContext(params),
      serverId, serverIdentityId, runtimeAccountId: accountId,
      externalActionTarget: { kind: 'machine' as const, machineId: target.machineId,
        project: { machineId: target.machineId, directory: workspace.directory } } }),
      observeApproval: async () => {
        held.resolve();
        const receipt = await settled.promise;
        return receipt.execution?.ok ? { ok: true as const, result: receipt.execution.result } :
          { ok: false as const, errorCode: receipt.execution?.errorCode ?? 'approval_rejected', error: receipt.execution?.error ?? 'approval_rejected' };
      },
      observeRun: async () => { throw new Error('Triage starts a Session'); } };
    const coordinate = createProductionWorkflowRunCoordinator({
      token: requester.token, accountId, machineId: target.machineId, storage, onCommittedTransition: () => {},
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      resolveMaterializationHost: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => id === actionDefinition.id ? freezeWorkflowActionContractV1(actionDefinition) : null,
      }, admitLeaf: async () => { throw new Error('The starter has no Agent step'); } }),
      execution: { credentials: installed, serverId, serverIdentityId, action,
        machineAdmissionTransport: async () => { throw new Error('The contributed Action owns a separate launch'); },
        resolveExistingSessionConversation: async () => null,
        detachedRun: { actionExecutor: executor, buildActionContext: action.buildContext },
      },
    });
    const journey = inHome(() => coordinate({ runId, attempt: 0, expectedRevision: 0,
      accountCurrentness, ...(origin === 'direct' ? { acceptedEnvelope } : {
        automationId, causeWorkDepth: 0, automationCause: cause,
        automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: occurrence }),
        triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
            eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
          definition: { v: 1, sourceInstanceId, displayLabel: 'GitHub assignment', filter: null,
            maximumObservationAgeMs: 60_000, sourceConfig: {}, defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
        })),
        definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: starter.definition, approvalProfileId: 'builtin:full-trust',
          workspace: { directory: workspace.directory }, executionTarget: { kind: 'session' } } }),
      }),
    }));
    await Promise.race([Promise.all([question.promise, held.promise]), journey.then(result => {
      throw new Error(`The Run ended without a pending Fix question: ${JSON.stringify(result)}`);
    })]);
    expect(questions).toHaveLength(1);
    expect(stored).toMatchObject({ status: 'open', qualifiedActionId: actionDefinition.id, executionOriginV1: { accountId } });
    expect(launches).toEqual([]);
    const replay = await inHome(() => executor.execute('approval.request.decide',
      { artifactId, decision },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId }));
    expect(replay, JSON.stringify({ replay, launches, fixInputs, handlerError, handlerResult, actionCalls })).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
    const finished = await journey;
    expect(questions).toHaveLength(1);
    if (decision === 'approve') {
      expect(launches).toEqual([expect.objectContaining({ permissionMode: 'default', workspaceWrites: 'ask' })]);
      expect(fixInputs).toEqual([expect.objectContaining({ sessionId: 'assigned-issue-fix', message: expect.stringMatching(/fix/i) })]);
      expect(finished).toMatchObject({ state: 'succeeded' });
      expect(taskRows.get('todo.assigned-task')?.value).toMatchObject({ id: 'assigned-task' });
      // A fresh Task detail must open the Workflow that started the work, including after Ask was answered.
      if (taskReadContext === undefined) throw new Error('Expected the Fix step to open the Task source');
      const reopened = await getInternalTask({ v: 1, instance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured,
        localRef: internalTaskLocalRefV1('assigned-task'),
      }, {
        ...taskReadContext,
        signal: new AbortController().signal,
      });
      expect(reopened).toMatchObject({ kind: 'present' });
      expect(reopened.kind === 'present' && readInternalTaskDetailDataV1(reopened.detailData)).toMatchObject({
        startedByWorkflowRunId: runId,
      });
    } else {
      expect(launches).toEqual([]);
      expect(fixInputs).toEqual([]);
    }
  });
});
