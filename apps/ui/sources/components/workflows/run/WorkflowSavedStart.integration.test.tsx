import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    WorkflowDefinitionGetResultV1Schema,
    WorkflowRunStartRequestV1Schema,
    type WorkflowRunStartRequestV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import {
    WorkflowRunAdmissionPreparationResultV1Schema,
    WorkflowRunRecipientCensusResponseV1Schema,
    WorkflowRunRecipientKeyEnvelopesV1Schema,
} from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { databaseActionLocalIdV1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import {
    openWorkflowAcceptedSnapshotStoredEnvelopeV1,
    parseWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { type AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { t } from '@/text';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { readLastUsedBackendSelection, rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';

// Only network, credentials and platform rendering/loading are replaced. The
// saved Artifact writer/opener, front door, controller and admission stay real.
installDisconnectedServerSocketBoundary();
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { callWorkflowAction } = await import('@/sync/domains/workflows/callWorkflowAction');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { WorkflowEditorHostScreen } = await import('../screens/WorkflowEditorHostScreen');
const { WorkflowEditorBody } = await import('../screens/WorkflowEditorBody');
const { useWorkflowPressedStart } = await import('./useWorkflowPressedStart');
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// DOM painting is external; the host provider, registry and alert/composer custody stay real.
vi.mock('@/utils/web/radixCjs', async () => {
    const boundary = (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock();
    // The SDK's CJS modules retain component identity across every require.
    const dialog = boundary.requireRadixDialog();
    const layer = boundary.requireRadixDismissableLayer();
    const focus = boundary.requireRadixFocusScope();
    return { requireRadixDialog: () => dialog, requireRadixDismissableLayer: () => layer,
        requireRadixFocusScope: () => focus };
});
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
await vi.hoisted(async () => { vi.stubGlobal('React', await import('react')); });
const accountId = 'saved-start-account';
const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
const savedWaitDefinition = createWorkflowDefinitionFixture({ inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'wait',
    document: { text: 'Saved fieldless Wait', references: [], attachments: [] } }] });
const savedQuery = { ownerAccountId: accountId, rowId: '872e965e-95ab-41e1-b5af-e704301b20a2', revision: 1 };
const disposals: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const dispose of disposals.splice(0).reverse()) await dispose();
    machineRpc.mockReset();
    router.spies.push.mockClear();
    vi.unstubAllGlobals();
});

describe('saved editor Start through the real front door and Account admission', () => {
    it.each(['plain', 'e2ee', 'agent', 'shared', 'pressed', 'saved-query', 'saved-query-no-parameters', 'role-no-input', 'role-panel'] as const)('admits the reviewed inline draft bound to a readable %s Artifact', async (fixture) => {
        const mode = fixture === 'e2ee' ? 'e2ee' : 'plain';
        const isRoleStart = fixture === 'role-no-input' || fixture === 'role-panel';
        const isPressed = fixture === 'pressed' || isRoleStart;
        const rememberedTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.opencode } as const;
        const installedAgents = ['claude', 'opencode'] as const;
        const installedTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[installedAgents[0]] } as const;
        const authoredTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
        const isSavedQuery = fixture === 'saved-query' || fixture === 'saved-query-no-parameters';
        const savedQueryAction = isSavedQuery ? PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../../cli/assets/bundled-plugin-manifests/database-workbench.json', import.meta.url),
        )).contributes.actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1)) : undefined;
        const savedQueryInput = {
            operation: { kind: 'literal', value: 'statement.run' },
            mode: { kind: 'literal', value: 'read' },
            ...(fixture === 'saved-query-no-parameters' ? {} : { parameters: { kind: 'literal', value: [] } }),
            savedQuery: { kind: 'literal', value: savedQuery },
        };
        let savedDefinition = fixture === 'agent' || fixture === 'shared' ? WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [{ kind: 'step', id: 'reply', document: { text: 'Reply exactly QA_FIN20_AGENT_READY. Do not use tools, edit files, or run commands.', references: [], attachments: [] },
                execution: { acpSessionModeId: 'default', connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: '00ae5eea-6286-48bc-b82a-30a5f8492864' },
                    'happier.agent.claude/anthropic': { source: 'native' },
                } }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                    modelSelection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' }, updatedAt: 1791577000000 }, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: 'low', updatedAt: 0 } } } }, input: [], result: { kind: 'text' } }],
        }) : savedWaitDefinition;
        if (isSavedQuery) {
            const yaml = await serializeWorkflowDocumentYamlV1({
                kind: 'happier.workflow', version: 1, definition: { version: 1, inputs: [], defaults: {}, blocks: [
                    { kind: 'action', id: 'run-saved-sql', actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: savedQueryInput },
                ] },
            });
            const imported = await parseWorkflowDocumentYamlIngressV1(yaml);
            if (!imported.ok || !savedQueryAction?.inputSchema || !savedQueryAction.resultSchema) throw new Error('Expected the import and bundled Action contract');
            savedDefinition = imported.document.definition;
        }
        if (isRoleStart) savedDefinition = createWorkflowDefinitionFixture({
            defaults: { agentTarget: authoredTarget },
            inputs: fixture === 'role-panel' ? [{ name: 'request', valueType: 'string', required: false, default: 'Review' }] : [],
            blocks: [{ kind: 'step', id: 'reply', execution: { roleId: 'builder' }, input: [], result: { kind: 'text' },
                document: { text: 'Reply with a short summary', references: [], attachments: [] } }],
        });
        // A press beside its name has no draft: it starts what is saved.
        const reviewedDefinition = isPressed || isSavedQuery ? savedDefinition : { ...savedDefinition, blocks: [{ ...savedDefinition.blocks[0],
            document: { text: 'Reviewed unsaved prompt', references: [], attachments: [] } }] };
        vi.stubGlobal('React', React);
        installShippedNativeFrameScheduler();
        const restorePlatform = withPopoverWebGlobals({ frameScheduler: globalThis.requestAnimationFrame });
        disposals.push(async () => restorePlatform());
        if (isRoleStart) {
            const deviceStorage = installLocalStorageMock();
            disposals.push(async () => deviceStorage.restore());
        }
        vi.stubGlobal('Image', class { src = ''; });
        await loadSyncSingletonForTests();
        const secret = new Uint8Array(32).fill(24);
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const credentials = mode === 'plain' ? { token } : { token, secret: Buffer.from(secret).toString('base64url') };
        const material = mode === 'e2ee' ? resolveAccountScopedCryptoMaterialFromCredentials(credentials, true) : null;
        const snapshot = material ? createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }) : null;
        const encryption: AvailableAutomationAccountEncryptionV1 = snapshot
            ? { kind: 'available', material: snapshot, witness: { mode: 'e2ee', version: 1, contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) } }
            : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
        const serverUrl = `https://saved-start-${crypto.randomUUID()}.test`;
        const serverIdentityId = 'srv_saved_workflow_start';
        const recipient = mode === 'e2ee'
            ? await makeSignedAccountResourceRecipient({ recoverySecret: secret, homeId: serverIdentityId, accountId })
            : null;
        const ordinaryCurrentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        const sealingCurrentness = { ...ordinaryCurrentness, ...recipient?.projection };
        const purposes = createConnectedPurposeCatalogHttpBoundary({ mode, material });
        let dispatch: (input: unknown) => Promise<unknown> = async () => { throw new Error('start_fixture_not_ready'); };
        let deliveredRequesterToken: string | undefined;
        const external = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId,
            machineId: 'machine-1', actionId: 'workflow.run.start', tokenEpoch: 0,
            ...(isRoleStart ? { machine: { metadata: createMachineMetadataFixture({
                agentInventory: { checkedAt: 1, installedAgentIds: [...installedAgents] },
            }) } } : {}),
            ...(fixture === 'shared' ? { custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
                accessClass: 'full', installationId: 'saved-start-installation' } : {}),
            ...(mode === 'e2ee' ? { encryption: await createEncryptionFromAuthCredentials(credentials) } : {}),
            execute: (input, context) => {
                deliveredRequesterToken = context.requesterAccountContext.token;
                return dispatch(input);
            }, failure: parseActionExecuteFailure });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: mode });
        const promptLibrary = createPromptLibraryCatalogBoundary();
        const roleCatalogRead = createDeferred<void>();
        const releaseRoleCatalog = createDeferred<void>();
        disposals.push(async () => releaseRoleCatalog.resolve());
        const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
        const account = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
            request: async (url, init) => {
                const requestUrl = new URL(String(url));
                const { pathname: path, search } = requestUrl;
                const handled = await external.handle(requestUrl, init);
                if (handled) {
                    if (fixture !== 'shared' || path !== '/v1/machines/machine-1/access' || !handled.ok) return handled;
                    const access = MachineAccessGrantsListResponseV1Schema.parse(await handled.json());
                    return json(MachineAccessGrantsListResponseV1Schema.parse({
                        ...access, access: { ...access.access, effectiveAccessClass: external.machine.accessClass },
                    }));
                }
                if (path === '/health') return json({});
                if (path === '/v1/features' || path === '/v1/features/authenticated') return json({ features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {
                    accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1' },
                } });
                if (isRoleStart && path === '/v1/account/profile') return json(AccountProfileSchema.parse({ id: accountId }));
                if (path === '/v1/account/encryption') return json({ mode, updatedAt: 0 });
                if (path === '/v2/account/settings') return isRoleStart
                    ? await promptLibrary.handle(path, init)
                    : json({ content: null, version: 0 });
                if (path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return json(sealingCurrentness);
                if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return json(ordinaryCurrentness);
                if (path === '/v3/automations') return json({ automations: [], nextCursor: null });
                if (isRoleStart && path === '/v3/automations/runs/workflow-storage'
                    && JSON.parse(String(init?.body)).operation === 'list') return json({ projection: 'membership', runs: [] });
                const artifactResponse = await artifacts.handle(path + search, init);
                if (artifactResponse) return artifactResponse;
                if (isRoleStart && path.startsWith('/v1/account/entity-rows/prompt-library')) {
                    roleCatalogRead.resolve();
                    await releaseRoleCatalog.promise;
                    return (await promptLibrary.handle(path, init)) ?? json({}, 404);
                }
                const purposeResponse = await purposes.handle(url, init);
                if (purposeResponse) return purposeResponse;
                return json({}, 404);
            } });
        disposals.push(account.dispose);
        if (isRoleStart) {
            await vi.waitFor(() => expect(storage.getState().settingsScope?.accountId).toBe(accountId));
            const scope = storage.getState().settingsScope;
            rememberLastUsedBackendSelection(scope, { lastUsedAgent: 'opencode', lastUsedBackendTarget: rememberedTarget });
            expect(readLastUsedBackendSelection(scope).lastUsedBackendTarget).toEqual(rememberedTarget);
            disposals.push(async () => rememberLastUsedBackendSelection(scope, { lastUsedAgent: null, lastUsedBackendTarget: null }));
        }
        // Use the current real writer, rather than reconstructing a saved header.
        await callWorkflowAction({ actionId: 'workflow.definition.create', input: { definitionId, definition: savedDefinition, metadata: { title: 'Saved Wait' } },
            parseResult: value => WorkflowDefinitionGetResultV1Schema.parse(value) });
        const captured = await captureLazyActionAccountContext(account.home.id);
        disposals.push(async () => captured.dispose());
        const definitions = createWorkflowDefinitionActions({ artifactStore: captured.workflowArtifacts,
            encodeListCursor: captured.encodeArtifactListCursor,
            assertDefinitionWriteAllowed: () => { throw new Error('admission_must_not_write_saved_definition'); },
        });
        const operations: Readonly<Record<string, unknown>>[] = [];
        let submitted: WorkflowRunStartRequestV1 | undefined;
        let rpcFailure: unknown;
        const readRunCensus = (runId: unknown) => WorkflowRunRecipientCensusResponseV1Schema.parse({
            runId, ownerAccountId: accountId, visibleTeamId: null, encryptionMode: mode, access: 'owner',
            ownerAccountCurrentness: encryption.witness, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
            ...(recipient ? { ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipient.verified.publicKey),
                bindingFingerprint: recipient.verified.bindingFingerprint } } : {}),
        });
        const owner = createWorkflowAccountRunActionOwner({ definitions, resolveAccountId: async () => accountId,
            resolveEncryption: async () => encryption, normalizeAbsolutePath: resolveAbsolutePath,
            randomBytes: length => {
                if (mode === 'plain') throw new Error('plain_account_must_not_require_keys');
                return crypto.getRandomValues(new Uint8Array(length));
            },
            prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
            resolveMaterializationContext: async () => ({ effects: {
                resolveTargetAvailability: async () => true,
                ...(isRoleStart ? { readDefaultSessionAgentTarget: async () => installedTarget } : {}),
                readActionContract: async actionId => actionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1 && savedQueryAction?.inputSchema && savedQueryAction.resultSchema
                    ? { inputSchema: savedQueryAction.inputSchema, outputSchema: savedQueryAction.resultSchema } : null,
            } }),
            storage: { execute: async operation => {
                operations.push(operation);
                if (operation.operation === 'get') {
                    if (operation.prepareAdmission !== undefined) return WorkflowRunAdmissionPreparationResultV1Schema.parse({
                        run: null, keyCensus: readRunCensus(operation.runId),
                    });
                    throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
                }
                if (operation.operation === 'run-key.census') return readRunCensus(operation.runId);
                if (operation.operation === 'admit') return { kind: 'created', run: createWorkflowRunSummaryFixture({
                    id: String(operation.runId), machineId: 'machine-1', ownerAccountId: accountId,
                    sourceArtifactId: String(operation.sourceArtifactId), state: 'queued', origin: { kind: 'direct' },
                }) };
                throw new Error(`unexpected_storage_operation:${operation.operation}`);
            } },
        });
        dispatch = async input => {
            try {
                submitted = WorkflowRunStartRequestV1Schema.parse(input);
                return await owner.execute({ actionId: 'workflow.run.start', input: submitted,
                    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
                        externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } } } });
            } catch (error) { rpcFailure = error; throw error; }
        };
        // Native/plugin catalog transport is unavailable; Run admission uses the current HTTP boundary above.
        machineRpc.mockResolvedValue({ error: 'method_not_found' });
        const machine = { ...external.machineProjection, access: external.machine.access };
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: {},
            ...(isPressed ? { authoringMemory: { ...storage.getState().authoringMemory, recentMachinePaths: [{ machineId: 'machine-1', path: '/repo' }] } } : {}) });
        let modals: ReturnType<typeof useModal>['state']['modals'] = [];
        let pressed!: ReturnType<typeof useWorkflowPressedStart>;
        function PressedRow() { pressed = useWorkflowPressedStart(); return <>{pressed.startSheet}</>; }
        function ObserveModals() { modals = useModal().state.modals; return null; }
        const screen = await renderScreen(<ModalProvider><ObserveModals /><AppPaneProvider>
            {isPressed ? <PressedRow /> : <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />}
        </AppPaneProvider></ModalProvider>, {
            createNodeMock: () => ({
                getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                contains: () => false, focus: () => {}, scrollTo: () => {},
                addEventListener: () => {}, removeEventListener: () => {},
                setAttribute: () => {}, removeAttribute: () => {},
                ownerDocument: new EventTarget(),
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40),
            }),
        });
        disposals.push(screen.unmount);
        if (isPressed) {
            await act(async () => { void pressed.start({ workflow: { kind: 'saved', definitionId } }); });
        } else {
            await vi.waitFor(() => expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get()).not.toBeNull());
            await act(async () => {
                const body = screen.root.findByType(WorkflowEditorBody);
                if (!isSavedQuery) body.props.onChange({ ...body.props.draftStore.get(), blocks: reviewedDefinition.blocks });
                const onChangeProjectTarget = body.props.onChangeProjectTarget;
                if (!onChangeProjectTarget) throw new Error('Missing workflow Project target handler');
                onChangeProjectTarget({ machineId: 'machine-1', directory: '/repo' });
            });
            await screen.pressByTestIdAsync('workflow-editor-run-now');
        }
        if (isRoleStart) {
            await roleCatalogRead.promise;
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')).not.toBeNull());
            if (fixture === 'role-panel') {
                await act(async () => releaseRoleCatalog.resolve());
                await screen.pressByTestIdAsync('workflow-run-inputs-roles-chip');
                await vi.waitFor(() => expect(screen.findHostByTestId('workflow-run-inputs-role-builder-engine')?.props.accessibilityLabel ?? screen.getTextContent()).toContain('OpenCode'));
                await screen.pressByTestIdAsync('workflow-run-inputs-roles-chip');
                await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
                expect(submitted).toBeUndefined();
                await screen.pressByTestIdAsync('workflow-run-inputs-run');
            } else {
                expect(submitted).toBeUndefined();
                await act(async () => releaseRoleCatalog.resolve());
            }
        }
        if (fixture === 'shared') {
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineRequester.fullSignIn', { machine: 'tester.local', retention: 'run' })));
            expect(screen.getTextContent()).toContain(t('machineRequester.osVisibility', { owner: 'Machine owner', machine: 'tester.local' }));
            // The footnote never contradicts the disclosure: the guest's run is not on their own machines.
            expect(screen.findByTestId('workflow-run-inputs-own-machines')).toBeNull();
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
        } else {
            expect(screen.getTextContent()).not.toContain('machineRequester.fullSignIn');
        }
        if (fixture === 'saved-query-no-parameters') {
            await vi.waitFor(() => expect(parseActionExecuteFailure(rpcFailure)?.errorCode).toBe('invalid_input'));
            expect(parseActionExecuteFailure(rpcFailure)).toMatchObject({ details: { issues: [
                { code: 'invalid_input', path: '/blocks/run-saved-sql/input/parameters' },
            ] } });
            expect(operations.filter(operation => operation.operation === 'admit')).toEqual([]);
            return;
        }
        await vi.waitFor(() => expect(router.spies.push.mock.calls.length > 0, JSON.stringify({
            submitted: submitted !== undefined,
            rpcFailureCode: parseActionExecuteFailure(rpcFailure)?.errorCode,
            rpcFailureMessage: rpcFailure instanceof Error ? rpcFailure.message : undefined,
            operations: operations.map(operation => operation.operation),
        })).toBe(true));
        expect(rpcFailure).toBeUndefined();
        if (fixture === 'shared') expect(screen.findHostByTestId('actions.confirmation-review.decision-approve')).toBeNull();
        expect(modals.filter(entry => entry.type === 'alert')).toEqual([]);
        expect(router.spies.push).toHaveBeenCalledTimes(1);
        const expectedRequesterToken = fixture === 'shared' ? createOtherComputerSignInTokenForTests(accountId, machine.id) : token;
        expect(deliveredRequesterToken === expectedRequesterToken, 'The receiver must get the requesting Account’s expected sign-in').toBe(true);
        expect(submitted?.source).toMatchObject({ kind: 'inline', sourceArtifactId: definitionId, definition: reviewedDefinition });
        const admits = operations.filter(operation => operation.operation === 'admit');
        expect(admits).toHaveLength(1);
        const admitted = admits[0]!;
        expect(admitted.sourceArtifactId).toBe(definitionId);
        if (!submitted) throw new Error('missing_start_request');
        const census = readRunCensus(submitted.runId);
        const keyRows = WorkflowRunRecipientKeyEnvelopesV1Schema.parse(admitted.recipientKeyEnvelopes);
        const ownerKey = keyRows.find(row => row.recipientAccountId === accountId)?.encryptedDataKey ?? null;
        const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census: { ...census, dataEncryptionKey: ownerKey, callerDataEncryptionKey: ownerKey } });
        if (resolved.kind !== 'available') throw new Error('admitted_run_key_unavailable');
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...resolved.encryption.runCrypto,
            binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: submitted.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(String(admitted.acceptedEnvelope)) });
        expect(opened).toMatchObject({ kind: 'available', content: { authoredDefinition: reviewedDefinition,
            source: { kind: 'inline', sourceArtifactId: definitionId } } });
        if (isRoleStart) expect(opened).toMatchObject({
            kind: 'available', content: { materializedLeaves: [{ blockId: 'reply', selection: { agentTarget: rememberedTarget } }] },
        });
        if (fixture === 'saved-query') expect(opened).toMatchObject({
            kind: 'available', content: { materializedLeaves: [{
                actionInput: { operation: 'statement.run', mode: 'read', parameters: [], savedQuery },
            }] },
        });
        expect(router.spies.push).toHaveBeenLastCalledWith(createWorkflowRunRoute(submitted.runId, serverIdentityId));
        expect(artifacts.read(definitionId)?.bodyVersion).toBe(1);
    });
});
