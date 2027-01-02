import { TokenStorage } from '@/auth/storage/tokenStorage';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { writeNewSessionBotTemplateToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { BotTemplateInstantiateInputV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionSchemasV1';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectedMachineRecipeEntryV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { MachineSetupObservationV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import type { ConnectSheetContentProps } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { act, renderHook } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountMigrationCensusHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storageStore';
import { readMachineField } from '@/sync/store/machineFieldRead';
import { ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { buildAccountPetCreateRequestV1 } from '@happier-dev/protocol/pets/importActionV1';
import { computeAccountPetPackageDigestV1 } from '@happier-dev/protocol/pets/portablePetV1';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1,
    ProfileRowMutationV1Schema, ProfileRowReadRequestV1Schema, type ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowReadResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { machineRowKeysFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { useBotTemplateDraft } from './useBotTemplateDraft';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const modal = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@/sync/ops/actions/defaultActionExecutor', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/defaultActionExecutor')>();
    return {
        ...actual,
        createDefaultActionExecutor: (...args: Parameters<typeof actual.createDefaultActionExecutor>) => {
            const executor = actual.createDefaultActionExecutor(...args);
            return {
                ...executor,
                executeConfirmed: (...confirmed: Parameters<typeof executor.executeConfirmed>) => {
                    const [actionId, input] = confirmed;
                    if (actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 && observeInstantiation) {
                        observeInstantiation(BotTemplateInstantiateInputV1Schema.parse(input));
                    }
                    return executor.executeConfirmed(...confirmed);
                },
            };
        },
    };
});
let observeInstantiation: ((input: ReturnType<typeof BotTemplateInstantiateInputV1Schema.parse>) => void) | undefined;

await loadSyncSingletonForTests();

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

function createCopyPetFixture() {
    const bytes = Uint8Array.of(1, 2, 3);
    const pkg = buildAccountPetCreateRequestV1({
        manifest: { id: 'capy', displayName: 'Capy', description: 'A companion', spritesheetPath: 'spritesheet.webp', spriteVersionNumber: 1 },
        mediaType: 'image/webp', spritesheetBytes: bytes, origin: { kind: 'manualImport' },
    });
    const heldPet: AccountPetLibraryEntryV1 = {
        accountPetId: 'my-capy', manifest: pkg.manifest, origin: pkg.origin, packageFormat: 'codex-compatible-atlas-v1',
        spritesheetAssetRef: { assetId: 'my-sheet', mediaType: pkg.spritesheet.mediaType, digest: pkg.spritesheet.digest, sizeBytes: bytes.length },
        digest: computeAccountPetPackageDigestV1(pkg.manifest, bytes), sizeBytes: bytes.length, createdAt: 1, updatedAt: 1,
    };
    return { pkg, heldPet };
}


describe('Bot draft birth', () => {
    it.each(['sync on', 'sync off', 'declined', 'typed needs', 'missing recipe send anyway', 'deferred channel', 'optional MCP', 'draft edit', 'edited instructions'] as const)('aaw-ao-starts with %s and keeps one setup for the Action', async petChoice => {
        const skipMissingRecipe = petChoice === 'missing recipe send anyway';
        const typedNeeds = petChoice === 'typed needs' || skipMissingRecipe;
        const draftSetupEdit = petChoice === 'draft edit';
        const ref = { pluginId: 'com.example.tools', recipeId: 'git', revision: '1' };
        const network = typedNeeds ? await installSessionOpsNetworkBoundary() : undefined;
        let pluginInstalled = false;
        let releaseCatalog: (() => void) | undefined;
        if (network) {
            const catalogReply = new Promise<void>(resolve => { releaseCatalog = resolve; });
            const recipe = PluginProjectedMachineRecipeEntryV1Schema.parse({
                id: `${ref.pluginId}/${ref.recipeId}`, pluginId: ref.pluginId, pluginVersion: '1.0.0',
                definition: { id: ref.recipeId, revision: ref.revision, title: 'Git', software: true,
                    inputSchema: { type: 'object', additionalProperties: false, properties: { repository: { type: 'string', minLength: 1 } }, required: ['repository'] },
                    inputHints: { fields: [{ path: 'repository', title: 'Repository', widget: 'text', required: true }] },
                    steps: [{ id: 'git', kind: 'package', manager: 'apt', packages: [{ name: 'git' }] }] },
            });
            const catalog = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
                projection: { v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {}, resourcesById: {}, settingsById: {},
                    familiesById: { machineRecipes: { family: 'machineRecipes', entriesById: { [recipe.id]: recipe } } }, diagnostics: [] } });
            network.setRpcAckResponder(async ({ method }) => {
                if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { ok: false, error: 'unavailable' };
                await catalogReply;
                return { ok: true, result: pluginInstalled ? catalog : { ...catalog, projection: { ...catalog.projection,
                    generation: 0, familiesById: { machineRecipes: { family: 'machineRecipes', entriesById: {} } } } } };
            });
        }
        const { pkg, heldPet } = createCopyPetFixture();
        const suffix = petChoice.replaceAll(' ', '-');
        const serverUrl = `https://template-setup-draft-${suffix}.test`;
        const serverIdentityId = `srv_template_setup_${suffix}`;
        let sessionStartRequests = 0;
        const copySync = petChoice !== 'sync off';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl,
            homeServerIdentityId: serverIdentityId, displayName: 'Setup' }, source: 'manual', suggestedName: 'Setup' });
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const observation = typedNeeds ? { contributionRegistryProjectionRevision: 0, setup: MachineSetupObservationV1Schema.parse({ version: 1, desiredRevision: 0, status: 'satisfied',
            recipes: [{ ref, status: 'satisfied', steps: [{ stepId: 'git', status: 'satisfied',
                packages: [{ manager: 'apt', name: 'git', present: true, version: '2.47.1' }] }] }],
        }) } : undefined;
        const selected = createHydratedPlainMachineFixture({ id: 'selected-machine', accountId: 'artifact-account',
            machine: { active: true, activeAt: Date.now(), ...(observation ? { daemonState: observation } : {}) } });
        const machine = { ...createPlainMachineRowFixture({ id: selected.id, machine: selected, accountId: 'artifact-account' }),
            installationId: 'selected-machine-installation', ...machineRowKeysFixture(installation, 'selected-machine-installation') };
        // A Home names the caller's access class only when the read asks for it, and custody needs that answer.
        const machineRow = (init?: RequestInit) => new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1'
            ? { ...machine, accessClass: 'full' as const } : machine;
        // Copying a template saves its Preset through the Account's rows before the Session starts.
        const presets: ProfileRowV1[] = [];
        const presetGuard = () => presets.length || 'absent';
        const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true },
            pets: { companion: { enabled: true }, sync: { enabled: copySync } } },
            capabilities: { serverIdentity: { serverIdentityId } } });
        home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
            serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
                if (path === '/v1/account/pets') return init?.method === 'POST'
                    ? Response.json({ ok: true, pet: heldPet }) : Response.json({ ok: true, pets: [] });
                if ((init?.method ?? 'GET') === 'GET' && path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`) {
                    return Response.json(PromptLibraryRowReadResponseV1Schema.parse({ status: 'deleted', revision: 1 }));
                }
                if (path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (path.split('?')[0] === '/v1/machines') return Response.json([machineRow(init)]);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
                    machineId => machineId === machine.id ? machineRow(init) : null);
                if (path === '/v1/machines/selected-machine') return Response.json({ machine: machineRow(init) });
                if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows: presets, nextCursor: null, complete: true,
                    diagnostics: [], referenceGuardRevision: presetGuard(), transferControl: { status: 'absent' } });
                if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: presetGuard() });
                if (path === PROFILE_RECORD_READ_ROUTE_V1) {
                    const row = presets.find(({ id }) => id === ProfileRowReadRequestV1Schema.parse(JSON.parse(String(init?.body))).id);
                    return Response.json({ row: row ? { status: 'present', content: row.content, revision: row.revision } : { status: 'absent' },
                        transferControl: { status: 'absent' } });
                }
                if (path === PROFILE_RECORDS_ROUTE_V1) {
                    const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
                    const existing = presets.find(row => row.id === mutation.id);
                    if (existing && mutation.expectedRevision === 'absent') {
                        return Response.json({ status: 'conflict', revision: existing.revision });
                    }
                    presets.push({ id: mutation.id, revision: 1, content: mutation.content });
                    return Response.json({ status: 'updated', revision: 1, cursor: 1, referenceGuardRevision: presetGuard() });
                }
                // Both launch paths can be refused after the template imports its setup.
                const machineStart = path === `/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}/execution-authorization`;
                if (!machineStart && (path !== '/v1/sessions' || init?.method !== 'POST')) {
                    return createEmptyAccountMigrationCensusHttpResponse(path, init);
                }
                expect(machineStart).toBe(petChoice !== 'edited instructions');
                let requestId: string | undefined;
                if (machineStart) {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    expect(envelope).toMatchObject({ target: { kind: 'machine', machineId: machine.id } });
                    requestId = envelope.requestId;
                }
                sessionStartRequests++;
                const refusal = projectExternalActionHttpError('credential_scope_denied', requestId);
                return Response.json({ ...refusal.payload, failureCause: { phase: SESSION_SPAWN_NEW_ACTION_ID_V1,
                    errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: 403 } }, { status: refusal.statusCode });
            } });
        storage.setState({ isSessionDraftsReady: true });
        storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'pets.companion': true, 'pets.sync': true } });
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const selectedMachine = { ...selected, access: machine.access, accessClass: 'full' as const,
            installationId: machine.installationId, installationMlDsa65PublicKey: machine.installationMlDsa65PublicKey };
        const publishMachine = (record: typeof selectedMachine) => storage.getState().applyMachines([record], false,
            { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
        publishMachine(selectedMachine);
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, pet: { name: 'Capy', source: { kind: 'package', package: pkg } },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
                    role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' },
                        workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [] },
                memoryRules: [], ...(typedNeeds ? { pausedWorkflows: [{ kind: 'memoryUpkeep', key: 'upkeep' }] } : {}),
                needs: { channels: petChoice === 'deferred channel' ? [{ key: 'desk', name: 'Desk',
                    requirement: 'required', purpose: 'Receive questions', skipConsequence: 'No chat', providerKinds: ['discord'] }] : [],
                    software: typedNeeds ? [{ key: 'git', name: 'Git', recipe: ref, requirement: 'required',
                    purpose: 'Read history', skipConsequence: 'History unavailable' }] : [], connectedAccounts: [],
                    mcpServers: typedNeeds ? [{ key: 'git', name: 'Search', requirement: 'required', purpose: 'Search the index',
                        skipConsequence: 'Search unavailable', definition: { name: 'search', transport: 'stdio',
                            stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] },
                            env: { URL: { kind: 'input', key: 'url:base' }, TOKEN: { kind: 'input', key: 'token' } },
                            inputs: [
                                { key: 'url:base', label: 'Base URL', purpose: 'Search address', secret: false, required: true },
                                { key: 'region', label: 'Region', purpose: 'Search region', secret: false, required: false },
                                { key: 'token', label: 'Search token', purpose: 'Authenticate search', secret: true, required: true },
                            ] } }] : petChoice === 'optional MCP' || draftSetupEdit ? [{ key: 'search', name: 'Search',
                            requirement: draftSetupEdit ? 'required' : 'optional',
                            purpose: 'Search the index', skipConsequence: 'Search unavailable', definition: { name: 'search', transport: 'stdio',
                                stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] }, env: {}, inputs: [] } }] : [] } } });
        const source = { kind: 'artifact' as const, serverId: scope.serverId, artifactId: 'setup-template' };
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: source.artifactId, ownerAccountId: scope.accountId, access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const submitted: ReturnType<typeof BotTemplateInstantiateInputV1Schema.parse>[] = [];
        if (typedNeeds || petChoice === 'edited instructions') {
            observeInstantiation = input => { submitted.push(input); };
            onTestFinished(() => { observeInstantiation = undefined; });
        }
        if (petChoice === 'sync off') {
            const otherHome = await upsertServerProfileOnly({ serverUrl: 'https://other-pet-sync-enabled.test' });
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            if (!credentials) throw new Error('Missing fixture credentials');
            const otherCredentials = await TokenStorage.setCredentialsForServerUrlWithRollback(otherHome.serverUrl, { serverId: otherHome.id }, credentials);
            const otherFeatures = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true },
                pets: { companion: { enabled: true }, sync: { enabled: true } } } });
            const removeOverlay = pushRuntimeFetchOverlay(next => async (input, init) => {
                const url = new URL(String(input));
                return url.origin === otherHome.serverUrl && (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated')
                    ? Response.json(otherFeatures) : next(input, init);
            });
            const selection: { previous?: Parameters<Parameters<typeof updateEffectiveHomeViewState>[0]>[0] } = {};
            await updateEffectiveHomeViewState(current => {
                selection.previous = current;
                return { ...current, activeTargetKind: 'server', activeTargetId: otherHome.id };
            }, { scope: 'device' });
            onTestFinished(async () => {
                if (selection.previous) await updateEffectiveHomeViewState(() => selection.previous!, { scope: 'device' });
                removeOverlay();
                await otherCredentials?.rollback();
            });
        }
        const address = { source, version: release.version };
        await prepareSessionDraftPersistenceStorage();
        writeNewSessionDraft({ scope, draftId: 'setup-copy', patch: { botTemplate: address }, materializationIntent: 'seeded' });
        const hook = await renderHook(() => {
            const selectedHomePetSync = useFeatureDecision(petChoice === 'sync off' ? 'pets.sync' : null)?.state;
            return { ...useBotTemplateDraft({ address, draftId: 'setup-copy', scope, serverId: scope.serverId,
                machineId: machine.id, computer: { state: 'ready' } }), selectedHomePetSync };
        });
        const create = async (requestId: string, leaveRequiredNeedsOpen?: true) => {
            const execute = hook.getCurrent().execute?.(leaveRequiredNeedsOpen, petChoice === 'edited instructions' ? undefined : true);
            if (!execute) throw new Error('Expected addressed draft to use template.instantiate');
            return execute({ creationKey: SessionCreationKeyV1Schema.parse(requestId), directory: { kind: 'managed' },
                executionTarget: { serverId: scope.serverId, machineId: machine.id },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                permissionMode: 'default', title: 'My Garden', identity: { bot: { kind: 'bot' }, botFace: { seed: 'chosen-bot-face' } },
            }, { surface: 'ui', authority: 'present_user', expectedAccountId: scope.accountId, actionRequestId: requestId });
        };
        try {
            await vi.waitFor(() => expect(hook.getCurrent().model?.pet).toMatchObject({ name: 'Capy', included: copySync }));
            if (petChoice === 'sync off') {
                await vi.waitFor(() => expect(hook.getCurrent().selectedHomePetSync).toBe('enabled'));
                expect(hook.getCurrent().model?.pet).toMatchObject({
                    disabled: true, disabledReason: t('petShare.copyRowUnavailable'),
                });
            }
            if (petChoice === 'deferred channel') {
                const send = vi.fn(async () => {});
                let pending!: Promise<void>;
                await act(async () => { pending = hook.getCurrent().requestSend(send, vi.fn()); });
                expect(send).toHaveBeenCalledTimes(1);
                await pending;
                return;
            }
            if (draftSetupEdit) {
                const send = vi.fn(async () => {});
                const reject = vi.fn();
                let pending!: Promise<void>;
                await act(async () => { pending = hook.getCurrent().requestSend(send, reject); });
                expect(hook.getCurrent().model?.askedAtSend).toBe('mcp:search');
                expect(send).not.toHaveBeenCalled();

                const updatedAddress = { ...address, setup: { software: [], accounts: [], mcpServers: [
                    { key: 'search', selection: { action: 'bind' as const, inputs: {} } },
                ] } };
                await act(async () => writeNewSessionBotTemplateToRepository({ scope, draftId: 'setup-copy', botTemplate: updatedAddress }));
                expect(hook.getCurrent().model?.needs[0]?.state).toBe('ready');
                expect(send).toHaveBeenCalledExactlyOnceWith(undefined);
                await pending;
                expect(hook.getCurrent().model?.askedAtSend).toBeNull();
                expect(reject).not.toHaveBeenCalled();
                return;
            }
            if (petChoice === 'optional MCP') {
                const row = () => hook.getCurrent().model?.needs[0];
                await act(async () => row() && hook.getCurrent().model?.repair(row()!.key));
                await vi.waitFor(() => expect(row()?.state).toBe('ready'));
                expect(row()?.inputs).toBeUndefined();
                expect(row()?.onRemove).toEqual(expect.any(Function));
                await act(async () => row()?.onRemove?.());
                expect(row()?.state).toBe('missing');
                return;
            }
            if (typedNeeds) {
                await vi.waitFor(() => expect(network?.requests).toContainEqual(expect.objectContaining({
                    method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                })));
                const observed = { ...selectedMachine, daemonStateVersion: selectedMachine.daemonStateVersion + 1 };
                await act(async () => publishMachine(observed));
                expect(readMachineField(storage.getState(), machine.id, 'daemonState', 'setup', scope.serverId)).toEqual(observation?.setup);
                expect(hook.getCurrent().model?.needs[0]?.state).toBe('checking');
                let pending!: Promise<void>;
                const send = vi.fn(async (leaveRequiredNeedsOpen?: true) => {
                    await create('typed-setup', leaveRequiredNeedsOpen);
                });
                await act(async () => { pending = hook.getCurrent().requestSend(send, vi.fn()); });
                expect(hook.getCurrent().model?.askedAtSend).toBeNull();
                expect(submitted).toHaveLength(0);
                await act(async () => releaseCatalog?.());
                await vi.waitFor(() => expect(hook.getCurrent().model?.needs[0]).toMatchObject({
                    name: 'Git', state: 'missing', missingRecipe: ref, canRepair: false,
                }));
                expect(hook.getCurrent().model?.askedAtSend).toBe('software:git');
                expect(submitted).toHaveLength(0);
                expect(sessionStartRequests).toBe(0);
                if (skipMissingRecipe) {
                    await act(async () => {
                        hook.getCurrent().model?.sendAnyway();
                        hook.getCurrent().model?.sendAnyway();
                    });
                    await pending;
                    expect(send).toHaveBeenCalledExactlyOnceWith(true);
                    expect(submitted).toHaveLength(1);
                    expect(submitted[0]).toMatchObject({ leaveRequiredNeedsOpen: true, personWillSendFirstInput: true });
                    expect(hook.getCurrent().model?.askedAtSend).toBeNull();
                    return;
                }
                const installed = { ...observed, daemonStateVersion: observed.daemonStateVersion + 1,
                    daemonState: { ...observation, contributionRegistryProjectionRevision: 1 } };
                await act(async () => {
                    pluginInstalled = true;
                    publishMachine(installed);
                });
                await vi.waitFor(() => expect(hook.getCurrent().model?.needs[0]).toMatchObject({ state: 'needsInput', canRepair: true, inputs: { value: {} } }));
                expect(hook.getCurrent().model?.needs[0]?.missingRecipe).toBeUndefined();
                expect(send).not.toHaveBeenCalled();
                expect(hook.getCurrent().model?.upkeep).toBe('followsSetting');
                await act(async () => publishMachine({ ...installed, access: { ...machine.access, sessionStart: 'scoped' } }));
                expect(hook.getCurrent().model?.upkeep).toBe('startsOff');

                const connection = hook.getCurrent().model?.needs[1];
                expect(connection?.canRepair).toBe(true);
                const [url, region] = connection?.inputs?.hints.fields ?? [];
                expect(url).toMatchObject({ title: 'Base URL', description: 'Search address', widget: 'text', required: true });
                if (!url || !region) throw new Error('Expected the address and optional region fields');
                expect(url.path).not.toMatch(/[.:]/);
                const search = { [url.path]: 'https://search.example.test', [region.path]: '' };
                expect(connection?.inputs?.isComplete({})).toBe(false);
                expect(connection?.inputs?.isComplete(search)).toBe(true);

                let reply: ConnectSheetContentProps['onResult'] | undefined;
                const closeSheet = modal.show.mockImplementation((config: { props: ConnectSheetContentProps }) => {
                    reply = config.props.onResult;
                    return 'test-connect-sheet';
                });
                expect(hook.getCurrent().model?.askedAtSend).toBe(hook.getCurrent().model?.needs[0]?.key);
                await act(async () => hook.getCurrent().model?.repairAndSend({ repository: 'garden/tools' }));
                expect(hook.getCurrent().model?.needs[0]).toMatchObject({ state: 'ready', inputs: { value: { repository: 'garden/tools' } } });
                expect(hook.getCurrent().model?.askedAtSend).toBe(connection?.key);
                await act(async () => hook.getCurrent().model?.repairAndSend(search));
                expect(reply).toBeDefined();
                await act(async () => reply?.({ kind: 'dismissed' }));
                expect(submitted).toHaveLength(0);
                expect(hook.getCurrent().model?.needs[1]).toMatchObject({ state: 'missing', inputs: { value: {} } });
                expect(hook.getCurrent().model?.askedAtSend).toBe(connection?.key);
                await act(async () => hook.getCurrent().model?.repairAndSend(search));
                await act(async () => reply?.({ kind: 'selected', secretRef: 'search-credential' }));
                await pending;
                expect(send).toHaveBeenCalledExactlyOnceWith(undefined);
                expect(submitted).toHaveLength(1);
                expect(submitted[0]?.personWillSendFirstInput).toBe(true);
                expect(submitted[0]?.setup).toMatchObject({
                    software: [{ key: 'git', selection: { action: 'install', inputs: { repository: 'garden/tools' } } }],
                });
                expect(submitted[0]?.setup?.mcpServers).toEqual([{ key: 'git', selection: { action: 'bind', inputs: {
                    'url:base': { t: 'literal', v: 'https://search.example.test' }, token: { t: 'savedSecret', secretId: 'search-credential' },
                } } }]);
                closeSheet.mockClear();
                const revised = { [url.path]: 'https://new.example.test' };
                await act(async () => connection && hook.getCurrent().model?.repair(connection.key, revised));
                expect(closeSheet).not.toHaveBeenCalled();
                expect(hook.getCurrent().model?.needs[1]).toMatchObject({ state: 'ready', inputs: { value: revised } });
                return;
            }
            expect(hook.getCurrent().model?.upkeep).toBeUndefined();
            expect(hook.getCurrent().model?.needs).toEqual([]);
            if (petChoice === 'declined') await act(async () => hook.getCurrent().model?.pet?.onChange(false));
            if (petChoice === 'edited instructions') {
                await act(async () => hook.getCurrent().instructions?.onChange('Grow herbs'));
            }
            await act(async () => {
                const result = await create('setup-copy');
                expect(result, JSON.stringify(home?.requests.map(({ path, method }) => `${method} ${path}`))).toMatchObject({
                    ok: false, error: 'credential_scope_denied', failureCause: { httpStatus: 403 },
                });
            });
            expect(sessionStartRequests).toBe(1);
            expect(home.requests.some(request => request.path === '/v1/account/pets' && request.method === 'POST')).toBe(petChoice === 'sync on' || petChoice === 'edited instructions');
            expect(presets).toHaveLength(1);
            const [savedPreset] = presets;
            await act(async () => expect(await create('setup-copy-again')).toMatchObject({ ok: false, error: 'credential_scope_denied',
                failureCause: { httpStatus: 403 } }));
            expect(sessionStartRequests).toBe(2);
            expect(presets).toEqual([savedPreset]);
            expect(home.boundary.list()).toHaveLength(2);
            if (petChoice === 'edited instructions') {
                expect([submitted[0]?.instructions, submitted[0]?.personWillSendFirstInput]).toEqual([undefined, undefined]);
                await act(async () => hook.getCurrent().instructions?.onChange('Grow mint instead'));
                await act(async () => expect(await create('edited-instructions-retry')).toMatchObject({
                    ok: false, error: 'credential_scope_denied', failureCause: { httpStatus: 403 },
                }));
                expect(sessionStartRequests).toBe(3);
                expect(submitted[2]?.instructions).toBe('Grow mint instead');
                const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
                expect(home.boundary.list().filter(row => row.id !== source.artifactId).some(row =>
                    JSON.stringify(decodePlainArtifactStoredContent(row.body ?? '')).includes('Grow mint instead'))).toBe(true);
                await act(async () => hook.getCurrent().instructions?.onChange('Grow herbs'));
                await act(async () => expect(await create('reset-instructions-retry')).toMatchObject({
                    ok: false, error: 'credential_scope_denied',
                }));
                expect(submitted[3]?.instructions).toBe('Grow herbs');
            }
        } finally {
            releaseCatalog?.();
            await hook.unmount();
            if (network) {
                modal.show.mockReset();
                const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
                await serverScopedRpcSocketPool.stopAll();
                await network.dispose();
            }
        }
    });
});
