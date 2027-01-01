import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nacl from 'tweetnacl';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowActionFieldBindingV1';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';
import * as identityStore from '@/daemon/identity/store';
import { EnvironmentSecretAdmissionRequestV1Schema } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { DeploymentTransitionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBindingsSetStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { PluginAccountStorageMutationRequestV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretCreateInputV1Schema, SharedSavedSecretDeleteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SavedSecretResourceMaterialsResponseV1Schema, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { DeploymentEnvironmentCreateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
    openWorkflowCheckpointStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 }
    from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountCredentialHealthPatchV4Schema,
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema,
    sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import * as supabase from '../../../../../packages/plugins/deployment-supabase/src/index';
import * as neon from '../../../../../packages/plugins/deployment-neon/src/index';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { admitDeploymentTargetRoleForHost } from '@/deployments/targets/admitDeploymentTargetRoleForHost';
import { createDeploymentTargetRoleAdmissionFixture } from '@/deployments/targets/deploymentTargetRoleAdmission.testkit';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { createWorkflowDataPluginRuntimeFixture } from '@/deployments/targets/workflowDataPluginRuntime.testkit';
import { prepareWorkflowDataCreationResultCapture, readSuiteDatabaseSetupRefusal, WorkflowDataCreationResultSchema } from '@/deployments/targets/workflowDataCreationResult';
import { createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader,
    listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { DurableWorkflowCoordinatorStore } from './production';
import { WorkflowRuntimeInterruption, createWorkflowCoordinator, workflowInvocationKey, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { buildWorkflowActionContext } from './workflowActionContext';
import { accountSettingsParse, ApprovalRequestV2Schema, TargetActionApprovalRequestV1Schema,
    type TargetActionApprovalRequestV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { admitTargetActionApprovalTransition, settleTargetActionApprovalReplayInputs }
    from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { DeploymentDeployInputV1Schema, DeploymentEnvironmentGetResultV1Schema, DeploymentTargetLinkInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/deployment-protocol';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { resolveDeploymentPreviewWorkflowSourceForHost } from '@/deployments/previewWorkflowSourceForHost';
import { AutomationEventAdmitDefinitionSelectorV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WorkflowActionInputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createProjectFiniteAction, type ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { createPythonPtyRelayProvider } from '@/terminal/pty/pythonRelay';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createProjectServiceRecoveryStore, projectServiceOccurrenceIdentity } from '@/plugins/runtime/invocation/services/projectServiceRecoveryStore';
import { createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { createProjectServiceDeclarationStarter } from '@/daemon/local/services/launch/projectDeclarations';
import { discoverLocalServiceRunTargets } from '@/daemon/local/services/launch/runTargets';
import { createLocalServiceLauncherFeed } from '@/daemon/local/services/launch/feed';
import { createLocalServiceLauncherRoutes } from '@/daemon/local/services/launch/routes';
import { createLocalServiceLauncherHistoryStore } from '@/daemon/local/services/launch/leaves';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServicePreviewRegistry } from '@/daemon/local/services/preview/registry';
import { createLocalServicesDaemonRuntimeActionExecutor } from '@/daemon/local/services/actions/runtimeActionExecutor';
import { createLocalServicesDaemonFeatureGate } from '@/daemon/local/services/featureGate';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { readSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { reserveEphemeralPort } from '@/testkit/http/portUtils';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

// Node's provider HTTP uses Undici; share the fixture boundary with portable fetch.
vi.mock('undici', async importOriginal => ({
    ...await importOriginal<typeof import('undici')>(),
    fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
}));

// The headless suite fixture does not mount native alert presentation.
vi.mock('../../../../ui/sources/components/workflows/presentation/workflowPostWriteNotice', () => ({
    publishWorkflowPostWriteFailure() {},
    publishWorkflowScheduleOlderVersionNotice() {},
}));

const fetchLocalFixture = globalThis.fetch;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Only Home persistence and vendor HTTP are replaced. The public Account
 * artifact loader, reviewed child, Action executor and durable coordinator run. */
describe('Workflow preview data creation capture composition', () => {
    it.each([{ plugin: supabase, folder: 'deployment-supabase' }, { plugin: neon, folder: 'deployment-neon' }])(
        'keeps branch creation and deletion discoverable on their supported surfaces: $folder', async ({ plugin, folder }) => {
            const accountId = 'account-A', origin = 'https://data-surface-home.test';
            const app = fastify();
            await registerAuthoredAccountActionRelease(app, accountId, { primary: { manifest: plugin.manifest,
                projectRoot: resolve(import.meta.dirname, `../../../../../packages/plugins/${folder}`),
                entryPath: resolve(import.meta.dirname, `../../../../../packages/plugins/${folder}/src/index.ts`) } });
            app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
            app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
            app.get('/v1/account/profile', async () => ({ id: accountId }));
            app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
            vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
                if (new URL(String(url)).origin !== origin) throw new Error('Discovery must not call a provider');
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'home' } } });
            });
            await app.ready();
            const restoreHttp = installAxiosFastifyAdapter({ app, origin });
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
            const mounted = await createWorkflowDataPluginRuntimeFixture({ accountExecution: {
                credentials: { token, encryption: null }, serverUrl: origin, serverId: 'home', machineId: 'host',
                isCurrent: async () => true }, resolveCurrentMachineId: () => 'host' });
            try {
                const list: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['listContributedActionDefinitions']> =
                    selection => listRuntimeContributedActionDefinitions(mounted.registry, selection);
                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                    listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list) });
                for (const surface of ['agent', 'cli', 'plugin'] as const) for (const localId of ['branches-create', 'branches-delete']) {
                    const result = await executor.execute('action.spec.get', { id: `${plugin.manifest.id}/actions/${localId}` },
                        { surface, authority: 'account_automation', ...(surface === 'plugin' ? { actionCaller: {
                            kind: 'plugin' as const, pluginId: plugin.manifest.id, contributionLocalId: 'database',
                            materialization: { machineId: 'host', materializationId: `${plugin.manifest.id}-source`, pluginId: plugin.manifest.id },
                        } } : {}) });
                    expect(result, `${surface}/${localId}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
                }
            } finally { await mounted.dispose(); restoreHttp(); await app.close(); }
        });

    const scenarios = [
        { name: 'reports a missing Supabase connection and keeps the branch for Close', providerKind: 'supabase' },
        { name: 'creates Neon with its own password and binds the saved connections before Deploy approval', providerKind: 'neon' },
        { name: 'recovers a reviewed suite child when its frozen Workflow output rejects the receipt', providerKind: 'neon', suiteDatabase: true, approvalSchemaMismatch: true },
        { name: 'fills only the Run child and releases its returned connections at end', providerKind: 'neon', suiteDatabase: true, savedNativeSetup: true, appLifecycle: true, consecutive: true },
        { name: 'stops the app of a saved branch suite after its test fails', providerKind: 'neon', suiteDatabase: true, appLifecycle: true, suiteFailure: true },
        { name: 'stops the app of a saved branch suite on Stop', providerKind: 'neon', suiteDatabase: true, appLifecycle: true, suiteCancel: true },
        { name: 'reports app cleanup failure beside a failed branch suite and still removes its branch and Secrets', providerKind: 'neon', suiteDatabase: true, appLifecycle: true, suiteFailure: true, appCleanupFailure: true },
        { name: 'opens the current link from the saved suite database choice and removes its child after the link changes', providerKind: 'neon', suiteDatabase: true, shortLink: true, savedNativeSetup: true },
        { name: 'opens the current link from the saved copy-data choice and preserves the copied rows', providerKind: 'neon', suiteDatabase: true, shortLink: true, copyData: true, savedNativeSetup: true },
        { name: 'runs the compact create on the brokered Team credential computer', providerKind: 'neon', brokeredCreate: true, shortLink: true, schemaOnlyUnavailable: true },
        { name: 'refuses a compact branch create when its link changes while approval is open', providerKind: 'neon', suiteDatabase: true, shortLink: true, savedNativeSetup: true, askCreate: true, movedDuringAsk: true },
        { name: 'creates from the same compact link after approval', providerKind: 'neon', suiteDatabase: true, shortLink: true, savedNativeSetup: true, askCreate: true },
        { name: 'names the child after the link changes account', providerKind: 'neon', suiteDatabase: true, shortLink: true, savedNativeSetup: true, accountChanged: true },
        { name: 'names the compact child when cleanup loses the deploy right', providerKind: 'neon', suiteDatabase: true, shortLink: true, savedNativeSetup: true, rightLost: true },
        { name: 'names the explicit child when cleanup loses the deploy right', providerKind: 'neon', suiteDatabase: true, savedNativeSetup: true, rightLost: true },
        { name: 'removes two Run children on the same source while their Runs overlap', providerKind: 'neon', suiteDatabase: true, concurrentRun: true, repeatCleanup: true },
        { name: 'deploys the source while the suite branch is open', providerKind: 'neon', suiteDatabase: true, sourceDeploy: true },
        { name: 'cleans up the filled child after a failing test', providerKind: 'neon', suiteDatabase: true, suiteFailure: true },
        { name: 'cleans up the child after cancelling the Run', providerKind: 'neon', suiteDatabase: true, suiteCancel: true },
        { name: 'cancels the Run at the child password reset and removes its resources', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, stopAt: 'reset' },
        { name: 'cancels the Run at the first saved Secret and removes its resources', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, stopAt: 'save' },
        { name: 'unblocks a stopped create when its worker shuts down', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, interruptedCreate: 'shutdown' },
        { name: 'reports an unsettled stopped create when reopening for cleanup', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, interruptedCreate: 'reopen', shortLink: true },
        { name: 'reports that a branch may remain after the stopped create reply is lost', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, lostCreateReply: true, shortLink: true },
        { name: 'saves and removes both Secrets when an authored label is long', providerKind: 'neon', suiteDatabase: true, longLabel: true },
        { name: 'cleans up exact connections after reopening the Run', providerKind: 'neon', suiteDatabase: true, suiteRestart: true },
        { name: 'identifies the specific Secret left behind beside the test failure', providerKind: 'neon', suiteDatabase: true, suiteFailure: true, secretRemovalFailure: true },
        { name: 'names the surviving branch when reset returns 500 and removal is refused after Stop', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, stopAt: 'reset', passwordFailure: true, removalFailure: true },
        { name: 'keeps the stopped reset failure when the branch was proven removed', providerKind: 'neon', suiteDatabase: true, suiteCancel: true, stopAt: 'reset', passwordFailure: true },
        { name: 'reports a failed branch removal beside the test failure', providerKind: 'neon', suiteDatabase: true, suiteFailure: true, removalFailure: true },
        { name: 'releases the one returned Secret after a partial connection save', providerKind: 'neon', suiteDatabase: true, partialSave: true },
        { name: 'refuses a Neon plan without schema-only branching', providerKind: 'neon', suiteDatabase: true, schemaOnlyUnavailable: true },
        { name: 'refuses a Supabase suite test database before calling its API', providerKind: 'supabase', suiteDatabase: true },
        { name: 'removes its Neon branch while the source deploy is running', providerKind: 'neon', terminal: 'succeeded' },
        { name: 'removes its Neon branch after failure', providerKind: 'neon', terminal: 'failed' },
        { name: 'removes its Neon branch after cancellation', providerKind: 'neon', terminal: 'cancelled' },
        { name: 'replays an approved Neon branch delete only for its creating Run', providerKind: 'neon', terminal: 'succeeded', replay: true },
        { name: 'names the Run branch when its open deletion approval is cancelled on restart', providerKind: 'neon', terminal: 'succeeded', replay: true, canceledDelete: true, shortDelete: true },
        { name: 'correlates a grouped branch creation with its Run without authored ids', providerKind: 'neon', terminal: 'succeeded', hostCorrelation: true },
        { name: 'refuses a grouped branch create authored with another Run id', providerKind: 'neon', terminal: 'succeeded', hostCorrelation: true, foreignCreate: true },
        { name: 'allows link teardown after the Run branch becomes current', providerKind: 'neon', terminal: 'succeeded', hostCorrelation: true, linkedBranch: true, shortLink: true, savedNativeSetup: true },
    ] as const;
    const alternateParent = { name: 'selected parent', providerKind: 'neon', suiteDatabase: true,
        shortLink: true, savedNativeSetup: true, selectedParent: 'other-parent-A' } as const;

    const localDocker = process.platform === 'linux' ? process.env.FX16_DOCKER_PATH : undefined;
    it.skipIf(!localDocker).each([
        { name: 'succeeds', providerKind: 'neon', suiteDatabase: true, localDatabase: true },
        { name: 'fails its test', providerKind: 'neon', suiteDatabase: true, localDatabase: true, suiteFailure: true },
        { name: 'stops', providerKind: 'neon', suiteDatabase: true, localDatabase: true, suiteCancel: true },
        { name: 'recovers after restarting', providerKind: 'neon', suiteDatabase: true, localDatabase: true, suiteRestart: true },
    ] as const)('removes a saved local PostgreSQL database when the suite $name', runPreviewCase, 240_000);

    it.each(scenarios)('$name', runPreviewCase);
    it('uses the parent selected in the saved suite', () => runPreviewCase(alternateParent));

    async function runPreviewCase(scenario: (typeof scenarios)[number] | typeof alternateParent
        | Readonly<{ name: string; providerKind: 'neon'; suiteDatabase: true; localDatabase: true;
            suiteFailure?: true; suiteCancel?: true; suiteRestart?: true }>) {
        const localDatabase = 'localDatabase' in scenario;
        const appLifecycle = localDatabase || 'appLifecycle' in scenario;
        const appCleanupFailure = 'appCleanupFailure' in scenario;
        let normalApp: { id: string; port: number; processId: string } | undefined;
        let normalDatabase: { check(): Promise<void>; assertDisposed(runId: string): Promise<void> } | undefined;
        const { providerKind } = scenario;
        const suiteDatabase = 'suiteDatabase' in scenario;
        const suiteFailure = 'suiteFailure' in scenario && scenario.suiteFailure === true;
        const approvalSchemaMismatch = 'approvalSchemaMismatch' in scenario;
        const shortLink = 'shortLink' in scenario;
        const initialization = 'copyData' in scenario ? 'parent-data' : 'parent-schema';
        const concurrentRun = 'concurrentRun' in scenario;
        const askCreate = 'askCreate' in scenario;
        const movedDuringAsk = 'movedDuringAsk' in scenario;
        const rightLost = 'rightLost' in scenario;
        const accountChanged = 'accountChanged' in scenario;
        const shortDelete = 'shortDelete' in scenario;
        const movedParent = 'br-moved-while-asking';
        const sourceDeploy = 'sourceDeploy' in scenario;
        const repeatCleanup = 'repeatCleanup' in scenario;
        const suiteCancel = 'suiteCancel' in scenario && scenario.suiteCancel === true;
        const stopAt = 'stopAt' in scenario ? scenario.stopAt : undefined;
        const consecutive = 'consecutive' in scenario || localDatabase && !suiteFailure && !suiteCancel && !('suiteRestart' in scenario);
        let stopRun: (() => void) | undefined;
        const interruptedCreate = 'interruptedCreate' in scenario ? scenario.interruptedCreate : undefined;
        const lostCreateReply = 'lostCreateReply' in scenario;
        const longLabel = 'longLabel' in scenario;
        const createResponse = interruptedCreate ? {
            started: Promise.withResolvers<AbortSignal>(),
            release: Promise.withResolvers<void>(),
        } : undefined;
        const workerLifetime = new AbortController();
        const invocationSignals = new Map<string, AbortSignal>();
        const savedNames: string[] = [];
        const suiteRestart = 'suiteRestart' in scenario && scenario.suiteRestart === true;
        const removalFailure = 'removalFailure' in scenario;
        const secretRemovalFailure = 'secretRemovalFailure' in scenario;
        const passwordFailure = 'passwordFailure' in scenario;
        const partialSave = 'partialSave' in scenario;
        const schemaOnlyUnavailable = 'schemaOnlyUnavailable' in scenario;
        const terminal = 'terminal' in scenario ? scenario.terminal : undefined;
        const replayDelete = 'replay' in scenario;
        const hostCorrelation = 'hostCorrelation' in scenario;
        const foreignCreate = 'foreignCreate' in scenario;
        const linkedBranch = 'linkedBranch' in scenario;
        const foreignRunId = localDatabase ? randomUUID() : 'c860941f-455e-4320-9c2a-f4d12f750ae0';
        const isNeon = providerKind === 'neon';
        const plugin = isNeon ? neon : supabase;
        const folder = `deployment-${providerKind}`;
        const accountId = suiteDatabase ? 'requester' : 'account-A',
            installedAccountId = suiteDatabase ? 'installed-account' : accountId;
        let runId = localDatabase ? randomUUID() : 'ca00a439-791a-4bde-b332-d310c218799e';
        const origin = 'https://preview-capture-home.test', machineId = 'host';
        const app = fastify();
        const authored = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
            manifest: plugin.manifest,
            projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugins', folder),
            entryPath: resolve(import.meta.dirname, '../../../../../packages/plugins', folder, 'src/index.ts'),
        } });
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const action = { pluginId: plugin.manifest.id, localId: 'branches-create' };
        const actionId = `${action.pluginId}/actions/${action.localId}`;
        const saveActionId = `${action.pluginId}/actions/connections-save`;
        const deleteActionId = `${action.pluginId}/actions/branches-delete`;
        const descriptor = plugin.manifest.contributes.connectedAccountDescriptors?.[0];
        if (!descriptor) throw new Error('Provider credentials declaration required');
        const credentialRef = { service: { pluginId: plugin.manifest.id, localId: descriptor.id }, accountId: 'connected-A' };
        const parentBranchId = isNeon ? 'parent-branch-A' : 'parent-project-A';
        const selectedParent = 'selectedParent' in scenario ? scenario.selectedParent : undefined;
        const parentProjectId = 'root-project-A';
        const provider = DeploymentTargetLinkProviderContentV1Schema.parse({ credentialPrincipal: { kind: 'account', accountId,
            purpose: { consumer: action, purpose: 'deploy-manage' }, target: { kind: 'account', account: credentialRef } },
            providerIdentity: { providerAccountId: 'organization-A', providerResourceId: 'root-project-A', providerEnvironment: parentBranchId },
            providerEnvironment: { kind: 'native', selection: { branchId: parentBranchId } },
            ...('savedNativeSetup' in scenario ? { preparedNative: { projectName: 'from-link' } } : {}) });
        const repository = { kind: 'github' as const, deployment: 'https://forge.example/enterprise', repository: 'owner/app' };
        const event = { id: '17', number: 17, action: 'opened' as const, headSha: 'a'.repeat(40), headRef: 'feature/data', baseRef: 'main',
            baseRepository: repository, headRepository: repository, author: { id: 'contributor', login: 'contributor', kind: 'human' as const } };
        const baseline = createDeploymentEnvironmentDetailV1();
        const template = createDeploymentEnvironmentHeaderV1({ id: 'template-A', serverId: 'home', createdByAccountId: accountId, projectSourceId: 'repository-source',
            owner: { kind: 'account', accountId }, controllerMachineId: machineId, runtimeTargetLinkId: 'template-runtime',
            buildMachineId: machineId, contentArtifactId: 'template-content' });
        const runtime = createDeploymentTargetLinkHeaderV1({ id: 'template-runtime', environmentId: template.id, createdByAccountId: accountId,
            machines: [machineId], members: [{ machineId, installationId: 'installation-host', state: 'active' }],
            contentArtifactId: 'template-runtime-content' });
        const data = createDeploymentTargetLinkHeaderV1({ id: 'template-data', environmentId: template.id, createdByAccountId: accountId,
            role: 'data', targetKind: providerKind, machines: [], members: [], contentArtifactId: 'template-data-content',
            source: { kind: 'plugin', contribution: { pluginId: plugin.manifest.id, localId: 'database' } } });
        // Supabase uses the selected child project's ref as its branch coordinate.
        const content = { ...baseline.content, definition: { kind: 'repository' as const, ref: 'main', compose: {
            path: 'compose.yaml', profiles: [], services: ['app'], primaryService: 'app' } },
            previewTemplate: { v: 1 as const, enabled: true, forkPreviews: 'off' as const, repository,
                runtimeTargetLinkId: runtime.id, domain: null, bindingBlueprints: [], data: [{ kind: 'managed' as const,
                    dataTargetLinkId: data.id, ownership: 'happierManaged' as const, database: 'saved-preview-db',
                    ...(isNeon ? { role: 'preview_owner' } : {}),
                    parentBranchRef: { providerProjectId: parentProjectId, branchId: parentBranchId } }] } };
        const seed = (id: string, kind: string, value: unknown) => authored.artifacts.seed(id,
            encodePlainArtifactStoredContent({ kind, title: 'Preview' }), encodePlainArtifactStoredContent({ body: JSON.stringify(value) }));
        seed(template.contentArtifactId, 'deployment-environment.v1', content);
        seed(runtime.contentArtifactId, 'deployment-target-link.v1', {});
        seed(data.contentArtifactId, 'deployment-target-link.v1', provider);
        type Metadata = Extract<ReturnType<typeof DeploymentEnvironmentGetResultV1Schema.parse>, { ok: true }>;
        const environments = new Map<string, Metadata>([[template.id, DeploymentEnvironmentGetResultV1Schema.parse({
            ok: true, environment: template, targetLinks: [runtime, data] }) as Metadata]]);
        const mutations: string[] = [];
        const receiptRequests: string[] = [];
        app.addHook('onRequest', async request => {
            if (request.url.includes('/receipts') || /\/deployments(?:\?|$)/.test(request.url)) receiptRequests.push(request.url);
        });
        let sourceDuringDeploy: Metadata | undefined;
        const deployCandidateId = 'source-deploy-candidate';
        if (sourceDeploy) {
            seed(deployCandidateId, 'deployment-receipt.v1', createDeploymentReceiptDetailV1().content);
            app.post<{ Params: { environmentId: string } }>('/v1/deployments/environments/:environmentId/deploy', async request => {
                const { actionOperationId, ...body } = request.body as Record<string, unknown>;
                const input = DeploymentDeployInputV1Schema.parse(body);
                expect(actionOperationId).toEqual(expect.any(String));
                expect(request.params.environmentId).toBe(template.id);
                expect(neonRemoved).toBe(false);
                expect(await readdir(projectRoot!)).toContain('child.example.sqlite');
                const current = environments.get(template.id)!;
                const currentRuntime = current.targetLinks.find(link => link.id === runtime.id)!;
                expect(input).toMatchObject({ environmentId: current.environment.id, expectedRevision: current.environment.revision,
                    targetLinkId: currentRuntime.id, expectedTargetLinkRevision: currentRuntime.revision, contentArtifactId: deployCandidateId });
                current.environment.revision++;
                currentRuntime.revision++;
                currentRuntime.activeDeploymentId = 'source-deployment';
                sourceDuringDeploy = structuredClone(current);
                return { ok: true, environmentId: current.environment.id, revision: current.environment.revision,
                    deploymentId: currentRuntime.activeDeploymentId, deploymentRevision: 1, state: 'succeeded' };
            });
        }
        const linkTransitions: Array<ReturnType<typeof DeploymentTransitionInputV1Schema.parse>> = [];
        if (linkedBranch || approvalSchemaMismatch || askCreate) {
            let receipt = createDeploymentReceiptHeaderV1({ id: 'linked-branch-teardown', environmentId: template.id,
                targetLinkId: data.id, operation: 'teardown', requestKey: 'close-linked-branch', actionOperationId: 'close-operation',
                state: 'queued', settledAtMs: undefined, acceptedExecution: { v: 1, controller: { machineId, installationId: 'installation-host' } } });
            let admitted = false;
            app.get('/v1/deployments/receipts/:deploymentId', async () => ({ ok: true, deployment: receipt }));
            app.get('/v1/deployments/environments/:environmentId/deployments', async () => ({ ok: true, items: admitted ? [receipt] : [], nextCursor: null }));
            app.get('/v1/deployments/environments/:environmentId/domains', async () => ({ ok: true,
                environmentId: template.id, revision: template.revision, domains: [], nextCursor: null }));
            app.post<{ Body: { contentArtifactId: string; actionOperationId: string } }>('/v1/deployments/environments/:environmentId/teardown', async request => {
                receipt = { ...receipt, contentArtifactId: request.body.contentArtifactId, actionOperationId: request.body.actionOperationId };
                admitted = true;
                return receiptResult();
            });
            app.post('/v1/deployments/environments/:environmentId/deployments/:deploymentId/transitions', async request => {
                const transition = DeploymentTransitionInputV1Schema.parse(request.body);
                linkTransitions.push(transition);
                receipt = { ...receipt, state: transition.state, revision: receipt.revision + 1 };
                return receiptResult();
            });
            const receiptResult = () => ({ ok: true, environmentId: template.id, revision: template.revision,
                deploymentId: receipt.id, deploymentRevision: receipt.revision, state: receipt.state });
        }
        const homeErrors: { path: string; message: string }[] = [];
        app.addHook('onError', async (request, _reply, error) => { homeErrors.push({ path: request.url, message: error.message }); });
        app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
        app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        app.get('/v1/account/profile', async () => ({ id: accountId, ...(suiteDatabase ? { connectedAccountsV4: [] } : {}) }));
        app.get(`/v1/machines/${machineId}`, async () => ({ machine: {
            id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
            installationId: 'installation-host',
        } }));
        app.post(managedMachineActionEndpointPathV1('machines.managed.list'), async request => {
            if (suiteDatabase && request.body && typeof request.body === 'object' && 'archived' in request.body) {
                expect(request.body).toMatchObject({ homeId: 'srv_preview_home' });
            }
            else expect(request.body).toEqual({ homeId: 'home', enrolledMachineId: machineId });
            return { machines: [] };
        });
        app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
        app.get('/v1/projects/sources/repository-source', async () => ({ ok: true, canManage: true, source: {
            id: 'repository-source', revision: 1, name: 'App', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } }));
        app.get('/v1/projects/repository-source/deployment-defaults', async () => ({ ok: true,
            projectSourceId: 'repository-source', sourceRevision: 1, revision: 0, content: null }));
        app.get<{ Querystring: { previewCompanionOfEnvironmentId?: string } }>('/v1/deployments/environments', async request => ({ ok: true,
            items: [...environments.values()].filter(row => request.query.previewCompanionOfEnvironmentId
                ? row.environment.previewCompanionOfEnvironmentId === request.query.previewCompanionOfEnvironmentId
                : suiteDatabase || row.environment.purpose === 'preview').map(row => row.environment),
            nextCursor: null, coverage: 'complete' }));
        app.get<{ Params: { environmentId: string } }>('/v1/deployments/environments/:environmentId', async request => {
            const found = environments.get(request.params.environmentId);
            if (!found) throw new Error('Unknown fixture environment');
            return found;
        });
        const createdPreview = () => [...environments.values()].find(item => item.environment.purpose === 'preview')!;
        app.post('/v1/deployments/targets/list', async () => ({ ok: true, items: [], nextCursor: null, coverage: 'complete' }));
        app.post('/v1/deployments/environments', async request => {
            const input = DeploymentEnvironmentCreateInputV1Schema.parse(request.body);
            if (!input.firstTargetLink || !input.previewDataTargetLinks?.length) throw new Error('Real host preview bootstrap required');
            const environment = createDeploymentEnvironmentHeaderV1({ id: input.preparedEnvironmentId ?? 'environment-A', serverId: 'home', createdByAccountId: accountId,
                owner: { kind: 'account', accountId }, projectSourceId: input.projectSourceId, controllerMachineId: machineId, revision: 3,
                buildMachineId: input.buildMachineId,
                contentArtifactId: input.contentArtifactId, contentHeaderVersion: input.contentHeaderVersion,
                contentBodyVersion: input.contentBodyVersion, runtimeTargetLinkId: 'preview-runtime', purpose: 'preview',
                previewTemplateEnvironmentId: template.id, previewRepositoryId: 'repository-identity',
                previewPullRequestId: event.id, previewTargetLinkId: runtime.id });
            const childRuntime = createDeploymentTargetLinkHeaderV1({ ...runtime, ...input.firstTargetLink,
                id: 'preview-runtime', environmentId: environment.id, machines: input.firstTargetLink.machines.map(member => member.machineId),
                members: input.firstTargetLink.machines.map(member => ({ ...member, state: 'active' })) });
            const copy = input.previewDataTargetLinks[0]!;
            const { templateDataTargetLinkId: _templateLinkId, expectedTemplateTargetLinkRevision: _templateRevision, ...contentReference } = copy;
            const childData = createDeploymentTargetLinkHeaderV1({ ...data, ...contentReference,
                id: 'preview-data', environmentId: environment.id });
            environments.set(environment.id, { ok: true, environment, targetLinks: [childRuntime, childData] });
            mutations.push('create');
            return { ok: true, environmentId: environment.id, revision: environment.revision, runtimeTargetLinkId: childRuntime.id,
                previewDataTargets: [{ templateDataTargetLinkId: data.id, targetLinkId: childData.id, targetLinkRevision: childData.revision }] };
        });
        app.post<{ Params: { environmentId: string } }>('/v1/deployments/environments/:environmentId/targets', async request => {
            const input = DeploymentTargetLinkInputV1Schema.parse(request.body);
            const current = environments.get(request.params.environmentId);
            if (!current) throw new Error('Missing child');
            expect(input).toMatchObject({ replacesLinkId: 'preview-data', expectedTargetLinkRevision: 1, expectedRevision: 3, role: 'data' });
            const linked = createDeploymentTargetLinkHeaderV1({ ...data, contentArtifactId: input.contentArtifactId,
                contentHeaderVersion: input.contentHeaderVersion, contentBodyVersion: input.contentBodyVersion,
                id: 'preview-data', environmentId: current.environment.id, machines: [], members: [], revision: 2 });
            current.environment = { ...current.environment, revision: current.environment.revision + 1 };
            current.targetLinks = [...current.targetLinks.filter(link => link.id !== input.replacesLinkId), linked];
            mutations.push('link');
            return { ok: true, environmentId: current.environment.id, revision: current.environment.revision,
                targetLinkId: linked.id, targetLinkRevision: linked.revision };
        });
        const projectRoot = suiteDatabase ? await mkdtemp(join(tmpdir(), 'workflow-suite-database-')) : undefined;
        const unrelatedSecretId = '1807780c-4c0f-4226-8782-a823db5cab89';
        const savedResources = new Map<string, SavedSecretResourceMaterialV1>();
        const deletedSecrets: Array<{ resourceId: string; expectedRevision: number }> = [];
        const bindingWrites: Array<ReturnType<typeof DeploymentBindingsSetStorageInputV1Schema.parse>> = [];
        if (isNeon) {
            const keys = await machineSecretGrantTestKeys(new Uint8Array(32).fill(17));
            const installation = { machineId, installationId: 'installation-host', ...keys.wire };
            vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
                installationId: installation.installationId, publicKey: Buffer.from(nacl.sign.keyPair.fromSeed(keys.seed).publicKey).toString('base64url'),
                privateKey: Buffer.from(nacl.sign.keyPair.fromSeed(keys.seed).secretKey).toString('base64url'), createdAt: 1 });
            const kvPath = `/v1/account/plugin-storage/${plugin.manifest.id}`;
            let kv: ReturnType<typeof PluginAccountStorageMutationRequestV1Schema.parse>['content'] = null;
            app.get(kvPath, async () => kv ? { status: 'present', revision: 1, content: kv } : { status: 'absent' });
            app.post(kvPath, async request => {
                const write = PluginAccountStorageMutationRequestV1Schema.parse(request.body);
                expect(write.expectedRevision).toBe('absent');
                expect(kv).toBeNull();
                kv = write.content;
                return { status: 'updated', revision: 1 };
            });
            app.post(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'], async (request, reply) => {
                const secret = SharedSavedSecretCreateInputV1Schema.parse(request.body);
                if (partialSave && secret.displayName === `Suite direct database (${neonBranch.id})`) return reply.code(500).send({ error: 'internal_error' });
                const material = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
                    resourceId: secret.resourceId, encryptionMode: 'plain', storedContent: secret.storedContent, recipientEnvelope: null,
                    entry: { ref: `happier:shared-secret:v1:${secret.resourceId}`, source: 'shared_resource', relationship: 'owner',
                        ownerAccountId: accountId, name: secret.displayName, kind: secret.kind, revision: 1,
                        materialStatus: 'ready', deploymentReferenceState: 'unreferenced',
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                }] }).resources[0]!;
                expect(request.headers.authorization).toBe(`Bearer ${token}`);
                savedResources.set(secret.resourceId, material);
                savedNames.push(secret.displayName);
                if (suiteDatabase && !savedResources.has(unrelatedSecretId)) {
                    savedResources.set(unrelatedSecretId, { ...material, resourceId: unrelatedSecretId,
                        entry: { ...material.entry, name: 'Existing database', ref: `happier:shared-secret:v1:${unrelatedSecretId}` } });
                }
                if (stopAt === 'save' && !mutations.includes('secret-save')) stopRun?.();
                mutations.push('secret-save');
                return { resourceId: secret.resourceId, revision: material.entry.revision };
            });
            app.post(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'], async (request, reply) => {
                const { resourceId, expectedRevision, onlyIfUnshared } = SharedSavedSecretDeleteInputV1Schema.parse(request.body);
                expect(request.headers.authorization).toBe(`Bearer ${token}`);
                expect(onlyIfUnshared).toBe(true);
                const resource = savedResources.get(resourceId);
                expect(resource?.entry.revision).toBe(expectedRevision);
                if (secretRemovalFailure && resource?.entry.name === `Suite direct database (${neonBranch.id})`) {
                    return reply.code(500).send({ error: 'internal_error' });
                }
                deletedSecrets.push({ resourceId, expectedRevision });
                savedResources.delete(resourceId);
                return { resourceId };
            });
            app.get('/v1/account/saved-secrets/resources/materials', async request => {
                expect(request.headers.authorization).toBe(`Bearer ${token}`);
                return { resources: [...savedResources.values()] };
            });
            app.post<{ Params: { environmentId: string } }>('/v1/deployments/environments/:environmentId/secret-launch-admission', async request => {
                EnvironmentSecretAdmissionRequestV1Schema.parse(request.body);
                const current = environments.get(request.params.environmentId)!;
                return { ok: true, grants: [], bindingPreparation: { runtimeInstallations: [installation],
                    ...(current.environment.buildMachineId === installation.machineId ? { buildInstallation: installation } : {}) } };
            });
            app.post<{ Params: { environmentId: string } }>('/v1/deployments/environments/:environmentId/bindings', async request => {
                const current = environments.get(request.params.environmentId)!;
                const bindings = DeploymentBindingsSetStorageInputV1Schema.parse(request.body);
                expect(bindings.expectedRevision).toBe(current.environment.revision);
                bindingWrites.push(bindings);
                current.environment = { ...current.environment, revision: current.environment.revision + 1,
                    contentArtifactId: bindings.contentArtifactId, contentHeaderVersion: bindings.contentHeaderVersion,
                    contentBodyVersion: bindings.contentBodyVersion };
                mutations.push('bind');
                return { ok: true, environmentId: current.environment.id, revision: current.environment.revision };
            });
        }
        const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: credentialRef, status: 'connected', authenticationModeId: 'token',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv', configurationReady: true,
            configurationRevision: 'selected-config', kind: 'token', expiresAt: null, displayName: 'Original provider account', scopes: [] });
        const features = { features: { connectedServices: { enabled: true } }, capabilities: {
            serverIdentity: { serverIdentityId: suiteDatabase ? 'srv_preview_home' : 'home' }, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
        } };
        app.get('/v1/features', async () => features);
        app.get('/v1/features/authenticated', async () => features);
        app.get('/v1/account/entity-rows/connected-accounts/purposes', async () => ({
            status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
        }));
        app.get('/v4/connect/qualified/accounts', async () => ({ service: credentialRef.service, accounts: [profile] }));
        let credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
            ref: credentialRef, authenticationModeId: profile.authenticationModeId, revisionSemantics: profile.revisionSemantics,
            credentialRevision: profile.credentialRevision, configurationRevision: profile.configurationRevision, metadata: { scopes: [] },
            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                payload: { v: 1, values: { token: 'original-A' } }, randomBytes: length => new Uint8Array(length) }),
        });
        const configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
            target: { kind: 'account', ref: credentialRef }, authenticationModeId: profile.authenticationModeId,
            revisionSemantics: profile.revisionSemantics, credentialRevision: profile.credentialRevision,
            configurationRevision: profile.configurationRevision,
            configurationContent: sealQualifiedConnectedAccountContentEnvelope({ kind: 'configuration', accountMode: 'plain',
                payload: { values: isNeon ? { organizationId: 'organization-A' }
                    : { organizationSlug: 'organization-A', projectRef: parentBranchId }, secretRefs: {} },
                randomBytes: length => new Uint8Array(length) }) });
        app.get('/v4/connect/qualified/credential', async () => credential);
        app.get('/v4/connect/qualified/configuration', async () => configuration);
        app.patch('/v4/connect/qualified/credential/health', async request => {
            const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(request.body);
            expect(patch.ref).toEqual(credentialRef);
            expect(patch.expectedCredentialRevision).toBe(credential.credentialRevision);
            expect(patch.expectedConfigurationRevision).toBe(credential.configurationRevision);
            credential = { ...credential, health: patch.health };
            return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse({ success: true,
                credentialRevision: credential.credentialRevision, configurationRevision: credential.configurationRevision });
        });
        const runStorage = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
        app.post<{ Body: { operation: 'get' | 'run-key.census' | 'invocations.get' | 'invocations.current'; runId: string; invocationId?: string } }>(
            WORKFLOW_RUN_STORAGE_HTTP_PATH, async request => {
                expect(['get', 'run-key.census', 'invocations.get', 'invocations.current']).toContain(request.body.operation);
                const stored = runStorage.get(request.body.runId);
                if (!stored) throw new Error('Workflow storage was not initialized');
                return stored.execute(request.body);
            });
        app.addHook('onResponse', async (request, reply) => {
            if (reply.statusCode === 404) homeErrors.push({ path: new URL(request.url, origin).pathname, message: 'route not found' });
        });
        const purposeOwner = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: accountId,
            store: { read: async () => ({ v: 1, bindings: [] }), update: async () => { throw new Error('No preference writes'); },
                subscribe: () => ({ dispose() {} }) }, selectTarget: async () => { throw new Error('No interactive selection'); },
            resolveTarget: createPurposeTargetResolver({ available: true,
                resolveService: async () => ({ service: credentialRef.service, authentication: descriptor.authentication }), listAccounts: async () => [profile] }),
            resolveCredentialRevision: async () => profile.credentialRevision,
            materializeAccount: async request => { request.credentialRevisionBasis?.captureCredentialRevision(profile.credentialRevision!);
                return { kind: 'httpHeaders', headers: { authorization: 'Bearer original-A' } }; },
            projectTargetAccounts: async () => [], assertTargetAccountMaterializable: async () => undefined });
        const sqlite = suiteDatabase ? await import('node:sqlite') : undefined;
        const parentFile = projectRoot && join(projectRoot, 'source.example.sqlite');
        const childFile = projectRoot && join(projectRoot, 'child.example.sqlite');
        if (sqlite && parentFile) {
            const parent = new sqlite.DatabaseSync(parentFile);
            try { parent.exec("CREATE TABLE markers (value TEXT NOT NULL); INSERT INTO markers VALUES ('source-marker')"); }
            finally { parent.close(); }
        }
        const providerRequests: { pathname: string; body: unknown; authorization: string | null }[] = [];
        const neonBranch = { id: 'child-branch-A', project_id: parentProjectId, parent_id: selectedParent ?? parentBranchId,
            name: 'pr-17', default: false, protected: false, current_state: 'ready' };
        const neonParent = { id: parentBranchId, project_id: parentProjectId, name: 'main', default: true,
            protected: true, current_state: 'ready' };
        const neonProject = { id: parentProjectId, name: 'App', org_id: 'organization-A', region_id: 'aws-us-east-2' };
        const neonEndpoint = { id: 'endpoint-child', branch_id: neonBranch.id, type: 'read_write' };
        const neonRole = { name: 'preview_owner', branch_id: neonBranch.id };
        const neonDatabase = { name: 'saved-preview-db', branch_id: neonBranch.id };
        const providerBranch = { ...neonBranch, id: 'existing-provider-branch', name: `preview/${event.headRef}` };
        let existingProviderBranch = false;
        let neonAnnotation: unknown;
        let neonReset = false;
        let neonRemoved = false;
        const otherBranch = { ...neonBranch, id: 'child-branch-B' };
        const otherChildFile = projectRoot && join(projectRoot, 'child-b.example.sqlite');
        let otherAnnotation: unknown;
        let otherRemoved = false;
        const removedRunBranches: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.origin === origin) return Response.json(features);
            if (isNeon && parsed.hostname === 'console.neon.tech') {
                const projectPath = `/api/v2/projects/${parentProjectId}`;
                const branchPath = `${projectPath}/branches/${neonBranch.id}`;
                const otherBranchPath = `${projectPath}/branches/${otherBranch.id}`;
                if (concurrentRun && parsed.pathname === otherBranchPath) {
                    if (otherRemoved) return Response.json({}, { status: 404 });
                    if (init?.method === 'DELETE') {
                        expect(neonRemoved).toBe(false);
                        await rm(otherChildFile!);
                        otherRemoved = true;
                        removedRunBranches.push(otherBranch.id);
                        return Response.json({ operations: [] });
                    }
                    return Response.json({ branch: otherBranch,
                        annotation: { object: { type: 'console/branch', id: otherBranch.id }, value: otherAnnotation } });
                }
                if (init?.method === 'POST' && parsed.pathname === `${projectPath}/branches`) {
                    const body = await new Response(init.body).json();
                    if (rightLost) environments.get(template.id)!.environment.capabilities.deploy = false;
                    if (!movedDuringAsk) expect(body.branch).toMatchObject({ name: shortLink ? expect.stringMatching(/^happier-run-[a-f0-9]{32}$/u) : terminal || suiteDatabase ? 'workflow-data' : 'pr-17', parent_id: selectedParent ?? parentBranchId, init_source: initialization });
                    if (shortLink || terminal) {
                        expect(body.annotation_value).toMatchObject({ 'happier.run': runId });
                        expect(body.annotation_value).not.toHaveProperty('happier.invocation');
                        const source = environments.get(template.id)!;
                        if (linkedBranch) {
                            seed(data.contentArtifactId, 'deployment-target-link.v1', { ...provider, providerResourceOrigin: 'createdBranch',
                                providerIdentity: { ...provider.providerIdentity, providerEnvironment: neonBranch.id },
                                providerEnvironment: { kind: 'native', selection: { branchId: neonBranch.id } } });
                        } else if (shortLink) {
                            source.environment.revision++;
                            const link = source.targetLinks.find(link => link.id === data.id)!;
                            link.revision++;
                            const newParent = 'br-new-parent';
                            link.contentArtifactId = 'moved-data-link-content';
                            seed(link.contentArtifactId, 'deployment-target-link.v1', { ...provider,
                                providerIdentity: { ...provider.providerIdentity, providerEnvironment: newParent },
                                providerEnvironment: { kind: 'native', selection: { branchId: newParent } } });
                        } else {
                            source.environment.revision++;
                            source.targetLinks[1]!.revision++;
                            source.targetLinks[1]!.activeDeploymentId = 'running-source-deploy';
                        }
                        sourceDuringDeploy = structuredClone(source);
                    }
                    if (schemaOnlyUnavailable) {
                        mutations.push('schema-only-refusal');
                        return Response.json({ message: 'parent-schema initialization is not supported on this plan' }, { status: 422 });
                    }
                    const other = concurrentRun && body.annotation_value?.['happier.run'] === foreignRunId;
                    const createdPath = other ? otherChildFile : childFile;
                    if (sqlite && parentFile && createdPath) {
                        expect(body.annotation_value).toMatchObject({ 'happier.run': other ? foreignRunId : runId });
                        const parent = new sqlite.DatabaseSync(parentFile, { readOnly: true });
                        const child = new sqlite.DatabaseSync(createdPath);
                        try {
                            const schema = parent.prepare("SELECT sql FROM sqlite_schema WHERE name = 'markers'").get()?.sql;
                            if (typeof schema !== 'string') throw new Error('Missing source schema');
                            child.exec(schema);
                            if (initialization === 'parent-data') {
                                for (const row of parent.prepare('SELECT value FROM markers').all()) {
                                    child.prepare('INSERT INTO markers VALUES (?)').run(row.value!);
                                }
                            }
                        } finally { child.close(); parent.close(); }
                    }
                    if (other) {
                        expect(await readFile(childFile!)).toBeDefined();
                        otherAnnotation = body.annotation_value;
                        return Response.json({ branch: otherBranch, endpoints: [], operations: [], roles: [], databases: [] }, { status: 201 });
                    }
                    neonAnnotation = body.annotation_value;
                    mutations.push('branch');
                    if (lostCreateReply) {
                        stopRun?.();
                        return Response.json({}, { status: 500 });
                    }
                    if (createResponse) {
                        const signal = init?.signal;
                        if (!signal) throw new Error('Neon fetch has no abort signal');
                        stopRun?.();
                        createResponse.started.resolve(signal);
                        const aborted = Promise.withResolvers<void>();
                        const onAbort = () => aborted.resolve();
                        signal.addEventListener('abort', onAbort, { once: true });
                        try { await Promise.race([createResponse.release.promise, aborted.promise]); }
                        finally { signal.removeEventListener('abort', onAbort); }
                        signal.throwIfAborted();
                        return Response.json({}, { status: 500 });
                    }
                    return Response.json({ branch: neonBranch, endpoints: [neonEndpoint], operations: [],
                        roles: [{ ...neonRole, password: 'provider-parent-fixture' }], databases: [neonDatabase] }, { status: 201 });
                }
                if (init?.method === 'POST' && parsed.pathname === `${branchPath}/roles/${neonRole.name}/reset_password`) {
                    neonReset = true;
                    mutations.push('child-reset');
                    if (stopAt === 'reset') stopRun?.();
                    if (passwordFailure) return Response.json({}, { status: 500 });
                    return Response.json({ role: { ...neonRole, password: 'provider-child-fixture' }, operations: [] });
                }
                if ((terminal || suiteDatabase) && init?.method === 'DELETE' && parsed.pathname === branchPath) {
                    if (neonRemoved) return Response.json({}, { status: 404 });
                    if (removalFailure) return Response.json({}, { status: 403 });
                    if (childFile) await rm(childFile);
                    neonRemoved = true;
                    if (suiteDatabase) removedRunBranches.push(neonBranch.id);
                    mutations.push('branch-delete');
                    return Response.json({ operations: [] });
                }
                if (init?.method === 'GET') {
                    if ((terminal || suiteDatabase) && neonRemoved && parsed.pathname === branchPath) return Response.json({}, { status: 404 });
                    if (parsed.pathname === '/api/v2/organizations/organization-A') return Response.json({ id: 'organization-A', name: 'QA' });
                    if (parsed.pathname === '/api/v2/projects') return Response.json({ projects: [neonProject] });
                    if (parsed.pathname === projectPath) return Response.json({ project: neonProject });
                    if (parsed.pathname === `${projectPath}/branches`) return Response.json({ branches:
                        !parsed.searchParams.has('search') ? [neonParent]
                            : existingProviderBranch ? [providerBranch] : [] });
                    if (existingProviderBranch && parsed.pathname === `${projectPath}/branches/${providerBranch.id}`) {
                        return Response.json({ branch: providerBranch });
                    }
                    if (parsed.pathname === branchPath) return Response.json({ branch: neonBranch,
                        annotation: { object: { type: 'console/branch', id: neonBranch.id }, value: neonAnnotation } });
                    if (parsed.pathname === `${branchPath}/endpoints`) return Response.json({ endpoints: [neonEndpoint] });
                    if (parsed.pathname === `${branchPath}/databases`) return Response.json({ databases: [neonDatabase] });
                    if (parsed.pathname === `${branchPath}/roles`) return Response.json({ roles: [neonRole] });
                    if (parsed.pathname === `${projectPath}/connection_uri`) {
                        expect(parsed.searchParams.get('branch_id')).toBe(neonBranch.id);
                        expect(parsed.searchParams.get('endpoint_id')).toBe(neonEndpoint.id);
                        expect(parsed.searchParams.get('database_name')).toBe('saved-preview-db');
                        expect(parsed.searchParams.get('role_name')).toBe(neonRole.name);
                        mutations.push('connection-read');
                        const password = neonReset ? 'provider-child-fixture' : 'provider-parent-fixture';
                        return Response.json({ uri: `postgresql://${neonRole.name}:${password}@child.example/saved-preview-db` });
                    }
                }
                throw new Error(`Unexpected Neon request ${parsed.pathname}`);
            }
            if (parsed.hostname === 'api.supabase.com' && init?.method === 'GET' && parsed.pathname === `/v1/projects/${parentBranchId}`) {
                return Response.json({ id: parentBranchId, ref: parentBranchId, name: 'App', organization_slug: 'organization-A' });
            }
            if (parsed.hostname === 'api.supabase.com' && init?.method === 'GET' && parsed.pathname === '/v1/branches/child-project-A') {
                return Response.json({ ref: 'child-project-A', status: 'ACTIVE_HEALTHY', postgres_version: '17', postgres_engine: '17',
                    release_channel: 'ga', db_host: 'db.child-project-A.supabase.co', db_port: 5432, db_pass: 'provider-private-echo' });
            }
            if (parsed.hostname === 'api.supabase.com' && init?.method === 'GET'
                && parsed.pathname === '/v1/projects/child-project-A/config/database/pooler') {
                mutations.push('connection-read');
                return Response.json([]);
            }
            if (parsed.hostname !== 'api.supabase.com' || init?.method !== 'POST'
                || parsed.pathname !== '/v1/projects/parent-project-A/branches') throw new Error(`Unexpected vendor request ${parsed.pathname}`);
            mutations.push('branch');
            providerRequests.push({ pathname: parsed.pathname, body: await new Response(init.body).json(),
                authorization: new Headers(init.headers).get('authorization') });
            return Response.json({ id: 'e242cf8e-9562-4e0b-9082-a10ae56879c6', project_ref: 'child-project-A',
                parent_project_ref: 'parent-project-A', name: 'pr-17', persistent: false, with_data: false,
                status: 'CREATING', db_pass: 'provider-private-echo' }, { status: 201 });
        });
        const projectAddress = { workspaceId: 'suite-workspace', serverId: 'home', machineId, rootPath: projectRoot ?? '/unused' };
        const projectWorkspace = { id: projectAddress.workspaceId, serverId: projectAddress.serverId, machineId,
            rootPath: projectAddress.rootPath, createdAtMs: 1, projectKey: 'suite-project' };
        if (suiteDatabase) {
            for (const path of ['/v1/account/project-rows/read', '/v1/account/project-rows/list']) app.post(path, async (request, reply) => {
                const key = { kind: 'workspace-ref', serverId: projectWorkspace.serverId, id: projectWorkspace.id };
                const result = projectAccountRowsReadHttpResponse([{ key, revision: 1,
                    content: { t: 'plain', v: { key, value: projectWorkspace } } }], origin + request.url, request.body);
                return reply.code(result.status).send(result.data);
            });
            app.post('/v1/account/project-trust/read', async () => ({ status: 'absent' }));
            app.get('/v1/account/entity-rows/connected-metadata/presentation', async () => ({ status: 'absent' }));
            app.get('/v1/account/entity-rows/profiles', async () => ({ status: 'listed', rows: [], nextCursor: null,
                complete: true, referenceGuardRevision: 1, transferControl: { status: 'absent' }, diagnostics: [] }));
            app.get('/v1/account/entity-rows/profiles/reference-guard', async () => ({ status: 'ready', revision: 1 }));
            app.get('/v1/account/entity-rows/profiles/transfer', async () => ({ status: 'absent' }));
            for (const path of ['mcp', 'acp', 'provider-connections', 'connected-accounts/configurations', 'remote-hosts',
                'notification-channels', 'prompt-library/registry-sources']) {
                app.get(`/v1/account/entity-rows/${path}`, async () => ({ status: 'absent' }));
            }
            app.post(machinePresetActionEndpointPathV1('machines.presets.list'), async () => ({ kind: 'listed', presets: [] }));
        }
        await app.ready();
        const restoreHttp = installAxiosFastifyAdapter({ app, origin });
        const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: origin,
            machineAdmission: { actorAccountId: accountId, custodianAccountId: installedAccountId },
            snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
                scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [] }, isCurrent: async () => true });
        const mounted = await createWorkflowDataPluginRuntimeFixture({ connectedAccounts: purposeOwner, actionFormConnectedAccounts: purposeOwner,
            accountExecution: { credentials, serverUrl: origin, serverId: 'home', serverIdentityId: 'home', machineId, savedSecretOperationContext: operation, isCurrent: async () => true },
            resolveCurrentMachineId: () => machineId });
        const artifacts = createCredentialedAccountArtifactStore(credentials);
        const open = (id: string) => runWithServerHttpBaseUrl(origin, () => artifacts.read(id, { prepareRecipients: false, includeSharedAudience: false }));
        const fixtureDisposers: Array<() => void | Promise<void>> = [];
        try {
            if ('brokeredCreate' in scenario) {
                const fixture = createDeploymentTargetRoleAdmissionFixture('branches.create');
                const target = { kind: 'account' as const, account: credentialRef };
                const purpose = { consumer: action, purpose: 'deploy-manage' };
                const selection = { source: 'team_resource' as const, resourceId: 'team-neon', deliveryMode: 'brokered' as const };
                const principal = { kind: 'team' as const, teamId: 'team-A', purpose, selection };
                const dataRow = fixture.state.environment.targetLinks[0]!;
                dataRow.targetLink.environmentId = fixture.state.environment.environment.id;
                dataRow.targetLink.source = { kind: 'plugin', contribution: { pluginId: action.pluginId, localId: 'database' } };
                dataRow.targetLink.targetKind = 'neon';
                dataRow.content = { ...provider, credentialPrincipal: principal };
                const contributes = mounted.registry.contributes;
                const bindings = readResolvedActionContribution(contributes, action)?.admittedTarget?.deploymentTargetRoles;
                if (!bindings) throw new Error('Neon branch deployment role is missing');
                const signal = new AbortController().signal;
                const invocationId = 'c860941f-455e-4320-9c2a-f4d12f750ae0';
                const admitted = await admitDeploymentTargetRoleForHost({
                    ...action, bindings, deploymentTargets: contributes.deploymentTargets, executionTarget: 'account',
                    input: { v: 1, environmentId: fixture.state.environment.environment.id,
                        targetLinkId: dataRow.targetLink.id, initialization: 'parent-schema' },
                    purposeAuthorization: { action, purpose, serviceRefs: [credentialRef.service] },
                    context: { surface: 'agent', actionCaller: { kind: 'workflowRun', runId,
                        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
                        executionRunWorkflowRunId: runId, workflowSessionInput: {
                            purpose: 'invocation', runId, invocationRecordId: invocationId,
                        }, signal },
                }, fixture.host);
                if (!admitted?.branchEffect) throw new Error('No branch operands to send to the custodian');
                const lease = purposeOwner.activatePurposeBindings({
                    subject: { kind: 'operation', operationId: invocationId, consumer: action, isCurrent: () => true },
                    purposes: [purpose], bindings: [{ purpose, target }],
                });
                try {
                    // The broker transport delivers the issuer's serialized operands and the admitted Team grant.
                    const result = await mounted.registry.targetActionInvocations.invoke({
                        ...action, input: JSON.parse(JSON.stringify(admitted.branchEffect.input)),
                        surface: 'cli', signal, exactPurposeBindingSubjectId: lease.subjectId,
                        requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint }),
                        brokeredGrant: { teamId: principal.teamId, resourceId: selection.resourceId, purpose,
                            source: { v: 1, kind: 'connected_account', credentialIncarnation: 'inc-A', target } },
                    });
                    expect(result).toMatchObject({ status: 'failed', code: 'deployment_data_schema_only_unavailable' });
                    expect(mutations).toEqual(['schema-only-refusal']);
                } finally { lease.dispose(); }
                return;
            }
            const projectFixture = projectRoot && isNeon && !schemaOnlyUnavailable ? await (async () => {
                const root = projectRoot;
                const port = await reserveEphemeralPort();
                await mkdir(join(root, '.happier'));
                const dockerArgs: string[] = localDatabase ? JSON.parse(process.env.FX16_DOCKER_ARGS ?? '[]') : [];
                const resolveTool = async (name: string) => localDatabase && name === 'docker'
                    ? { executablePath: localDocker!, args: dockerArgs, version: 'test' } : null;
                const environmentIo = createProjectNativeToolchainIoForHost({ resolveTool });
                const normalPort = localDatabase ? await reserveEphemeralPort() : 0;
                const normalConnection = `postgresql://fixture:normal-connection-fixture@127.0.0.1:${normalPort}/fixtures?sslmode=disable`;
                const normalName = `suite-normal-${runId}`;
                const runName = (id: string) => `happier-suite-${createHash('sha256').update(id).digest('hex')}`;
                const runDocker = async (args: string[]) => {
                    const result = await environmentIo.run({ command: localDocker!, cwd: root, args: [...dockerArgs, ...args] });
                    if (result.exitCode !== 0) throw new Error(`Fixture Docker command failed (${args[0]} ${args[1] ?? ''}): ${result.stderr.replaceAll('normal-connection-fixture', '[redacted]')}`);
                    return result.stdout.trim();
                };
                if (localDatabase) {
                    const createRequireForPostgres = createRequire(new URL('../../../../../packages/databases/package.json', import.meta.url));
                    const pgPath = createRequireForPostgres.resolve('pg');
                    await writeFile(join(root, '.env'), `DATABASE_URL=${normalConnection}\n`);
                    await writeFile(join(root, 'compose.yaml'), JSON.stringify({ name: normalName, services: { db: {
                        image: 'postgres:17', container_name: normalName,
                        environment: { POSTGRES_USER: 'fixture', POSTGRES_PASSWORD: 'normal-connection-fixture', POSTGRES_DB: 'fixtures' },
                        ports: [`127.0.0.1:${normalPort}:5432`],
                        healthcheck: { test: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U fixture -d fixtures'], interval: '1s', start_period: '45s' },
                        volumes: ['data:/var/lib/postgresql/data'],
                    } }, volumes: { data: {} } }));
                    const compose = (...args: string[]) => runDocker(['compose', '--project-name', normalName, '--file', 'compose.yaml', ...args]);
                    const fixtureRunIds = consecutive ? [runId, foreignRunId] : [runId];
                    fixtureDisposers.push(async () => {
                        await compose('down', '--volumes');
                        for (const id of fixtureRunIds) {
                            const flag = `label=com.docker.compose.project=${runName(id)}`;
                            const containers = (await runDocker(['ps', '-aq', '--filter', flag])).split(/\s+/u).filter(Boolean);
                            if (containers.length) await runDocker(['rm', '-fv', ...containers]);
                            const volumes = (await runDocker(['volume', 'ls', '-q', '--filter', flag])).split(/\s+/u).filter(Boolean);
                            if (volumes.length) await runDocker(['volume', 'rm', ...volumes]);
                            const networks = (await runDocker(['network', 'ls', '-q', '--filter', flag])).split(/\s+/u).filter(Boolean);
                            if (networks.length) await runDocker(['network', 'rm', ...networks]);
                        }
                    });
                    await compose('up', '--detach', '--pull', 'never', '--wait');
                    const query = (sql: string) => runDocker(['exec', normalName, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'fixture', '-d', 'fixtures', '-c', sql]);
                    await query("CREATE TABLE markers (value text); INSERT INTO markers VALUES ('normal-marker')");
                    const originalContainer = await runDocker(['inspect', '-f', '{{.Id}}', normalName]);
                    const originalVolume = await runDocker(['volume', 'inspect', `${normalName}_data`]);
                    normalDatabase = {
                        async check() {
                            expect(await query('SELECT value FROM markers')).toBe('normal-marker');
                            expect(await runDocker(['inspect', '-f', '{{.Id}}', normalName])).toBe(originalContainer);
                            expect(await runDocker(['volume', 'inspect', `${normalName}_data`])).toBe(originalVolume);
                        },
                        async assertDisposed(id) {
                            const flag = `label=com.docker.compose.project=${runName(id)}`;
                            expect(await runDocker(['ps', '-aq', '--filter', flag])).toBe('');
                            expect(await runDocker(['volume', 'ls', '-q', '--filter', flag])).toBe('');
                            expect(await runDocker(['network', 'ls', '-q', '--filter', flag])).toBe('');
                        },
                    };
                    await writeFile(join(root, 'journey.cjs'), `
                        const { Client } = require(${JSON.stringify(pgPath)});
                        const [mode, port] = process.argv.slice(2);
                        if (mode === 'app') require('node:fs').writeFileSync('app-fixture-entered', 'started');
                        (async () => {
                            if (mode === 'test') {
                                const { existsSync } = require('node:fs');
                                const { setTimeout: delay } = require('node:timers/promises');
                                const deadline = Date.now() + 10_000;
                                while (!existsSync('run-marker-app-ready') && Date.now() < deadline) await delay(50);
                                const response = await fetch('http://127.0.0.1:' + port);
                                if (await response.text() !== 'run-marker') process.exitCode = 4;
                                else if (${suiteFailure}) process.exitCode = 9;
                                return;
                            }
                            if (!process.env.DATABASE_URL) {
                                require('node:fs').writeFileSync('app-fixture-error', 'missing_database_url');
                                process.exit(6);
                            }
                            const normal = new URL(process.env.DATABASE_URL).port === '${normalPort}';
                            if (normal && mode !== 'app') process.exit(3);
                            const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 });
                            await client.connect();
                            try {
                                if (mode === 'migrate') await client.query('CREATE TABLE markers(value text)');
                                else if (mode === 'fill') await client.query("INSERT INTO markers VALUES ('run-marker')");
                                else {
                                    const result = await client.query('SELECT value FROM markers');
                                    const marker = normal ? 'normal-marker' : 'run-marker';
                                    if (result.rows.length !== 1 || result.rows[0].value !== marker) {
                                        require('node:fs').writeFileSync('app-fixture-error', 'unexpected_database_marker');
                                        process.exit(7);
                                    }
                                    const server = require('node:http').createServer((_request, reply) => reply.end(marker));
                                    server.on('error', error => {
                                        require('node:fs').writeFileSync('app-fixture-error', error.code ?? 'server_error');
                                        process.exitCode = 5;
                                    });
                                    server.listen(normal ? 0 : +port, '127.0.0.1', () => {
                                        require('node:fs').writeFileSync(marker + '-app-ready', normal ? String(server.address().port) : marker);
                                    });
                                }
                            } finally { await client.end(); }
                        })().catch(error => {
                            require('node:fs').writeFileSync('app-fixture-error', typeof error.code === 'string' ? error.code : 'unknown');
                            process.exitCode = 5;
                        });
                    `);
                } else await writeFile(join(root, 'journey.cjs'), `
                    const { DatabaseSync } = require('node:sqlite');
                    const { join } = require('node:path');
                    const [mode, port] = process.argv.slice(2);
                    if (mode === 'test') {
                        (async () => {
                            if (${appLifecycle}) {
                                const { existsSync } = require('node:fs');
                                const { setTimeout: delay } = require('node:timers/promises');
                                const deadline = Date.now() + 10_000;
                                while (!existsSync('app-marker') && Date.now() < deadline) await delay(50);
                            }
                            const response = await fetch('http://127.0.0.1:' + port);
                            if (await response.text() !== 'run-marker') process.exitCode = 4;
                            else if (${suiteFailure}) process.exitCode = 9;
                        })().catch(() => { process.exitCode = 5; });
                    } else if (mode === 'app' && !process.env.DATABASE_URL && ${appLifecycle}) {
                        const db = new DatabaseSync(${JSON.stringify(parentFile)}, { readOnly: true });
                        const marker = db.prepare('SELECT value FROM markers').get().value;
                        db.close();
                        const server = require('node:http').createServer((_request, reply) => reply.end(marker === 'source-marker' ? 'normal-marker' : marker));
                        server.listen(0, '127.0.0.1', () => {
                            require('node:fs').writeFileSync('normal-marker-app-ready', String(server.address().port));
                        });
                    } else {
                        const name = new URL(process.env.DATABASE_URL).hostname;
                        if (mode === 'fill' && new URL(process.env.DIRECT_URL).hostname !== name) process.exit(6);
                        const db = new DatabaseSync(join(__dirname, name + '.sqlite'));
                        if (mode === 'fill') {
                            const original = db.prepare('SELECT value FROM markers').all().map(row => row.value);
                            if (JSON.stringify(original) !== JSON.stringify(${JSON.stringify('copyData' in scenario ? ['source-marker'] : [])})) process.exit(8);
                            db.prepare('INSERT INTO markers VALUES (?)').run('run-marker');
                        }
                        else {
                            const values = db.prepare("SELECT value FROM markers WHERE value <> 'source-marker'").all();
                            if (values.length !== 1 || values[0].value !== 'run-marker') process.exit(7);
                            require('node:http').createServer((_request, reply) => reply.end(values[0].value)).listen(+port, '127.0.0.1', () => {
                                require('node:fs').writeFileSync(join(__dirname, 'app-marker'), values[0].value);
                            });
                        }
                        db.close();
                    }
                `);
                const command = (mode: string) => ({ kind: 'command', command: `${JSON.stringify(process.execPath)} journey.cjs ${mode} ${port}` });
                await writeFile(join(root, '.happier/project.json'), JSON.stringify({ version: 1, scripts: {
                    fill: { source: command('fill') }, test: { source: command('test') },
                    ...(localDatabase ? { migrate: { source: command('migrate') } } : {}),
                }, environmentVariables: localDatabase ? [{ name: 'DATABASE_URL', kind: 'config', required: true }] : [
                    { name: 'DATABASE_URL', kind: 'secret', required: false },
                    { name: 'DIRECT_URL', kind: 'secret', required: false },
                ], services: { app: { ...(appLifecycle ? {} : { port }), source: command('app') },
                    ...(localDatabase ? { db: { port: normalPort, source: { kind: 'native', tool: 'compose', file: 'compose.yaml', target: 'db' } } } : {}),
                } }));
                const ptyProvider = createPythonPtyRelayProvider({ env: process.env, platform: process.platform, pythonExecutable: 'python3' });
                if (!ptyProvider) throw new Error('The composed fixture requires a local PTY');
                const terminalSessions = createTerminalPtySessionManager({ ptyProvider, env: process.env, platform: process.platform,
                    config: { bufferMaxBytes: 1_000_000, bufferMaxEvents: 1000, urlParseBufferLimit: 32_768,
                        maxWriteChunkBytes: 16_384, defaultCols: 80, defaultRows: 24 } });
                fixtureDisposers.push(() => terminalSessions.dispose());
                const recoveryPath = join(root, 'service-recovery');
                const recovery = createProjectServiceRecoveryStore(recoveryPath);
                const owner = createManagedServicesOwner({ processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
                    dependencies: Object.freeze({}) as never, resolveScope: scope => scope, projectServiceStateDirectory: recoveryPath });
                mounted.registry.retainProjectManagedServicesOwner!(owner);
                fixtureDisposers.push(() => owner.dispose());
                const signal = new AbortController().signal;
                const machineAdmission = { actorAccountId: accountId, custodianAccountId: installedAccountId, machineId,
                    installationId: 'installation-host', role: 'manage', encryptionMode: 'plain' } as const;
                const requesterSessionBootstrap: AdmittedRequesterSessionBootstrap = {
                    credentials, attribution: { accountId, machineId, serverId: 'home', installationId: 'installation-host' },
                    homeServerIdentityId: 'home', serverHttpBaseUrl: origin, accountEncryptionMode: 'plain',
                    allowNativeAccountCredentials: false, savedSecretOperationContext: operation,
                    accountSettingsContext: createWithheldRequesterAccountSettings(credentials, 1),
                    ensureAccountSettingsCurrent: async () => true, refreshAccountSettings: async () => true,
                    subscribeAccountSettings: () => () => {}, subscribeSessionFollowRules: () => () => {},
                    subscribeConnectedAccounts: () => () => {}, subscribeSessionFollowSources: () => () => {},
                    hasCurrentConnectedAccountChangesObserver: () => true,
                    isCurrent: async () => true, dispose: async () => {}, transferLaunchCleanup: () => {},
                    getBoundSessionId: () => 'person-session', bindRuntimeMachineAdmissionCurrentness: () => {},
                    projectExternalActionAuthorization: async () => null, projectRetainedActionAccountContext: async () => null,
                    bindSession: async () => null, bindExistingSession: async () => null,
                };
                const ingress = { signal, transportRequestId: 'suite-db-fixture', callerAuthority: 'account_automation' as const,
                    machineAdmission, verifyMachineAdmissionCurrent: async () => true,
                    requesterSessionBootstrap, readOwnSessionFolder: async () => root,
                };
                const operationRuntime = createHostActionOperationRuntime({ machineId, custodyBinding: { serverId: 'home', installationId: 'installation-host' },
                    resolveAccountId: async () => accountId });
                const workspaceExecution = createWorkspaceExecutionConfigClientV1({ mode: 'plain', material: null,
                    isCurrent: () => true, randomBytes: length => new Uint8Array(length), transport: {
                        read: async () => ({ status: 'absent' }),
                        mutate: async () => { throw new Error('Unexpected config write'); },
                    } });
                const runtime: ProjectFiniteActionRuntime = { machineId, accountId, credentials, serverId: 'home', serverHttpBaseUrl: origin,
                    isCurrent: async () => true,
                    resolveHostHomeServerIdentityId: async () => 'home',
                    sessionCustody: { accountId, serverId: 'home', serverHttpBaseUrl: origin, isCurrent: async () => true },
                    operationRuntime, terminalSessions, hostEnvironment: localDatabase
                    ? { ...process.env, DATABASE_URL: normalConnection } : appLifecycle ? { ...process.env, DATABASE_URL: undefined } : process.env,
                    successHomeDir: join(root, 'successful-setup'),
                    workerAdmission: createProjectWorkerAdmission({ machineId, admissionDrain: createDaemonAdmissionDrain(),
                        readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: null }, source: 'stored', metadataVersion: 1 }) }),
                    resolveWorkspaceExecutionConfig: async () => workspaceExecution, nativeIo: { resolveTool },
                    environmentIo,
                    requesterIdentity: selectHostRequesterExecutionIdentity({ rpcContext: ingress, hostHomeServerIdentityId: 'home' }),
                    resolveSecretEnvironment: async (bindings, signal) => {
                        if (!bindings) return undefined;
                        const { snapshot, materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials),
                            operationContext: operation, secretReferenceOverlay: bindings, signal });
                        return { accountSettings: snapshot.rawSettings ?? snapshot.settings,
                            settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys, savedSecretMaterializer: materializer,
                            ...(snapshot.savedSecretResources ? { savedSecretResources: snapshot.savedSecretResources } : {}) };
                    },
                };
                const starter = createProjectServiceDeclarationStarter({ resolveRuntime: async () => runtime,
                    acquirePluginRuntime: async () => ({ registry: { projectManagedServices: owner, retirementSignal: signal }, release: async () => {} }) });
                const runTargets = () => discoverLocalServiceRunTargets({ roots: [], acceptedWorkspaceRefs: [projectWorkspace],
                    projectDefinitionAccount: { account: { credentials }, serverHttpBaseUrl: origin } });
                const targets = (await runTargets()).targets;
                const target = targets.find(candidate => 'declaration' in candidate && candidate.declaration.selection.kind === 'manifest'
                    && candidate.declaration.selection.name === 'app');
                const database = targets.find(candidate => 'declaration' in candidate && candidate.declaration.selection.kind === 'manifest'
                    && candidate.declaration.selection.name === 'db');
                if (!target || !('declaration' in target)) throw new Error('Local Service discovery did not expose app');
                const history = createLocalServiceLauncherHistoryStore();
                const feed = createLocalServiceLauncherFeed({ machineId, history, inventoryRegistry: createLocalServiceInventoryRegistry(),
                    previewRegistry: createLocalServicePreviewRegistry(), projectManagedServices: owner, runTargets });
                await feed.refreshRunTargets();
                const launcherRoutes = createLocalServiceLauncherRoutes({ feed, history, ...starter });
                const featureGate = createLocalServicesDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({ status: 'ready',
                    features: FeaturesResponseSchema.parse({ features: { localServices: { enabled: true, inventory: { enabled: true },
                        managed: { enabled: true }, actions: { enabled: true }, launcher: { enabled: true } },
                        browser: { enabled: true, viewTargets: { enabled: true } } }, capabilities: {} }) }) });
                await featureGate.refresh();
                if (appLifecycle && !suiteRestart) {
                    const started = await launcherRoutes.startTarget!({
                        machineId, targetId: target.id, declaration: target.declaration, workspace: projectAddress,
                    }, ingress, { surface: 'cli', serverId: 'home', runtimeActionMachineId: machineId, actionRequestId: randomUUID() });
                    expect(started).toMatchObject({ status: 'succeeded', currentTarget: { kind: 'managed_service' } });
                    if (started.currentTarget?.kind !== 'managed_service') throw new Error('Normal app did not start');
                    const normalAppId = started.currentTarget.managedServiceId;
                    const normalProcess = owner.listProjectServices().find(service => service.instanceId === normalAppId);
                    expect(normalProcess).toBeDefined();
                    const readyFile = join(root, 'normal-marker-app-ready');
                    await expect.poll(async () => {
                        const port = await readFile(readyFile, 'utf8').catch(() => undefined);
                        return port ? 'ready' : {
                            process: normalProcess?.snapshot().state,
                            entered: await readFile(join(root, 'app-fixture-entered'), 'utf8').catch(() => undefined),
                            failure: await readFile(join(root, 'app-fixture-error'), 'utf8').catch(() => undefined),
                            runMarker: Boolean(await readFile(join(root, 'run-marker-app-ready'), 'utf8').catch(() => undefined)),
                        };
                    }, { timeout: 25_000 }).toBe('ready');
                    const [normalRecord] = await recovery.read();
                    if (!normalRecord || normalRecord.runId) throw new Error('Normal app recovery record is missing');
                    normalApp = { id: normalAppId, port: Number(await readFile(readyFile, 'utf8')), processId: normalRecord.process.snapshot.id };
                    expect(await fetchLocalFixture('http://127.0.0.1:' + normalApp.port).then(response => response.text())).toBe('normal-marker');
                }
                return { port, recovery, recoveryPath, target, database: database && 'declaration' in database ? database.declaration.selection : undefined,
                    owner, operationRuntime, ingress, runtimeActionExecute: createLocalServicesDaemonRuntimeActionExecutor({
                    featureGate, ingress, routes: { launcherRoutes } }), projectAction: createProjectFiniteAction(runtime, ingress) };
            })() : undefined;
            const native = createDaemonDeploymentActionDeps({ credentials, serverId: 'home', serverHttpBaseUrl: origin, machineId,
                savedSecretOperationContext: operation, resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                runtime: { async acquire() { throw new Error('Deployment holds before native preflight in this proof'); } },
                ...(linkedBranch || approvalSchemaMismatch || askCreate ? { acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({
                    resolveRuntimeRegistry: async () => mounted.registry }) } : {}) });
            const list: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['listContributedActionDefinitions']> =
                selection => listRuntimeContributedActionDefinitions(mounted.registry, selection);
            let approvalAction: string | undefined;
            let approvalRequest: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
            // Raw deploy intent uses the normal policy hold. Native deploy preflight/execution is a separate composed gate.
            const fixtureHost = { token, credentials, sessionId: '', mode: 'plain', ctx: null,
                serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: origin, runtimeActionMachineId: machineId,
            } satisfies Parameters<typeof createCliActionExecutorHarness>[0];
            const runReaders = new Map<string, ReturnType<typeof createWorkflowRunActionOwner>>();
            let deleteContext: ActionExecutorContext | undefined;
            const targetApprovals = new Map<string, TargetActionApprovalRequestV1>();
            const approvalDiagnostics: string[] = [];
            const readTargetApproval = async (id: string) => targetApprovals.get(id) ?? null;
            const requestedCreateApproval = Promise.withResolvers<string>();
            const writeTargetApproval: NonNullable<Parameters<typeof createTargetActionCurrentIntentAdapter>[0]['update']> =
                async ({ artifactId, request, transition }) => {
                    const previous = await readTargetApproval(artifactId);
                    if (!previous) throw new Error('Approval missing');
                    const admitted = admitTargetActionApprovalTransition(previous, request, transition);
                    if (!admitted.ok) return admitted;
                    targetApprovals.set(artifactId, settleTargetActionApprovalReplayInputs(request));
                    return { ok: true };
                };
            const acquire = async () => {
                const lease = mounted.controller.tryAcquireRuntimeRegistry();
                if (!lease) throw new Error('Fixture registry unavailable');
                // The fixture uses a synthetic Home profile for this mounted Machine.
                return replayDelete ? { ...lease, registry: { ...lease.registry,
                    resolveCurrentPluginApprovalReplayPlacement: async () => ({ serverId: 'home', serverIdentityId: 'home', machineId }),
                } } : lease;
            };
            const requestTargetIntent = createTargetActionCurrentIntentAdapter({
                create: async (request, onReady) => {
                    const artifactId = `target-approval-${targetApprovals.size}`;
                    targetApprovals.set(artifactId, TargetActionApprovalRequestV1Schema.parse(request));
                    onReady?.({ artifactId, request });
                    if (approvalSchemaMismatch || askCreate) requestedCreateApproval.resolve(artifactId);
                    return { artifactId, request };
                },
                read: readTargetApproval,
                update: writeTargetApproval,
            });
            const replay = createDaemonExternalActionContributedApprovalReplay({
                credentials, acquireRuntimeRegistryLease: acquire,
                // Simulate Home's approval-origin currentness read. Each Run's immutable
                // origin has already been created by the Workflow Action executor.
                isApprovalExecutionOriginCurrent: async ({ origin }) => origin.accountId === accountId
                    && origin.caller.kind === 'workflowRun' && [runId, foreignRunId].includes(origin.caller.runId),
                targetActionApprovals: {
                    targetActionApprovalsGet: ({ artifactId }) => readTargetApproval(artifactId),
                    targetActionApprovalsUpdate: writeTargetApproval,
                },
            });
            const saveIntents: string[] = [];
            const operationOutcomes: Array<{ name: string | undefined; exitCode: number | undefined }> = [];
            const makeExecutor = () => createCliActionExecutorHarness(fixtureHost,
            { ...createUnavailableActionTransportDeps(), deploymentAction: native.deploymentAction,
                ...(projectFixture ? {
                    projectAction: projectFixture.projectAction,
                    runtimeActionExecute: projectFixture.runtimeActionExecute,
                    runActionOperation: projectFixture.operationRuntime.runActionOperation,
                } : {}),
                workflowAction: async request => {
                    if (request.actionId === 'workflow.run.invocations.list' || request.actionId === 'workflow.run.invocations.get') {
                        const input = WorkflowActionInputSchemasV1[request.actionId].parse(request.input);
                        const reader = runReaders.get(input.runId);
                        if (!reader) throw new Error('Workflow storage was not initialized');
                        if (request.actionId === 'workflow.run.invocations.list') return reader.execute({
                            actionId: request.actionId, input: WorkflowActionInputSchemasV1[request.actionId].parse(input), context: request.context });
                        return reader.execute({ actionId: request.actionId,
                            input: WorkflowActionInputSchemasV1[request.actionId].parse(input), context: request.context });
                    }
                    throw new Error(`Unexpected Workflow Action ${request.actionId}`);
                },
                managedMachineAction: createAccountServerActionDeps({ token, credentials, serverId: 'home',
                    serverIdentityId: 'home', serverHttpBaseUrl: origin }).managedMachineAction,
                prepareDeploymentEnvironmentCreate: native.prepareDeploymentEnvironmentCreate,
                ...(linkedBranch || approvalSchemaMismatch || askCreate ? { prepareDeploymentTeardown: native.prepareDeploymentTeardown } : {}),
                resolveEnvironmentApprovalScope: native.resolveEnvironmentApprovalScope,
                approvalsCreate: async ({ request }) => {
                    approvalAction = request.actionId;
                    approvalRequest = ApprovalRequestV2Schema.parse(request);
                    return { artifactId: 'preview-deploy-approval' };
                },
                approvalsGet: async ({ artifactId }) => (await readTargetApproval(artifactId)) ?? approvalRequest,
                targetActionApprovalReplay: replay,
                listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
                invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: acquire,
                    requestCurrentIntent: request => {
                        saveIntents.push(request.action.localId);
                        return (replayDelete && request.action.localId === 'branches-delete'
                            || (approvalSchemaMismatch || askCreate) && request.action.localId === 'branches-create')
                            ? requestTargetIntent({ ...request, reportUnavailable: reason => { approvalDiagnostics.push(reason); } })
                            : Promise.resolve({ status: 'approved', fingerprint: request.fingerprint });
                    } }) }).executor;
            let executor = makeExecutor();
            const sourceEnrollment = AutomationEventAdmitDefinitionSelectorV1Schema.parse({ automationId: 'preview-automation',
                triggerId: 'preview-trigger', triggerRevision: 1, sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631' });
            const composePreview = () => resolveDeploymentPreviewWorkflowSourceForHost({
                templateRef: { serverId: 'home', environmentId: template.id }, event,
                occurrenceKey: 'pull-request-17-head-a', executor, credentials, serverHttpBaseUrl: origin,
                sourceEnrollment, readCurrentPullRequest: async ({ event }) => event,
                contributes: mounted.registry.contributes });
            const second = createDeploymentTargetLinkHeaderV1({ ...data, id: 'template-data-B', contentArtifactId: 'template-data-B-content' });
            const secondParent = { providerProjectId: 'parent-project-B', branchId: 'parent-branch-B' };
            seed(second.contentArtifactId, 'deployment-target-link.v1', { ...provider,
                providerIdentity: { ...provider.providerIdentity, providerResourceId: secondParent.providerProjectId,
                    providerEnvironment: secondParent.branchId },
                providerEnvironment: { kind: 'native', selection: { branchId: secondParent.branchId } },
            });
            const firstChoice = content.previewTemplate.data[0]!;
            const secondChoice = { ...firstChoice, dataTargetLinkId: second.id, parentBranchRef: secondParent };
            environments.get(template.id)!.targetLinks.push(second);
            for (const choices of [[firstChoice, secondChoice], [secondChoice, firstChoice]]) {
                seed(template.contentArtifactId, 'deployment-environment.v1', { ...content,
                    previewTemplate: { ...content.previewTemplate, data: choices } });
                const conflicting = await composePreview();
                expect(conflicting.kind === 'available' ? { kind: conflicting.kind } : conflicting)
                    .toEqual({ kind: 'refused', reason: 'deployment_conflict' });
                expect(mutations).toEqual([]);
                expect(providerRequests).toEqual([]);
            }
            if (isNeon) {
                seed(template.contentArtifactId, 'deployment-environment.v1', { ...content,
                    previewTemplate: { ...content.previewTemplate, data: [{ ...firstChoice, ownership: 'providerNative' }] } });
                await expect(composePreview()).resolves.toEqual({
                    kind: 'refused', reason: 'deployment_preview_provider_branch_missing',
                });
                existingProviderBranch = true;
                const native = await composePreview();
                if (native.kind !== 'available') throw new Error(native.reason);
                const link = native.definition.blocks.find(block => block.id === 'preview-data-link-0');
                expect(link).toMatchObject({ input: { provider: { fields: {
                    providerEnvironment: { kind: 'literal', value: { selection: { branchId: providerBranch.id } } },
                } } } });
                expect(native.definition.blocks.some(block => block.id === 'preview-data-0')).toBe(false);
                expect(mutations).toEqual([]);
                existingProviderBranch = false;
            }
            seed(template.contentArtifactId, 'deployment-environment.v1', content);
            const composed = await composePreview();
            if (composed.kind !== 'available') throw new Error(composed.reason);
            const directory = projectRoot ?? (terminal ? process.cwd() : '/repo');
            const workspace = { machineId, directory, checkoutRootPath: directory };
            const literal = (value: Extract<WorkflowActionFieldBindingV1, { kind: 'literal' }>['value']): WorkflowActionFieldBindingV1 => ({ kind: 'literal', value });
            const runInput = { kind: 'input', name: 'runId' } as const;
            const result = (blockId: string, ...path: Array<string | number>): WorkflowActionFieldBindingV1 => ({
                kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path,
            });
            const common = { v: literal(1), serverId: literal('home'), environmentId: literal(template.id),
                expectedRevision: literal(template.revision), targetLinkId: literal(data.id),
                expectedTargetLinkRevision: literal(data.revision), credentialRef: literal(credentialRef),
                credentialPrincipal: literal(provider.credentialPrincipal), providerAccountId: literal('organization-A') };
            const cleanup: WorkflowDefinitionV1 = { ...composed.definition, inputs: [{ name: 'runId', valueType: 'string', required: true }],
                blocks: [{ kind: 'action', id: 'run-create', actionId, input: { ...common, name: literal('workflow-data'), initialization: literal('parent-schema'),
                    providerIdentity: literal(provider.providerIdentity), providerEnvironment: literal(provider.providerEnvironment),
                    correlation: { kind: 'object', fields: { runId: runInput } } } },
                ...(terminal === 'failed' || terminal === 'cancelled' ? [{ kind: 'code' as const, id: 'body-ends',
                    code: terminal === 'failed' ? 'throw new Error("body failed");' : 'return null;', input: [] }] : [])],
                alwaysAtEnd: [{ kind: 'code', id: 'read-create', input: [runInput], code: [
                    'const {invocations:[root]} = await happier.workflow.run.invocations.list({runId: input, parentRecordId: null});',
                    'const {invocations:[creation]} = await happier.workflow.run.invocations.list({runId: input, parentRecordId: root.id, memberOrdinal: "0"});',
                    'return {invocationId: creation.id};',
                ].join('\n') },
                ...(replayDelete ? ['run-delete'] : ['run-delete', 'run-delete-again']).map((id): WorkflowDefinitionV1['blocks'][number] => ({
                    kind: 'action', id, actionId: deleteActionId,
                    input: shortDelete ? { v: literal(1), correlation: { kind: 'object' as const, fields: { runId: runInput, invocationId: result('read-create', 'invocationId') } } }
                      : { ...common, providerIdentity: result('run-create', 'providerIdentity'),
                        providerEnvironment: result('run-create', 'providerEnvironment'), branchId: result('run-create', 'branchId'),
                        correlation: { kind: 'object' as const, fields: { runId: runInput, invocationId: result('read-create', 'invocationId') } } } }))] };
            const grouped: WorkflowDefinitionV1 = { ...cleanup, inputs: [], alwaysAtEnd: [],
                blocks: [{ kind: 'group', id: 'setup', body: [{
                    kind: 'action', id: 'run-create', actionId, input: shortLink ? { v: literal(1), environmentId: common.environmentId!,
                        targetLinkId: common.targetLinkId!, initialization: literal(initialization) } : { ...common, name: literal('workflow-data'),
                        initialization: literal('parent-schema'), providerIdentity: literal(provider.providerIdentity),
                        providerEnvironment: literal(provider.providerEnvironment),
                        ...(foreignCreate ? { correlation: literal({ runId: foreignRunId }) } : {}) },
                }], always: [{
                    kind: 'action', id: 'run-delete', actionId: deleteActionId,
                    input: shortLink ? { v: literal(1), correlation: result('run-create', 'correlation') }
                        : { ...common, providerIdentity: result('run-create', 'providerIdentity'),
                            providerEnvironment: result('run-create', 'providerEnvironment'), branchId: result('run-create', 'branchId'),
                            correlation: result('run-create', 'correlation') },
                }] }] };
            const project = projectAddress;
            const fromSetup = (field: string) => ({
                kind: 'result' as const, producer: { blockId: 'setup', scope: { kind: 'current' as const } }, path: ['run-create', field],
            });
            const removeRunBranch = (id: string) => ({
                kind: 'action' as const, id, actionId: deleteActionId,
                onlyWhen: { kind: 'exists' as const, value: fromSetup('correlation') },
                input: shortLink ? { v: literal(1), correlation: fromSetup('correlation') }
                    : { ...common, providerIdentity: fromSetup('providerIdentity'),
                    providerEnvironment: fromSetup('providerEnvironment'), branchId: fromSetup('branchId'),
                    correlation: fromSetup('correlation') },
            });
            const suite: WorkflowDefinitionV1 = { ...grouped, purpose: 'test',
                blocks: [{ kind: 'group', id: 'setup', purpose: 'setup', body: [
                    { kind: 'action', id: 'run-create', actionId, input: shortLink ? { v: literal(1), environmentId: common.environmentId!,
                        targetLinkId: common.targetLinkId!, initialization: literal(initialization),
                        ...(selectedParent ? { parentBranchId: literal(selectedParent) } : {}) } : { ...common, name: literal('workflow-data'),
                        providerIdentity: literal(provider.providerIdentity), providerEnvironment: literal(provider.providerEnvironment),
                        ...(isNeon ? { purpose: literal('data.connection'), id: literal('database'), audience: literal({}),
                            database: literal(neonDatabase.name), role: literal(neonRole.name),
                            labels: literal({ DATABASE_URL: longLabel ? 'x'.repeat(90) : 'Suite application database', DIRECT_URL: 'Suite direct database' }) }
                            : { withData: literal(false) }) } },
                    ...(projectFixture && !approvalSchemaMismatch ? [{
                        kind: 'action' as const, id: 'fill', actionId: 'projects.script.run',
                        input: { workspace: literal(project), selection: literal({ kind: 'named', name: 'fill' }),
                            environmentBindings: result('run-create', 'environmentBindings') },
                    }, {
                        kind: 'action' as const, id: 'app', actionId: 'localServices.launcher.start',
                        input: { machineId: literal(machineId), workspace: literal(project), targetId: literal(projectFixture.target.id),
                            declaration: literal(projectFixture.target.declaration), environmentBindings: result('run-create', 'environmentBindings') },
                    }] : []),
                ] }, ...(projectFixture && !approvalSchemaMismatch ? [{
                    kind: 'action' as const, id: 'test', actionId: 'projects.script.run',
                    input: { workspace: literal(project), selection: literal({ kind: 'named', name: 'test' }) },
                }] : [])], alwaysAtEnd: [removeRunBranch('remove-data'),
                    ...(repeatCleanup ? [removeRunBranch('retry-remove-data')] : [])] };
            const suiteId = 'c860941f-455e-4320-9c2a-f4d12f750ae1';
            const testId = 'c860941f-455e-4320-9c2a-f4d12f750ae2';
            const revision = { headerVersion: 1, bodyVersion: 1 };
            const selectedTest = suite.blocks.find(block => block.id === 'test');
            let savedSuite: WorkflowDefinitionV1 | undefined;
            if (selectedParent || localDatabase) {
                if (!selectedTest) throw new Error('Expected the suite’s Project test');
                const { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } = await import(
                    '@happier-dev/protocol/workflows/workflowDocumentV1');
                const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import(
                    '../../../../../apps/ui/sources/sync/domains/workflows/workflowAuthoring');
                const { readSuiteStartingState, trySetSuiteTestData } = await import(
                    '../../../../../apps/ui/sources/sync/domains/workflows/workflowSuiteStartingState');
                const title = localDatabase ? 'Local PostgreSQL' : 'Selected branch parent';
                const localChoice = projectFixture?.database && { kind: 'local' as const, service: projectFixture.database,
                    variable: 'DATABASE_URL', scripts: ['migrate', 'fill'] };
                let definition: WorkflowDefinitionV1 = { ...suite, purpose: 'suite', blocks: suite.blocks.map(block => block === selectedTest
                    ? { kind: 'workflow', id: 'check-test', workflowRef: testId, input: {}, onFailure: { then: 'continue' } } : block) };
                if (localDatabase) {
                    const app = definition.blocks.flatMap(block => block.kind === 'group' ? block.body : []).find(block => block.id === 'app');
                    if (!localChoice || !app || app.kind !== 'action') throw new Error('Expected the suite’s app and database declarations');
                    const { environmentBindings: _branch, ...input } = app.input;
                    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: suiteId, name: title,
                        definition: { ...definition, blocks: [{ ...app, input }, ...definition.blocks.slice(1)], alwaysAtEnd: [] } });
                    const write = trySetSuiteTestData(draft, localChoice);
                    if (write.kind !== 'updated') throw new Error(`The saved suite did not accept local data: ${write.reason}`);
                    const validated = validateWorkflowEditorDraft(write.draft);
                    if (!validated.valid || !validated.normalizedDefinition) throw new Error(JSON.stringify(validated.issues));
                    definition = validated.normalizedDefinition;
                }

                const parsed = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1({
                    kind: 'happier.workflow', version: 1, title,
                    definition,
                }));
                if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
                savedSuite = parsed.document.definition;
                const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: suiteId, name: title, definition: savedSuite });
                expect(readSuiteStartingState(reopened).data).toMatchObject(localChoice ?? { kind: 'branch', link: { parentBranchId: selectedParent } });
            }
            const materialize = (definition: WorkflowDefinitionV1) => materializeWorkflowAcceptedSnapshotV1({ definition,
                context: { source: definition === savedSuite ? { kind: 'saved', definitionId: suiteId, revision, savedBy: null } : { kind: 'inline' },
                    inputs: terminal && !hostCorrelation ? { runId } : {}, machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
                    origin: { kind: 'direct', originSessionId: 'person-session', authenticatedStarterV1: {
                        requestRef: 'person-started-preview', requester: { serverId: 'home', accountId } } },
                    authorization: { principal: { kind: 'host' } } }, admission: { kind: 'user' },
                effects: {
                    ...(definition === savedSuite && selectedTest ? { readWorkflowDefinition: async (ref: { kind: string; artifactId?: string }) =>
                        ref.kind === 'artifact' && ref.artifactId === testId ? { sourceKey: testId, definitionId: testId, revision,
                            definition: { ...suite, blocks: [selectedTest], alwaysAtEnd: [] } } : null } : {}),
                    resolveTargetAvailability: async () => true, readActionContract: async id => {
                    const declaration = plugin.manifest.contributes.actions?.find(candidate => id === `${action.pluginId}/actions/${candidate.id}`);
                    if (!declaration) return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id))));
                    const outputSchema = structuredClone(declaration.resultSchema);
                    // The running Account Action recognizes the binding, but an older closed
                    // manifest was used to admit this Run before that manifest refreshed.
                    if (approvalSchemaMismatch && id === actionId && outputSchema?.properties) {
                        Reflect.deleteProperty(outputSchema.properties, 'environmentBindings');
                    }
                    return freezeWorkflowActionContractV1({ ...declaration, outputSchema });
                } } });
            const materialized = await materialize(
                suiteDatabase ? savedSuite ?? suite
                    : hostCorrelation ? grouped : terminal ? cleanup : composed.definition);
            if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
            const accepted = materialized.snapshot;
            const stored = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' },
                hasCleanup: suiteDatabase || terminal !== undefined,
                acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })) });
            runStorage.set(runId, stored);
            const cancellation = terminal === 'cancelled' || suiteCancel ? new AbortController() : undefined;
            if (cancellation) stopRun = () => {
                stored.requestControl('cancel_requested');
                cancellation.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
            };
            const interruption = suiteRestart ? new AbortController() : undefined;
            const readProgress = (row: ReturnType<typeof stored.rows>[number]) => {
                const result = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
                    recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
                    memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt }, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
                if (result.kind !== 'available') throw new Error('Retained progress unavailable');
                return result.content;
            };
            const assertAppDisposed = async () => {
                if (!projectFixture || !normalApp) throw new Error('Normal service fixture is missing');
                const records = await projectFixture.recovery.read();
                expect(records.map(record => record.process.snapshot.id)).toEqual([normalApp.processId]);
                expect(projectFixture.owner.listProjectServices().map(service => service.instanceId)).toEqual([normalApp.id]);
                await expect(fetchLocalFixture('http://127.0.0.1:' + projectFixture.port)).rejects.toThrow();
                expect(await fetchLocalFixture('http://127.0.0.1:' + normalApp.port).then(response => response.text())).toBe('normal-marker');
            };
            const runningAppStep = localDatabase
                ? savedSuite?.blocks.flatMap(block => block.kind === 'group' ? block.body : [block]).find(block =>
                    block.kind === 'action' && block.actionId === 'localServices.launcher.start' && !('runDatabase' in block.input))?.id
                : 'app';
            let overlap: Promise<void> | undefined;
            let actWhileBranchOpen: (() => Promise<void>) | undefined;
            const workflowStorage = { ...stored, execute: async (...args: Parameters<typeof stored.execute>) => {
                const [operation] = args;
                const response = await stored.execute(...args);
                if (actWhileBranchOpen && stored.rows().some(row => row.index.lifecycle === 'completed'
                    && readProgress(row).invocationPath.blockId === 'run-create')) {
                    await (overlap ??= actWhileBranchOpen());
                }
                if ((cancellation || interruption) && (suiteDatabase || operation.operation === 'get' && operation.projection === 'control')
                    && stored.rows().some(row => row.index.lifecycle === 'completed'
                        && (suiteDatabase ? readProgress(row).invocationPath.blockId === (cancellation && appLifecycle ? runningAppStep
                            : localDatabase ? 'create-database-1' : 'run-create') : row.index.parentRecordId === 'root'))) {
                    if (cancellation && !cancellation.signal.aborted) {
                        if (appLifecycle) {
                            await expect.poll(async () => (await projectFixture!.recovery.read()).some(record => record.runId === runId)).toBe(true);
                            await expect.poll(async () => fetchLocalFixture('http://127.0.0.1:' + projectFixture!.port)
                                .then(response => response.text()).catch(() => undefined)).toBe('run-marker');
                        }
                        stored.requestControl('cancel_requested');
                        cancellation.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
                    }
                    if (interruption && !interruption.signal.aborted) interruption.abort('daemon_disconnected');
                }
                return response;
            } };
            const createRunReader = (storage: typeof workflowStorage) => createWorkflowRunActionOwner({
                storage, resolveAccountId: async () => accountId,
                definitions: { get: async () => { throw new Error('No saved Workflow definition is read'); } },
                resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
            });
            runReaders.set(runId, createRunReader(workflowStorage));
            const rootRecordId = 'root';
            const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } };
            const initialize = (storage: typeof stored, runId: string) => storage.execute({ operation: 'initialize', runId, expectedRevision: 0,
                checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint })),
                rootInvocation: { id: rootRecordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
                        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' }, progress: { kind: 'happier.workflow-progress.v1',
                        blockKind: 'root', attempt: '0', invocationPath: { blockId: '$root', scope: [] }, logicalInvocationRecordId: rootRecordId } })) } });
            await initialize(stored, runId);
            const encryption = { witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' as const } };
            const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId,
                checkpoint, encryption, storage: workflowStorage, revision: stored.run().revision });
            const makeCoordinator = (store: DurableWorkflowCoordinatorStore) => createWorkflowCoordinator({
                storageSignal: workerLifetime.signal, store, rootInvocationRecordId: rootRecordId,
                executeStep: async () => { throw new Error('No Session steps'); }, resolveWorkspace: async () => ({ ok: true, workspace }),
                action: { executor, buildContext: async request => {
                    const context: ActionExecutorContext = { ...buildWorkflowActionContext(request), runtimeAccountId: accountId,
                        serverId: 'home', serverIdentityId: 'home', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
                            actions: { 'deployments.deploy': { approvalRequiredSurfaces: ['agent'] }, ...(askCreate ? { [actionId]: { approvalRequiredSurfaces: ['agent'] } } : {}) }, approvalWaivedSurfaces: {
                                'machines.command.run': ['agent'], 'deployments.environments.create': ['agent'], 'deployments.targets.link': ['agent'],
                                ...(suiteDatabase ? { 'projects.script.run': ['agent'], 'localServices.launcher.start': ['agent'],
                                    'localServices.actions.stopManaged': ['agent'] } : {}),
                                'deployments.bindings.set': ['agent'], [saveActionId]: ['agent'],
                                ...(!approvalSchemaMismatch && !askCreate ? { [actionId]: ['agent'] } : {}),
                                ...(!replayDelete ? { [deleteActionId]: ['agent'] } : {}) } }),
                        machineAdmission: { actorAccountId: accountId, custodianAccountId: suiteDatabase ? installedAccountId : accountId, machineId,
                            installationId: 'installation-host', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true,
                        ...(projectFixture ? { requesterSessionBootstrap: projectFixture.ingress.requesterSessionBootstrap } : {}) };
                    if (request.signal) invocationSignals.set(request.invocationRecordId, request.signal);
                    if (replayDelete && request.sourceKey === '$root') deleteContext = context;
                    return context;
                },
                    prepareResultCapture: async id => prepareWorkflowDataCreationResultCapture(id, mounted.registry.contributes),
                    ...(suiteDatabase ? { prepareTargetAction: async (id, _context, setup) => ({
                        definition: (await list({ id })).find(candidate => candidate.id === id) ?? null,
                        captureResult: setup ? undefined : prepareWorkflowDataCreationResultCapture(id, mounted.registry.contributes),
                        ...(setup ? { setupRefusal: readSuiteDatabaseSetupRefusal(id, mounted.registry.contributes) } : {}),
                    }) } : {}),
                    ...(projectFixture ? { observeOperation: async (operation, observation) => {
                        const observed = await projectFixture.operationRuntime.handlers.getV2({ operationId: operation.operationId,
                            waitForTerminal: true, includeSetupReview: true },
                            { ...projectFixture.ingress, signal: observation.signal });
                        if (observed.kind === 'found' && observed.operation.domainRef?.kind === 'projectCommand') {
                            const script = observed.operation.domainRef.script?.name;
                            operationOutcomes.push({ name: script, exitCode: observed.operation.domainRef.exitCode });
                            if (appCleanupFailure && script === 'test') {
                                const names = await readdir(projectFixture.recoveryPath);
                                expect(names).toHaveLength(2);
                                const runRecord = (await projectFixture.recovery.read()).find(record => record.runId === runId);
                                if (!runRecord) throw new Error('Missing Run app recovery record');
                                const name = createHash('sha256').update(projectServiceOccurrenceIdentity(runRecord)).digest('hex') + '.json';
                                const file = join(projectFixture.recoveryPath, name);
                                await rm(file);
                                await mkdir(file); // A real unlink failure while clearing the Run app’s record.
                                fixtureDisposers.push(() => rm(file, { recursive: true, force: true }));
                            }
                            if (accountChanged && script === 'test') {
                                const current = environments.get(template.id)!;
                                const link = current.targetLinks.find(link => link.id === data.id)!;
                                current.environment.revision++;
                                link.revision++;
                                link.contentArtifactId = 'moved-data-link-account';
                                seed(link.contentArtifactId, 'deployment-target-link.v1', { ...provider,
                                    providerIdentity: { ...provider.providerIdentity, providerAccountId: 'organization-B' },
                                });
                            }
                        }
                        if (observed.kind !== 'found') throw new Error('Project operation was not found');
                        return observed.operation;
                    } } : {}),
                    observeRun: async () => { throw new Error('No detached Runs'); } } });
            let coordinator = makeCoordinator(store);
            const runAgainOnSamePort = async () => {
                await rm(join(projectRoot!, localDatabase ? 'run-marker-app-ready' : 'app-marker'));
                runId = foreignRunId;
                neonRemoved = false;
                const again = createWorkflowRunStorageTestkit({ runId, machineId, accountId,
                    origin: { kind: 'direct' }, hasCleanup: true,
                    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })) });
                runStorage.set(runId, again);
                runReaders.set(runId, createRunReader(again));
                await initialize(again, runId);
                const nextStore = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
                    rootRecordId, checkpoint, encryption, storage: again, revision: again.run().revision });
                await expect(makeCoordinator(nextStore).run({ ...accepted, runId })).resolves.toMatchObject({ state: 'succeeded' });
                expect(await readFile(join(projectRoot!, localDatabase ? 'run-marker-app-ready' : 'app-marker'), 'utf8')).toBe('run-marker');
                await assertAppDisposed();
                expect([...savedResources.keys()]).toEqual([unrelatedSecretId]);
                if (localDatabase) {
                    await normalDatabase!.assertDisposed(runId);
                    await normalDatabase!.check();
                } else expect(neonRemoved).toBe(true);
            };
            if (concurrentRun) {
                const otherAccepted = await materialize(grouped);
                if (!otherAccepted.ok) throw new Error(JSON.stringify(otherAccepted.error));
                const otherStored = createWorkflowRunStorageTestkit({ runId: foreignRunId, machineId, accountId,
                    origin: { kind: 'direct' }, hasCleanup: true,
                    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: foreignRunId }, acceptedSnapshot: otherAccepted.snapshot })) });
                runStorage.set(foreignRunId, otherStored);
                runReaders.set(foreignRunId, createRunReader(otherStored));
                await initialize(otherStored, foreignRunId);
                const otherStore = await DurableWorkflowCoordinatorStore.load({ accountId, runId: foreignRunId, parentAttempt: 0,
                    rootRecordId, checkpoint, encryption, storage: otherStored, revision: otherStored.run().revision });
                actWhileBranchOpen = async () => {
                    expect(neonRemoved).toBe(false);
                    const other = await makeCoordinator(otherStore).run({ ...otherAccepted.snapshot, runId: foreignRunId });
                    expect(other).toMatchObject({ state: 'succeeded' });
                    expect(otherRemoved).toBe(true);
                    expect(neonRemoved).toBe(false);
                };
            }
            if (sourceDeploy) {
                actWhileBranchOpen = async () => {
                    const context: ActionExecutorContext = {
                        surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
                        serverId: 'home', serverIdentityId: 'home',
                        presentUserConfirmation: { actionId: 'deployments.deploy' },
                    };
                    const before = await executor.execute('deployments.environments.get', { serverId: 'home', environmentId: template.id }, context);
                    if (!before.ok) throw new Error(before.errorCode);
                    const current = DeploymentEnvironmentGetResultV1Schema.parse(before.result);
                    if (!current.ok) throw new Error(current.error);
                    const link = current.targetLinks.find(link => link.id === runtime.id);
                    if (!link) throw new Error('The saved Environment has no runtime link');
                    const deployed = await executor.execute('deployments.deploy', {
                        serverId: 'home', environmentId: current.environment.id, expectedRevision: current.environment.revision,
                        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: 'deploy-during-suite',
                        contentArtifactId: deployCandidateId, contentHeaderVersion: 1, contentBodyVersion: 1,
                    }, context);
                    expect(deployed).toMatchObject({ ok: true, result: { deploymentId: 'source-deployment', state: 'succeeded' } });
                };
            }
            if (interruption) {
                await expect(coordinator.run({ ...accepted, runId, signal: interruption.signal })).rejects.toThrow(WorkflowRuntimeInterruption);
                expect(neonRemoved).toBe(false);
                expect(savedResources.size).toBe(localDatabase ? 2 : 3);
                const serialized = stored.checkpointEnvelope();
                if (!serialized) throw new Error('The interrupted Run did not retain a checkpoint');
                const opened = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'checkpoint', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(serialized) });
                if (opened.kind !== 'available') throw new Error('Could not reopen the Run checkpoint');
                runReaders.set(runId, createRunReader(workflowStorage));
                executor = makeExecutor();
                coordinator = makeCoordinator(await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId,
                    checkpoint: opened.content, encryption, storage: workflowStorage, revision: stored.run().revision }));
            }
            const expectUncertainCreation = () => {
                const row = stored.rows().find(row => readProgress(row).invocationPath.blockId === 'run-create');
                expect(row?.index.lifecycle).toBe('cancelled');
                expect(row && readProgress(row).reason).toMatchObject({
                    code: 'outcome_unknown', message: expect.stringMatching(/branch may still exist/i),
                });
                expect(row && readProgress(row).reason?.message).toContain(parentProjectId);
                expect(neonRemoved).toBe(false);
                expect(savedResources.size).toBe(0);
            };
            if (createResponse && cancellation) {
                const stopping = coordinator.run({ ...accepted, runId, signal: cancellation.signal });
                // Keep the response pending until the worker signal or the test's release.
                const providerSignal = await Promise.race([
                    createResponse.started.promise,
                    stopping.then(() => { throw new Error('The create did not reach provider HTTP'); }),
                ]);
                try {
                    expect(providerSignal.aborted).toBe(false);
                    if (interruptedCreate === 'shutdown') {
                        workerLifetime.abort();
                        expect(providerSignal.aborted).toBe(true);
                        await expect(stopping).resolves.toMatchObject({ state: 'cancelled' });
                    } else {
                        // Model a new claimant reopening persisted progress before the incumbent can record a reply.
                        const reopened = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
                            rootRecordId, checkpoint, encryption, storage: workflowStorage, revision: stored.run().revision });
                        reopened.cancelCleanup = true;
                        await expect(makeCoordinator(reopened).run({ ...accepted, runId, cancelCleanup: true }))
                            .resolves.toMatchObject({ state: 'cancelled' });
                    }
                    expectUncertainCreation();
                } finally {
                    workerLifetime.abort();
                    createResponse.release.resolve();
                    await stopping.catch(() => undefined);
                }
                return;
            }
            if (cancellation) {
                const stopped = await coordinator.run({ ...accepted, runId, signal: cancellation.signal });
                expect(stopped, JSON.stringify({ stopped, homeErrors, progress: stored.rows().map(row => {
                    const { invocationPath, reason, validationIssues } = readProgress(row);
                    return { id: invocationPath.blockId, lifecycle: row.index.lifecycle, reason, validationIssues };
                }) })).toMatchObject({ state: 'cancelled' });
                // The production claimant reopens the existing Run in cleanup mode.
                expect(stored.rows().find(row => row.index.id === rootRecordId)?.index.lifecycle).toBe('cancel_requested');
                store.cancelCleanup = true;
            }
            const journey = coordinator.run({ ...accepted, runId, ...(cancellation ? { cancelCleanup: true } : {}) });
            const sourceBeforeManualRemoval = approvalSchemaMismatch ? structuredClone(environments.get(template.id)) : undefined;
            const manualContext: ActionExecutorContext = {
                surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
                serverId: 'home', serverIdentityId: 'home', externalActionTarget: { kind: 'machine', machineId },
                machineAdmission: { actorAccountId: accountId, custodianAccountId: installedAccountId, machineId,
                    installationId: 'installation-host', role: 'manage', encryptionMode: 'plain' },
                verifyMachineAdmissionCurrent: async () => true,
                actionsSettings: normalizeActionsSettingsV1(undefined),
            };
            let createApprovalId: string | undefined;
            if (askCreate) {
                const asked = await Promise.race([requestedCreateApproval.promise.then(id => ({ id })), journey.then(result => ({ result }))]);
                if (!('id' in asked)) throw new Error(JSON.stringify({ result: asked.result, approvalDiagnostics, homeErrors }));
                expect(await readTargetApproval(asked.id)).toMatchObject({ status: 'open', approvalInputCustody: 'live_only',
                    detail: expect.stringContaining(`database link ${data.id} (revision ${data.revision})`) });
                expect(mutations).toEqual([]);
                if (movedDuringAsk) {
                    const source = environments.get(template.id)!;
                    source.environment.revision++;
                    const link = source.targetLinks.find(link => link.id === data.id)!;
                    link.revision++;
                    link.contentArtifactId = 'moved-while-asking';
                    seed(link.contentArtifactId, 'deployment-target-link.v1', { ...provider,
                        providerIdentity: { ...provider.providerIdentity, providerEnvironment: movedParent },
                        providerEnvironment: { kind: 'native', selection: { branchId: movedParent } } });
                }
                await replay({ artifactId: asked.id, decision: 'approve', context: manualContext });
                const ended = await journey;
                if (movedDuringAsk) {
                    const create = stored.rows().map(readProgress).find(row => row.invocationPath.blockId === 'run-create');
                    expect(create?.reason?.code).toBe('deployment_conflict');
                    expect(mutations).toEqual([]);
                    return;
                }
                expect(ended).toMatchObject({ state: 'succeeded' });
                expect(neonRemoved).toBe(true);
                return;
            }
            if (approvalSchemaMismatch) {
                createApprovalId = await Promise.race([requestedCreateApproval.promise, journey.then(result => {
                    throw new Error(JSON.stringify({ result, approvalDiagnostics, homeErrors }));
                })]);
                expect(await readTargetApproval(createApprovalId)).toMatchObject({ status: 'open', approvalInputCustody: 'live_only' });
                expect(mutations).toEqual([]);
                // This boundary receives the authenticated decision from the fixture's Home.
                await replay({ artifactId: createApprovalId, decision: 'approve', context: manualContext });
            }
            const outcome = await journey;
            const progress = stored.rows().map(readProgress);
            if (rightLost || accountChanged) {
                const failure = progress.find(row => row.invocationPath.blockId === 'remove-data')?.reason;
                if (accountChanged) expect(outcome).toMatchObject({ state: 'succeeded', completedWithFailures: true });
                expect(failure?.code).toBe(accountChanged ? 'target_mismatch' : 'deployment_access_denied');
                expect(failure?.message).toContain(neonBranch.id);
                expect(failure?.message).toContain('Delete it at the provider');
                expect(neonRemoved).toBe(false);
                return;
            }
            if (createApprovalId) {
                expect(await readTargetApproval(createApprovalId)).toMatchObject({ status: 'executed',
                    execution: { ok: true, result: { branchId: neonBranch.id, environmentBindings: expect.any(Object) } } });
                const creation = stored.rows().find(row => readProgress(row).invocationPath.blockId === 'run-create');
                if (!creation) throw new Error('The Run did not retain the create invocation');
                expect(readProgress(creation)).toMatchObject({ reason: { code: 'schema_mismatch' } });
                expect(readProgress(creation).result).toBeUndefined();
                const capture = readProgress(creation).execution;
                expect(capture?.kind === 'action' && capture.output).toMatchObject({ providerIdentity: { providerEnvironment: neonBranch.id },
                    connectionSave: { status: 'complete', references: [expect.any(Object), expect.any(Object)] } });
                expect(outcome).toMatchObject({ state: 'interrupted', reason: 'schema_mismatch' });
                expect(neonRemoved).toBe(false);
                const teardown = await executor.execute('deployments.teardown', {
                    serverId: 'home', environmentId: template.id, targetLinkId: data.id, expectedRevision: template.revision,
                    expectedTargetLinkRevision: data.revision, requestKey: 'close-linked-branch', reason: 'manual',
                    dataCreation: { runId, invocationId: creation.index.id },
                }, { ...manualContext, actionRequestId: 'close-linked-branch',
                    presentUserConfirmation: { actionId: 'deployments.teardown' },
                    operationAcceptance: { operationId: 'close-operation', accept() {} } });
                expect(teardown, JSON.stringify({ teardown, mutations, homeErrors })).toMatchObject({ ok: true, result: { state: 'succeeded' } });
                expect(neonRemoved).toBe(true);
                expect(linkTransitions).toEqual([expect.objectContaining({ state: 'succeeded',
                    teardownProof: expect.objectContaining({ retainedProviderResource: true }) })]);
                expect(environments.get(template.id)).toEqual(sourceBeforeManualRemoval);
                return;
            }
            if (lostCreateReply) {
                expect(outcome).toMatchObject({ state: 'cancelled' });
                expectUncertainCreation();
                return;
            }
            if (localDatabase) {
                expect(outcome, JSON.stringify({ outcome, homeErrors, progress: progress.map(row => ({
                    blockId: row.invocationPath.blockId, reason: row.reason, issues: row.validationIssues,
                })) })).toMatchObject(suiteCancel ? { state: 'cancelled' }
                    : suiteFailure ? { state: 'failed', reason: 'workflow_tests_failed' } : { state: 'succeeded' });
                await normalDatabase!.check();
                const teardown = stored.rows().find(row => readProgress(row).invocationPath.blockId.startsWith('remove-database'));
                expect(teardown?.index.lifecycle, JSON.stringify({
                    outcome, progress: stored.rows().map(row => {
                        const { invocationPath, reason, validationIssues } = readProgress(row);
                        return { id: invocationPath.blockId, lifecycle: row.index.lifecycle, reason, validationIssues };
                    }),
                })).toBe('completed');
                await normalDatabase!.assertDisposed(runId);
                expect([...savedResources.keys()]).toEqual([unrelatedSecretId]);
                const services = projectFixture?.owner.listProjectServices() ?? [];
                expect(services.map(service => service.instanceId)).toEqual(normalApp ? [normalApp.id] : []);
                if (normalApp) await assertAppDisposed();
                expect(JSON.stringify(progress)).not.toContain('normal-connection-fixture');
                expect(await readFile(join(projectRoot!, 'run-marker-app-ready'), 'utf8')).toBe('run-marker');
                if (consecutive) await runAgainOnSamePort();
                return;
            }
            if (suiteDatabase && (!isNeon || schemaOnlyUnavailable)) {
                expect(outcome).toMatchObject({ state: 'failed' });
                expect(progress.find(row => row.invocationPath.blockId === 'run-create')?.reason?.code).toBe(isNeon
                    ? 'deployment_data_schema_only_unavailable' : 'deployment_data_suite_database_unsupported');
                expect(mutations).toEqual(isNeon ? ['schema-only-refusal'] : []);
                expect(providerRequests).toEqual([]);
                expect(savedResources.size).toBe(0);
                return;
            }
            if (suiteDatabase) {
                expect(outcome, JSON.stringify({ outcome, homeErrors, mutations, saveIntents, progress: progress.map(row => ({
                    blockId: row.invocationPath.blockId, reason: row.reason, issues: row.validationIssues,
                    ...(row.invocationPath.blockId === 'run-create' && row.execution?.kind === 'action'
                        ? { connectionSave: WorkflowDataCreationResultSchema.safeParse(row.execution.output).data?.connectionSave } : {}),
                })) }))
                    .toMatchObject(suiteCancel ? { state: 'cancelled' }
                        : partialSave ? { state: 'failed', reason: 'workflow_not_set_up' }
                        : suiteFailure ? { state: 'failed', reason: 'workflow_tests_failed' } : { state: 'succeeded' });
                const creation = progress.find(row => row.invocationPath.blockId === 'run-create');
                const captured = creation?.execution?.kind === 'action' ? creation.execution.output : undefined;
                if (passwordFailure) {
                    if (removalFailure) {
                        expect(creation?.reason).toMatchObject({
                            code: 'outcome_unknown', message: expect.stringContaining(neonBranch.id),
                        });
                    } else {
                        expect(creation?.reason?.code).toBe('neon_branch_reset_password_unconfirmed');
                    }
                    expect(stored.rows().find(row => readProgress(row).invocationPath.blockId === 'run-create')?.index.lifecycle)
                        .toBe('cancelled');
                    expect(neonRemoved).toBe(!removalFailure);
                    expect(savedResources.size).toBe(0);
                    return;
                }
                if (stopAt) {
                    const removal = progress.find(row => row.invocationPath.blockId === 'remove-data');
                    const leak = JSON.stringify({ mutations, lifecycle: stored.rows().find(row => readProgress(row).invocationPath.blockId === 'run-create')?.index.lifecycle,
                        hasResult: creation?.result !== undefined, capturedConnections: WorkflowDataCreationResultSchema.safeParse(captured).data?.connectionSave,
                        reason: creation?.reason?.code, cleanup: removal?.reason?.code, savedSecrets: savedResources.size });
                    expect(neonRemoved, leak).toBe(true);
                    expect([...savedResources.keys()], leak).toEqual([unrelatedSecretId]);
                    expect(stored.rows().find(row => readProgress(row).invocationPath.blockId === 'run-create')?.index.lifecycle, leak)
                        .toBe('cancelled');
                    expect(WorkflowDataCreationResultSchema.safeParse(captured).success, leak).toBe(true);
                }
                if (longLabel) {
                    const suffix = ` (${neonBranch.id})`;
                    expect(savedNames).toContain('x'.repeat(100 - suffix.length) + suffix);
                }
                if (scenario.name === 'fills only the Run child and releases its returned connections at end') {
                    const actionSignal = (id: string) => {
                        const invocation = stored.rows().find(row => readProgress(row).invocationPath.blockId === id);
                        if (!invocation) throw new Error(`Missing Action ${id}`);
                        return invocationSignals.get(invocation.index.id);
                    };
                    const fillSignal = actionSignal('fill');
                    expect(fillSignal).toBeDefined();
                    expect(actionSignal('remove-data')).toBeDefined();
                    expect(actionSignal('run-create')).not.toBe(fillSignal);
                }
                const referenceCount = partialSave ? 1 : 2;
                expect(captured, JSON.stringify({ mutations, saveIntents, homeErrors, saved: WorkflowDataCreationResultSchema.safeParse(captured).data?.connectionSave })).toMatchObject({ connectionSave: { status: partialSave ? 'partial' : 'complete' } });
                if (!suiteCancel && !partialSave) {
                    const app = progress.find(row => row.invocationPath.blockId === 'app');
                    expect(app?.result).toMatchObject({ status: 'succeeded' });
                    expect(await readFile(join(projectRoot!, 'app-marker'), 'utf8')).toBe('run-marker');
                }
                const checked = progress.find(row => row.invocationPath.blockId === 'test');
                if (suiteFailure) {
                    expect(checked?.reason?.code).toBe('project_command_step_failed');
                    expect(operationOutcomes).toContainEqual({ name: 'test', exitCode: 9 });
                }
                const cleanup = progress.find(row => row.invocationPath.blockId === 'remove-data');
                if (appCleanupFailure) {
                    expect(cleanup?.reason).toMatchObject({ code: 'test_app_cleanup_failed', message: expect.stringContaining('Could not stop the Run’s app') });
                    expect(neonRemoved).toBe(true);
                } else if (removalFailure) expect(cleanup?.reason?.message).toContain(neonBranch.id);
                else if (partialSave || secretRemovalFailure) expect(cleanup?.reason).toMatchObject({ code: 'saved_secret_cleanup_failed' });
                else expect(cleanup?.reason, JSON.stringify({ homeErrors, progress: cleanup, deletedSecrets })).toBeUndefined();
                const saved = WorkflowDataCreationResultSchema.parse(captured).connectionSave!;
                const remaining = saved.references.filter(({ ref }) => {
                    const secret = parseSavedSecretRefV1(ref);
                    return secret.kind === 'shared_resource' && savedResources.has(secret.resourceId);
                });
                if (secretRemovalFailure) {
                    expect(remaining).toHaveLength(1);
                    expect(cleanup?.reason?.message).toContain(remaining[0]!.ref);
                    expect(savedResources.size).toBe(2);
                } else expect([...savedResources.keys()]).toEqual([unrelatedSecretId]);
                const removed = saved.references.filter(reference => !remaining.includes(reference));
                expect(deletedSecrets).toEqual(expect.arrayContaining(removed.map(({ ref, resourceRevision }) => {
                    const secret = parseSavedSecretRefV1(ref);
                    if (secret.kind !== 'shared_resource') throw new Error('Run created non-resource Secret');
                    return { resourceId: secret.resourceId, expectedRevision: resourceRevision };
                })));
                expect(saved.references).toHaveLength(referenceCount);
                expect(deletedSecrets).toHaveLength(referenceCount - (secretRemovalFailure ? 1 : 0));
                const inventory = await executor.execute('deployments.environments.list', { serverId: 'home' }, {
                    surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
                    serverId: 'home', serverIdentityId: 'home',
                });
                expect(inventory).toMatchObject({ ok: true, result: { items: [expect.objectContaining({ id: template.id })] } });
                if (shortLink) expect(environments.get(template.id)).toEqual(sourceDuringDeploy);
                else expect(environments.get(template.id)?.targetLinks).toContainEqual(data);
                expect(JSON.stringify(progress)).not.toContain('provider-child-fixture');
                if (sourceDeploy) {
                    expect(sourceDuringDeploy?.targetLinks.find(link => link.id === runtime.id)?.activeDeploymentId).toBe('source-deployment');
                    expect(environments.get(template.id)).toEqual(sourceDuringDeploy);
                }
                if (repeatCleanup) {
                    const retry = progress.find(row => row.invocationPath.blockId === 'retry-remove-data');
                    expect(retry).toBeDefined();
                    expect(retry?.reason).toBeUndefined();
                }
                if (concurrentRun) {
                    expect(removedRunBranches).toEqual([otherBranch.id, neonBranch.id]);
                    expect(await readdir(projectRoot!)).not.toContain('child-b.example.sqlite');
                }
                if (removalFailure) expect(await readdir(projectRoot!)).toContain('child.example.sqlite');
                else expect(await readdir(projectRoot!)).not.toContain('child.example.sqlite');
                const parent = new sqlite!.DatabaseSync(parentFile!, { readOnly: true });
                try { expect(parent.prepare('SELECT value FROM markers').all()).toEqual([{ value: 'source-marker' }]); }
                finally { parent.close(); }
                if (appLifecycle && !appCleanupFailure) await assertAppDisposed();
                if (consecutive) await runAgainOnSamePort();
                return;
            }
            if (hostCorrelation) {
                const diagnostic = JSON.stringify({ outcome, mutations, homeErrors,
                    progress: progress.map(row => ({ block: row.invocationPath.blockId, reason: row.reason, result: row.result })) });
                if (foreignCreate) {
                    expect(progress.find(row => row.invocationPath.blockId === 'run-create'), diagnostic)
                        .toMatchObject({ reason: { code: 'action_forbidden' } });
                    expect(mutations, diagnostic).toEqual([]);
                    return;
                }
                const creation = stored.rows().find(row => progress.some(entry => entry.invocationPath.blockId === 'run-create'
                    && entry.logicalInvocationRecordId === row.index.id));
                if (!creation) throw new Error(diagnostic);
                if (linkedBranch) {
                    expect(progress.find(row => row.invocationPath.blockId === 'run-delete'), diagnostic)
                        .toMatchObject({ reason: { code: 'target_mismatch' } });
                    expect(neonRemoved).toBe(false);
                    const teardown = await executor.execute('deployments.teardown', {
                        serverId: 'home', environmentId: template.id, targetLinkId: data.id, expectedRevision: template.revision,
                        expectedTargetLinkRevision: data.revision, requestKey: 'close-linked-branch', reason: 'manual',
                        dataCreation: { runId, invocationId: creation.index.id },
                    }, { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
                        actionRequestId: 'close-linked-branch', serverId: 'home', serverIdentityId: 'home',
                        externalActionTarget: { kind: 'machine', machineId },
                        machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
                            installationId: 'installation-host', role: 'manage', encryptionMode: 'plain' },
                        verifyMachineAdmissionCurrent: async () => true,
                        actionsSettings: normalizeActionsSettingsV1(undefined),
                        presentUserConfirmation: { actionId: 'deployments.teardown' },
                        operationAcceptance: { operationId: 'close-operation', accept() {} } });
                    expect(teardown, JSON.stringify({ teardown, mutations, homeErrors })).toMatchObject({ ok: true, result: { state: 'succeeded' } });
                    expect(neonRemoved).toBe(true);
                    expect(linkTransitions).toEqual([expect.objectContaining({ state: 'succeeded',
                        teardownProof: expect.objectContaining({ retainedProviderResource: false }) })]);
                    return;
                }
                expect(outcome, diagnostic).toMatchObject({ state: 'succeeded' });
                expect(progress.find(row => row.invocationPath.blockId === 'run-create')?.result, diagnostic)
                    .toMatchObject({ correlation: { runId, invocationId: creation.index.id } });
                expect(neonRemoved, diagnostic).toBe(true);
                expect(environments.get(template.id)).toEqual(sourceDuringDeploy);
                return;
            }
            if (replayDelete) {
                const diagnostic = JSON.stringify({ outcome, mutations, homeErrors, approvalDiagnostics, progress: progress.map(row => ({ block: row.invocationPath.blockId, reason: row.reason })) });
                expect(outcome, diagnostic).toMatchObject({ state: 'paused', reason: 'approval_required' });
                expect(mutations, diagnostic).toEqual(['branch']);
                const [ownerApproval] = [...targetApprovals.keys()];
                const original = ownerApproval && await readTargetApproval(ownerApproval);
                if (!ownerApproval || !original || !deleteContext) throw new Error('Creator Run approval was not retained');
                expect(original).toMatchObject({ status: 'open', executionOriginV1: { caller: { kind: 'workflowRun', runId } } });

                if ('canceledDelete' in scenario) {
                    // Simulate the approval storage update that ends the question when its original caller exits.
                    const canceled = TargetActionApprovalRequestV1Schema.parse({ ...original, status: 'canceled' });
                    expect(admitTargetActionApprovalTransition(original, canceled)).toMatchObject({ ok: true });
                    targetApprovals.set(ownerApproval, settleTargetActionApprovalReplayInputs(canceled));
                    const reopened = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
                        rootRecordId, checkpoint, encryption, storage: workflowStorage, revision: stored.run().revision });
                    await makeCoordinator(reopened).run({ ...accepted, runId });
                    const cleanupFailure = stored.rows().map(readProgress).find(row => row.invocationPath.blockId === 'run-delete')?.reason;
                    expect(mutations).toEqual(['branch']);
                    expect(cleanupFailure?.code).toBe('approval_canceled');
                    if (!shortDelete) expect(cleanupFailure?.message).toContain('workflow-data');
                    expect(cleanupFailure?.message).toContain(neonBranch.id);
                    expect(cleanupFailure?.message).toContain('Delete it at the provider');
                    return;
                }

                // A different accepted Run submits the same branch and creation reference.
                const foreign = await executor.execute('action.invoke', {
                    action: { pluginId: plugin.manifest.id, localId: 'branches-delete' }, input: original.input,
                }, { ...deleteContext, ...buildWorkflowActionContext({ ...accepted, runId: foreignRunId, invocationRecordId: foreignRunId }) });
                expect(foreign, JSON.stringify(foreign)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                const [foreignApproval] = [...targetApprovals.keys()].filter(id => id !== ownerApproval);
                if (!foreignApproval) throw new Error('Foreign Run approval was not retained');
                const decide = (artifactId: string) => executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                    { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId, serverId: 'home' });
                const refused = await decide(foreignApproval);
                expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
                expect(mutations).toEqual(['branch']);

                const approved = await decide(ownerApproval);
                expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed' } });
                expect(await decide(ownerApproval)).toMatchObject({ ok: true, result: { status: 'executed' } });
                expect(mutations).toEqual(['branch', 'branch-delete']);
                expect(environments.get(template.id)).toEqual(sourceDuringDeploy);
                expect(receiptRequests).toEqual([]);
                return;
            }
            if (terminal) {
                const diagnostic = JSON.stringify({ outcome, mutations, homeErrors,
                    progress: progress.map(row => ({ block: row.invocationPath.blockId, reason: row.reason, result: row.result })) });
                expect(mutations, diagnostic).toEqual(['branch', 'branch-delete']);
                expect(progress.filter(row => row.invocationPath.blockId.startsWith('run-delete')).map(row => row.result), diagnostic)
                    .toEqual([expect.objectContaining({ status: 'deleted' }), expect.objectContaining({ status: 'deleted' })]);
                expect(outcome, diagnostic).toMatchObject({ state: terminal });
                expect(sourceDuringDeploy?.targetLinks[1]?.activeDeploymentId).toBe('running-source-deploy');
                expect(environments.get(template.id)).toEqual(sourceDuringDeploy);
                expect(receiptRequests).toEqual([]);
                return;
            }
            if (isNeon) {
                expect([...savedResources.values()].map(material => JSON.stringify(material.storedContent).includes('provider-child-fixture')),
                    'each persisted secret must contain the independently reset child password').toEqual([true, true]);
                expect(outcome, JSON.stringify({ outcome, mutations, homeErrors,
                    progress: progress.map(row => ({ blockId: row.invocationPath.blockId, reason: row.reason })) }))
                    .toMatchObject({ state: 'paused', reason: 'approval_required' });
                expect(approvalAction).toBe('deployments.deploy');
                expect(mutations).toEqual(['create', 'branch', 'child-reset', 'connection-read', 'connection-read',
                    'secret-save', 'secret-save', 'link', 'bind']);
                expect(bindingWrites).toHaveLength(1);
                expect(bindingWrites[0]?.grants).toHaveLength(2);
                const childEnvironment = createdPreview().environment;
                const read = readDeploymentEnvironmentArtifactV1(childEnvironment, await open(childEnvironment.contentArtifactId));
                if (!read.ok) throw new Error('Bound Environment could not be opened');
                const refs = read.content.bindings.flatMap(binding => binding.source.kind === 'secret' ? [binding.source.ref] : []);
                expect(refs).toHaveLength(2);
                expect(new Set(refs)).toEqual(new Set([...savedResources.values()].map(material => material.entry.ref)));
                expect(JSON.stringify(progress).includes('provider-child-fixture')).toBe(false);
                expect(JSON.stringify(progress).includes('provider-parent-fixture')).toBe(false);
                return;
            }
            expect(outcome, JSON.stringify({ outcome, mutations, homeErrors, progress: progress.map(row => ({ blockId: row.invocationPath.blockId,
                reason: row.reason, step: row.execution?.kind })) })).toMatchObject({ state: 'interrupted', reason: 'supabase_preview_database_unavailable' });
            expect(approvalAction).toBeUndefined();
            expect(mutations).toEqual(['create', 'branch', 'link', 'connection-read']);
            expect(await store.read(workflowInvocationKey({ runId, blockId: 'preview-data-save-0', scope: [], attempt: 0 }))).toMatchObject({
                execution: { actionId: saveActionId }, reason: 'supabase_preview_database_unavailable',
            });
            expect(progress.find(row => row.invocationPath.blockId === 'preview-data-bind-0')?.execution).toBeUndefined();
            expect(progress.find(row => row.invocationPath.blockId === 'preview-deploy')?.execution).toBeUndefined();
            expect(providerRequests).toEqual([{ pathname: '/v1/projects/parent-project-A/branches',
                body: { branch_name: 'pr-17', git_branch: event.headRef, persistent: false, with_data: false }, authorization: 'Bearer original-A' }]);
            const captured = progress.find(row => row.invocationPath.blockId === 'preview-data-0')?.execution;
            expect(captured).toMatchObject({ kind: 'action', actionId, input: { environmentId: createdPreview().environment.id, targetLinkId: 'preview-data' },
                output: { kind: 'deployment_data_created', source: { pluginId: supabase.manifest.id, localId: 'database' },
                    deleteAction: { pluginId: supabase.manifest.id, localId: 'branches-delete' },
                    providerIdentity: { providerAccountId: 'organization-A', providerResourceId: 'parent-project-A', providerEnvironment: 'child-project-A' },
                    providerEnvironment: { kind: 'native', selection: { branchId: 'child-project-A' } }, operands: {} } });
            expect(JSON.stringify(captured)).not.toContain('provider-private-echo');
            const child = createdPreview();
            const linked = child.targetLinks.find(link => link.id === 'preview-data')!;
            const actualProvider = readDeploymentTargetLinkArtifactV1(linked, await open(linked.contentArtifactId));
            expect(actualProvider).toMatchObject({ ok: true, content: { credentialPrincipal: provider.credentialPrincipal,
                providerIdentity: { providerAccountId: 'organization-A', providerResourceId: 'parent-project-A', providerEnvironment: 'child-project-A' },
                providerEnvironment: { kind: 'native', selection: { branchId: 'child-project-A' } } } });
            const workflowReads = createWorkflowRunActionOwner({ storage: stored, resolveAccountId: async () => accountId,
                definitions: { get: async () => { throw new Error('No saved Workflow definition is read'); } },
                resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }) });
            const closeReadsNeedAccountMadeRun: unknown[] = [];
            const { executor: closeExecutor } = createCliActionExecutorHarness(fixtureHost,
                { ...createUnavailableActionTransportDeps(), deploymentAction: native.deploymentAction,
                resolveEnvironmentApprovalScope: native.resolveEnvironmentApprovalScope,
                workflowAction: async request => {
                    if (request.actionId !== 'workflow.run.invocations.list') throw new Error('Close reads only captured invocations');
                    closeReadsNeedAccountMadeRun.push(request.context.accountMadeRunContentOnly);
                    return workflowReads.execute({ actionId: request.actionId,
                        input: WorkflowActionInputSchemasV1[request.actionId].parse(request.input), context: request.context });
                } });
            const closed = await resolveDeploymentPreviewWorkflowSourceForHost({
                templateRef: { serverId: 'home', environmentId: template.id }, event: { ...event, action: 'closed' },
                occurrenceKey: 'pull-request-17-closed', executor: closeExecutor, credentials, serverHttpBaseUrl: origin,
                sourceEnrollment, readCurrentPullRequest: async ({ event }) => event,
                contributes: mounted.registry.contributes });
            if (closed.kind !== 'available') throw new Error(closed.reason);
            // Nobody presses anything when a pull request closes.
            expect(closeReadsNeedAccountMadeRun).toEqual([true]);
            const captureIndex = progress.findIndex(row => row.invocationPath.blockId === 'preview-data-0');
            const captureInvocationId = stored.rows()[captureIndex]!.index.id;
            expect(closed.definition.blocks).toMatchObject([
                { actionId: 'deployments.teardown', input: {
                    environmentId: { kind: 'literal', value: child.environment.id },
                    targetLinkId: { kind: 'literal', value: linked.id },
                    expectedRevision: { kind: 'literal', value: 4 },
                    expectedTargetLinkRevision: { kind: 'literal', value: 2 },
                    dataCreation: { kind: 'literal', value: { runId, invocationId: captureInvocationId } },
                    reason: { kind: 'literal', value: 'previewClosed' },
                } },
                { actionId: 'deployments.teardown', input: {
                    environmentId: { kind: 'literal', value: child.environment.id },
                    reason: { kind: 'literal', value: 'previewClosed' },
                } },
                { actionId: 'deployments.environments.delete', input: {
                    environmentId: { kind: 'literal', value: child.environment.id },
                    teardownDeploymentIds: { kind: 'list', items: [
                        { kind: 'result', producer: { blockId: 'data-close-0' }, path: ['deploymentId'] },
                        { kind: 'result', producer: { blockId: 'runtime-close-1' }, path: ['deploymentId'] },
                    ] },
                } },
            ]);
        } finally {
            await mounted.dispose(); restoreHttp(); await app.close();
            for (const dispose of fixtureDisposers.reverse()) await dispose();
            if (projectRoot) await rm(projectRoot, { recursive: true, force: true });
        }
    }
});
