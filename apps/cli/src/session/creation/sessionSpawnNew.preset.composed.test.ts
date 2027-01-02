import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { executeLegacyDaemonPresetStart } from '@/daemon/startup/executeLegacyDaemonPresetStart';
import { createPrepareSessionSpawnInput } from './prepareSessionSpawnInput';
import { type ApprovalRequestV2, ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createActionExecutor, formatQualifiedPluginActionId, getActionSpec, type ActionExecutorDeps } from '@happier-dev/protocol';
import { compileActionCliFields } from '@/cli/actions/compiledCommands';
import { composeActionCliInput, parseActionCliInput } from '@/cli/actions/parseCommandInput';
import { buildBackendTargetKeyV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { openPersonSessionStartV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { createAccountRoleActionExecutorV1, createRoleSourceReaderV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import { createProfileActionExecuteV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { applyInitialSessionCreationFactsToMetadata } from '@happier-dev/agents/session/state/metadataWriters';

afterEach(() => vi.restoreAllMocks());

describe('Session start from a Preset', () => {
    const builtin = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const installed = { kind: 'agent', identity: { pluginId: 'acme.agent.review', localId: 'codex' } } as const;
    const configured = buildConfiguredAcpAgentSelectionV1('acme-review-first');
    const otherConfigured = buildConfiguredAcpAgentSelectionV1('acme-review-second');

    it.each([
        { entry: 'the bundled alias', authored: builtin, preferred: builtin, presetKey: 'agent:codex', modelId: 'preset-model' },
        { entry: 'a plugin with the same local id', authored: installed, preferred: builtin, presetKey: 'agent:codex' },
        { entry: 'another configured definition of the same Agent', authored: otherConfigured.agentTarget,
            preferred: configured.agentTarget, presetKey: buildBackendTargetKeyV2(configured.agentTarget) },
    ])('keys model and policy to the admitted target for $entry', ({ authored, preferred, presetKey, modelId }) => {
        const authoredKey = buildBackendTargetKeyV2(authored);
        const preferredKey = buildBackendTargetKeyV2(preferred);
        const routing = [authored, preferred].map(target => ({ target, key: buildBackendTargetKeyV2(target) }));
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work',
            createdAt: 1, updatedAt: 1, preferredAgentTargetKey: presetKey,
            preferredModelSelection: { v: 1, ref: { agentTargetKey: preferredKey, providerConnectionId: null,
                modelId: 'preset-model' }, updatedAt: 1 },
            configuration: { mode: { value: 'plan', updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 }, allowedTools: ['Read'], unlistedTools: 'deny',
                permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: { reasoning_effort: { value: 'low', updatedAtMs: 1 } } },
        });
        const start = resolveSessionStartV1({ preset, account: {}, composer: { target: { target: authored, key: authoredKey } },
            routingFor: candidate => routing.find(entry => entry.key === resolveBackendTargetKeyV2(candidate)),
            managed: { policyDefaults: { organization: 'Example', locked: true,
                values: { permissionModeByAgentTargetKey: { [authoredKey]: 'read-only' } } } },
        });
        expect(start).toMatchObject({ ok: true, fields: { agentTarget: authored, permissionMode: 'read-only' },
            provenance: { target: 'composer', permission: 'policy' } });
        if (start.ok) expect(start.fields.modelSelection?.ref.modelId).toBe(modelId);
        // The permission, mode and thinking level belong to the Preset's Agent, like its model; its limits hold for every Agent.
        if (start.ok) expect(start.fields.configuration).toMatchObject({ allowedTools: ['Read'], unlistedTools: 'deny', permissionIntent: { value: modelId ? 'yolo' : null },
            mode: { value: modelId ? 'plan' : null }, options: modelId ? { reasoning_effort: { value: 'low' } } : {} });
        if (start.ok) expect(start.fields.configuration?.options.reasoning_effort?.value).toBe(modelId && 'low');
    });

    it.each(['preset', 'row'] as const)('gives another Agent the limits of a %s, and only a permission saved for that Agent', source => {
        const key = buildBackendTargetKeyV2(installed);
        const routing = [builtin, installed].map(target => ({ target, key: buildBackendTargetKeyV2(target) }));
        const start = (saved: object, limits: object) => {
            const setup = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work', createdAt: 1, updatedAt: 1,
                preferredAgentTargetKey: buildBackendTargetKeyV2(builtin), defaultPermissionModeByTargetKey: { [buildBackendTargetKeyV2(builtin)]: 'yolo', ...saved },
                configuration: { mode: { value: 'plan', updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 }, options: {},
                    permissionIntent: { value: 'yolo', updatedAtMs: 1 }, ...limits } });
            const decision = resolveSessionStartV1({ [source]: setup, account: {}, managed: {}, composer: { target: { target: installed, key } },
                routingFor: candidate => routing.find(entry => entry.key === resolveBackendTargetKeyV2(candidate)) });
            if (!decision.ok) throw new Error('start refused');
            return { permission: decision.fields.permissionMode, configuration: decision.fields.configuration };
        };
        const unset = { mode: { value: null }, model: { value: null }, permissionIntent: { value: null }, options: {} };
        expect(start({}, { allowedTools: ['Read'], unlistedTools: 'deny' }))
            .toMatchObject({ permission: undefined, configuration: { ...unset, allowedTools: ['Read'], unlistedTools: 'deny' } });
        expect(start({ [key]: 'read-only' }, { workspaceWrites: 'deny' }))
            .toMatchObject({ permission: 'read-only', configuration: { ...unset, workspaceWrites: 'deny' } });
        // Without "deny the rest" a list only approves tools in advance, for the Agent it was saved for.
        expect(start({}, { allowedTools: ['Read'] })).toEqual({ permission: undefined, configuration: undefined });
    });

    it.each(['preset', 'row'] as const)('keeps a %s that only reads read-only with another Agent, and hands over no other permission', source => {
        const [own, key] = [buildBackendTargetKeyV2(builtin), buildBackendTargetKeyV2(installed)];
        const routing = [{ target: builtin, key: own }, { target: installed, key }];
        const start = (saved: object, composer: object = {}, more: object = {}) => {
            const setup = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work', createdAt: 1, updatedAt: 1,
                preferredAgentTargetKey: own, defaultPermissionModeByTargetKey: saved, ...more });
            const decision = resolveSessionStartV1({ [source]: setup, managed: {}, composer: { target: { target: installed, key }, ...composer },
                account: { permissionMode: 'safe-yolo' }, routingFor: candidate => routing.find(entry => entry.key === resolveBackendTargetKeyV2(candidate)) });
            if (!decision.ok) throw new Error('start refused');
            return { permission: decision.fields.permissionMode, source: decision.provenance.permission };
        };
        expect(start({ [own]: 'read-only' })).toEqual({ permission: 'read-only', source });
        expect(start({}, {}, { configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 }, options: {},
            permissionIntent: { value: 'read-only', updatedAtMs: 1 } } })).toEqual({ permission: 'read-only', source });
        for (const looser of ['default', 'safe-yolo', 'yolo']) expect(start({ [own]: looser })).toMatchObject({ permission: 'safe-yolo' });
        expect(start({ [own]: 'read-only', [key]: 'yolo' })).toEqual({ permission: 'yolo', source });
        expect(start({ [own]: 'read-only' }, { permissionMode: 'yolo' })).toEqual({ permission: 'yolo', source: 'composer' });
    });

    it('refuses a Preset excluded from the admitted Agent without excluding other Agents', () => {
        const builtinKey = buildBackendTargetKeyV2(builtin);
        const installedKey = buildBackendTargetKeyV2(installed);
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work',
            createdAt: 1, updatedAt: 1, compatibilityByTargetKey: { 'agent:codex': false } });
        const admit = (target: typeof builtin | typeof installed, key: typeof builtinKey) => resolveSessionStartV1({
            preset, composer: { target: { target, key } }, managed: {}, account: {}, routingFor: () => undefined,
        });
        expect(admit(builtin, builtinKey)).toMatchObject({ ok: false,
            refusal: { code: 'target_unavailable', reason: 'selection_unavailable' } });
        expect(admit(installed, installedKey)).toMatchObject({ ok: true, fields: { agentTarget: installed } });
    });

    it('uses the qualified Agent of a model-only Preset when no Agent was authored', () => {
        const builtinKey = buildBackendTargetKeyV2(builtin);
        const installedKey = buildBackendTargetKeyV2(installed);
        const preferredModelSelection = { v: 1 as const, ref: { agentTargetKey: installedKey,
            providerConnectionId: null, modelId: 'installed-model' }, updatedAt: 1 };
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work',
            createdAt: 1, updatedAt: 1, preferredModelSelection });
        const decision = resolveSessionStartV1({ preset, composer: {}, managed: {},
            account: { target: { target: builtin, key: builtinKey } },
            routingFor: key => key === installedKey ? { target: installed, key: installedKey } : undefined,
        });
        expect(decision).toMatchObject({ ok: true, fields: { agentTarget: installed, modelSelection: preferredModelSelection } });
    });

    it('refuses a background Role before the signed person start can dispatch a Session', async () => {
        const roleActionExecute = createAccountRoleActionExecutorV1({ generateId: () => { throw new Error('No Role write expected'); } });
        const input = { creationKey: 'person-role', agentTarget: builtin, directory: { kind: 'managed' as const },
            executionTarget: { serverId: 'home', machineId: 'machine' } };
        const open = (roleId: string) => openPersonSessionStartV1({ ...input, roleId },
            { roleActionExecute }, { surface: 'cli', authority: 'present_user' });
        expect(await open('reviewer')).toMatchObject({ ok: false, errorCode: 'role_runs_as_mismatch', details: { roleId: 'reviewer' } });
        expect(await open('orchestrator')).toMatchObject({ ok: true, documents: { role: { roleId: 'orchestrator', workspaceWrites: 'deny' } } });
    });

    it('starts a Crew row from terminal input with the computer and folder from its Preset', async () => {
        const presetTarget = { serverId: 'home', machineId: 'review-machine' };
        const preset = ProfileRecordV1Schema.parse({
            v: 1, id: 'my-review', enabled: true, promptStack: [], secretBindings: {}, skillSeeds: [],
            definition: { kind: 'inline', profile: {
                v: SESSION_PRESET_BODY_VERSION, id: 'my-review', name: 'My review', createdAt: 1, updatedAt: 1,
                preferredAgentTargetKey: buildBackendTargetKeyV2(builtin),
                placement: { fixed: presetTarget, directory: '/review/work' },
                settings: { usageLimitRecoveryPreference: 'wait' },
            } },
        });
        const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
        const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
        vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
        const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
        const executor = createActionExecutor({
            prepareSessionSpawnNewInput: createPrepareSessionSpawnInput({
                ...home, credentials, token: credentials.token, mode: 'plain', sessionId: '', ctx: null,
            }, home, { spawnConnectedServicesList: async () => { throw new Error('No service inventory requested'); } }),
            readPersonSessionCrewStart: async sessionId => sessionId === 'lead-session' ? {
                roles: { v: 1, crew: { source: { kind: 'session_edit', sessionId }, rows: [
                    { rowId: 'review', label: 'Review', as: 'session', job: 'Read the diff', setup: { kind: 'preset', presetId: 'my-review', presetName: 'My review' } },
                ] } },
                parent: { agentTarget: builtin, executionTarget: { serverId: 'home', machineId: 'lead-machine' },
                    directory: { kind: 'path', path: '/lead/work' } },
            } : undefined,
            profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
                readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
                    controlRevision: 'absent', records: [{ record: preset, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }),
                writeRecord: async () => { throw new Error('Start must not edit the Preset'); },
                deleteRecord: async () => { throw new Error('Start must not delete the Preset'); },
            }) }),
            sessionSpawnNew: async launch => {
                births.push(launch);
                return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
            },
        });
        const spec = getActionSpec('session.spawn_new');
        const fields = compileActionCliFields(spec);
        const parsed = parseActionCliInput({ fields: fields.fields, positionals: [] }, ['--input-json', JSON.stringify({
            creationKey: 'cli-crew-review', crewRowId: 'review', manager: { sessionId: 'lead-session' },
        })]);
        if (!parsed.ok) throw new Error(parsed.message);
        const composed = composeActionCliInput({ parsed, canonicalSchema: spec.inputSchema,
            callerSchema: fields.callerSchema, wholeInputSchema: fields.wholeInputSchema, bindInput: fields.bindInput,
            context: { actionId: spec.id, invocationId: 'cli-crew-review', commandPath: ['actions', 'invoke'] } });
        if (!composed.ok) throw new Error(composed.message);
        const result = await executor.execute(spec.id, composed.input, {
            surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(births).toHaveLength(1);
        expect(births[0].admittedInput).toMatchObject({
            manager: { sessionId: 'lead-session' }, executionTarget: presetTarget,
            directory: { kind: 'path', path: '/review/work' },
        });
        expect(births[0].context?.sessionCreationDefaults?.startSettingsApplied?.usageLimitRecoveryPreference)
            .toMatchObject({ value: 'wait', source: 'preset' });
    });

    it('receives Preset credential intent only from admission even for the present person', async () => {
        const launches: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
        const executor = createActionExecutor({ sessionSpawnNew: async launch => {
            launches.push(launch);
            return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        } });
        const result = await executor.execute('session.spawn_new', {
            creationKey: 'work-from-unadmitted-ref', executionTarget: { serverId: 'home', machineId: 'machine' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            directory: { kind: 'managed' },
            admittedPresetSecretBindingsV1: {
                requirements: [{ name: 'TOKEN', required: true }],
                bindings: { TOKEN: { ref: 'unadmitted-reference' } },
            },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' });
        expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(launches).toEqual([]);
    });

    it('holds a plugin Session start in Ask with a Full access Preset and spends it after one approval', async () => {
        const target = builtin;
        const key = buildBackendTargetKeyV2(target);
        const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
        const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
        const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials,
            serverHttpBaseUrl: home.serverHttpBaseUrl, isCurrent: async () => true,
            snapshot: { settings: accountSettingsParse({}), settingsVersion: 0, loadedAtMs: 1,
                settingsSecretsReadKeys: [], source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials) },
        });
        vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
        const preset = ProfileRecordV1Schema.parse({
            v: 1, id: 'full', enabled: true, promptStack: [], secretBindings: {}, skillSeeds: [],
            definition: { kind: 'inline', profile: {
                v: SESSION_PRESET_BODY_VERSION, id: 'full', name: 'Full access', createdAt: 1, updatedAt: 1,
                preferredAgentTargetKey: key, defaultPermissionModeByTargetKey: { [key]: 'yolo' },
            } },
        });
        const executionTarget = { serverId: 'home', machineId: 'machine' };
        let request: ApprovalRequestV2 | undefined;
        const starts: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
        const executor = createActionExecutor({
            prepareSessionSpawnNewInput: createPrepareSessionSpawnInput({
                ...home, credentials, token: credentials.token, mode: 'plain', sessionId: '', ctx: null, savedSecretOperationContext,
            }, home, { spawnConnectedServicesList: async () => { throw new Error('No service inventory requested'); } }),
            readActionsSettings: () => normalizeActionsSettingsV1({
                v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['plugin'] } },
            }),
            approvalsCreate: async ({ request: stored }) => {
                request = ApprovalRequestV2Schema.parse(stored);
                return { artifactId: 'plugin-start' };
            },
            approvalsGet: async () => request ?? null,
            approvalsUpdate: async ({ request: updated }) => { request = ApprovalRequestV2Schema.parse(updated); return { ok: true }; },
            isApprovalExecutionOriginCurrent: async () => true,
            readSessionStartAgentRouting: candidate => candidate === key ? { target, key, routingId: 'codex' } : undefined,
            profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
                readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
                    controlRevision: 'absent', records: [{ record: preset, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }),
                writeRecord: async () => { throw new Error('Start must not edit the Preset'); },
                deleteRecord: async () => { throw new Error('Start must not delete the Preset'); },
            }) }),
            sessionSpawnNew: async start => {
                starts.push(start);
                return { type: 'success', disposition: 'created', sessionId: 'new-session', executionTarget,
                    organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
            },
        });
        const source = buildWorkflowActionContext({ runId: 'trigger-run', origin: { kind: 'direct', triggerAsks: true,
            originSessionId: 'requester-session', authenticatedStarterV1: {
                requestRef: 'requester-intent', requester: { serverId: 'home', accountId: 'requester' },
            } },
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } });
        const parent = { pluginId: 'acme.plugin', localId: 'open' };
        const plugin = createPluginInvocationActionsService({
            seed: { plugin: { id: parent.pluginId, version: '1.0.0' }, occurrenceId: 'plugin-occurrence', surface: 'agent',
                requestId: 'plugin-start-request', contribution: { id: parent.localId, qualifiedId: formatQualifiedPluginActionId(parent) },
                sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
                resolveCurrentPluginMaterializationRef: createPluginActionCallerMaterializationFixture(parent.pluginId).resolveCurrentPluginMaterializationRef,
                initiatingActionCaller: source.actionCaller, session: { id: 'requester-session' },
                approvalContext: { ...source, serverId: 'home', runtimeAccountId: 'requester', defaultSessionMachineId: 'machine' },
                signal: new AbortController().signal, isOccurrenceCurrent: () => true },
            actionExecutor: executor, invokeContributedAction: async () => { throw new Error('Unexpected contributed dispatch'); },
        });
        await expect(plugin.execute('session.spawn_new', {
            creationKey: 'plugin-birth', executionTarget, profileId: 'full', directory: { kind: 'path', path: '/repo' },
        }))
            .resolves.toMatchObject({ kind: 'approval_request_created', artifactId: 'plugin-start' });
        const askingStart = { permissionMode: 'default', configuration: { workspaceWrites: 'ask', permissionIntent: { value: 'default' } } };
        expect(request).toMatchObject({ status: 'open', actionArgs: askingStart,
            executionOriginV1: { caller: { kind: 'plugin', pluginId: parent.pluginId }, workflowTriggerAsk: true } });
        expect(starts).toHaveLength(0);
        await expect(executor.execute('approval.request.decide', { artifactId: 'plugin-start', decision: 'approve' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'requester' }))
            .resolves.toMatchObject({ ok: true });
        expect(request?.execution, JSON.stringify(request?.execution)).toMatchObject({ ok: true });
        expect(request?.status).toBe('executed');
        expect(starts).toMatchObject([{ admittedInput: askingStart, context: { workflowTriggerAsk: true } }]);
    });

    it.each(['action', 'cli', 'released daemon spawn'] as const)('admits the Preset Role and directory once and carries Hidden through birth (%s ingress)', async ingress => {
        const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const key = buildBackendTargetKeyV2(target);
        const modelSelection = { v: 1, ref: { agentTargetKey: key, providerConnectionId: 'team-codex', modelId: 'work-model' }, updatedAt: 1 };
        const automation = SessionInitialTriggerV1Schema.parse({
            target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
            trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } },
            onComplete: { kind: 'originating_session' },
        });
        const preset = ProfileRecordV1Schema.parse({
            v: 1,
            id: 'my-work',
            enabled: true,
            definition: { kind: 'inline', profile: {
                v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work', createdAt: 1, updatedAt: 1,
                startsAs: { kind: 'role', roleId: 'assistant' },
                placement: { kind: 'managed' },
                toolCalls: 'hidden',
                automations: [automation],
                codingPromptBehaviorOverrides: { planStepsGuidance: false, workingWithHelpersGuidance: false },
                settings: { usageLimitRecoveryPreference: 'wait' },
                preferredAgentTargetKey: key,
                preferredModelSelection: modelSelection,
                defaultPermissionModeByTargetKey: { [key]: 'read-only' },
                defaultPersistenceModeByTargetKey: { [key]: 'direct' },
                envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }],
            } },
            promptStack: [], secretBindings: { TOKEN: 'work-secret-reference' }, skillSeeds: [],
        });
        let presetReads = 0;
        const births: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
        const routingId = resolveBundledAgentIdFromContributionIdentity(target.identity);
        if (!routingId) throw new Error('Expected the bundled Codex target');
        let roleResolutions = 0;
        const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
        const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
        const operation = createInvocationSavedSecretOperationContextV1({ credentials,
            serverHttpBaseUrl: home.serverHttpBaseUrl, isCurrent: async () => true,
            snapshot: { settings: accountSettingsParse({}), settingsVersion: 0, loadedAtMs: 1,
                settingsSecretsReadKeys: [], source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials) },
        });
        // Only the Home request is substituted. CLI placement, managed defaults and Agent admission stay real.
        vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
        const prepareSessionSpawnNewInput = ingress !== 'action' ? createPrepareSessionSpawnInput({
            ...home, credentials, token: credentials.token, mode: 'plain', sessionId: '', ctx: null,
            savedSecretOperationContext: operation,
        }, home, { spawnConnectedServicesList: async () => { throw new Error('No service inventory requested'); } }) : undefined;
        const readRoleSources = createRoleSourceReaderV1({});
        const approvals: unknown[] = [];
        const executor = createActionExecutor({
            prepareSessionSpawnNewInput,
            approvalsCreate: async ({ request }) => { approvals.push(request); return { artifactId: 'legacy-start-approval' }; },
            readSessionStartAgentRouting: candidate => candidate === key ? { target, key, routingId } : undefined,
            roleActionExecute: createAccountRoleActionExecutorV1({
                readRoleSources: (signal, options) => {
                    roleResolutions += 1;
                    return readRoleSources(signal, options);
                },
                generateId: () => { throw new Error('Start must not edit the Role'); },
            }),
            profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
                readCatalog: () => {
                    presetReads += 1;
                    return { status: 'ready', source: 'destination', authority: 'inactive', control: null,
                        controlRevision: 'absent', records: [{ record: preset, revision: 1 }],
                        diagnostics: [], referenceGuardRevision: 1 };
                },
                writeRecord: async () => { throw new Error('Start must not edit the Preset'); },
                deleteRecord: async () => { throw new Error('Start must not delete the Preset'); },
            }) }),
            sessionSpawnNew: async launch => {
                births.push(launch);
                return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
            },
        });
        if (ingress === 'released daemon spawn') {
            const result = await executeLegacyDaemonPresetStart({
                options: SpawnDaemonSessionRequestSchema.parse({
                    directory: '/released-start', profileId: 'my-work', spawnNonce: 'work-from-preset',
                    agent: 'codex', agentArgs: ['--opaque'],
                    windowsRemoteSessionLaunchMode: 'windows_terminal',
                    windowsRemoteSessionConsole: 'visible', windowsTerminalWindowName: 'release-start',
                    sessionConfigOptionOverrides: { v: 1, updatedAt: 7, overrides: {
                        reasoningEffort: { value: 'high', updatedAt: 6 },
                    } },
                }),
                executionTarget: { serverId: 'home', machineId: 'machine' },
                execute: executor.execute,
            });
            expect(result).toMatchObject({ type: 'error', errorCode: 'SESSION_WEBHOOK_TIMEOUT' });
            expect(births[0]?.admittedInput).toMatchObject({
                agentTarget: target, agentArgs: ['--opaque'], profileId: 'my-work',
                terminal: { windows: { launchMode: 'windows_terminal', console: 'visible', windowName: 'release-start' } },
                configuration: { options: { reasoningEffort: { value: 'high', updatedAtMs: 6 } } },
            });
        } else {
            const result = await executor.execute('session.spawn_new', {
                creationKey: 'work-from-preset', executionTarget: { serverId: 'home', machineId: 'machine' },
                profileId: 'my-work',
            }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        }
        expect(presetReads).toBe(1);
        expect(roleResolutions).toBe(1);
        expect(births).toHaveLength(1);
        const launch = births[0];
        expect(launch.admittedInput).toMatchObject({
            agentTarget: target, modelSelection, permissionMode: 'read-only',
            roleId: 'assistant', directory: ingress === 'released daemon spawn'
                ? { kind: 'path', path: '/released-start' } : { kind: 'managed' },
            initialToolCalls: 'hidden',
            codingPromptBehaviorOverrides: { planStepsGuidance: false, workingWithHelpersGuidance: false },
        });
        if (prepareSessionSpawnNewInput) {
            expect(launch.context?.sessionCreationDefaults?.startSettingsApplied?.usageLimitRecoveryPreference)
                .toMatchObject({ value: 'wait', source: 'preset' });
        }
        expect(launch.initialTriggers).toEqual([automation]);
        // Only the starting computer knows whether it can follow a saved Direct, so it travels beside the start.
        expect(launch.admittedInput?.transcriptStorage).toBeUndefined();
        expect(launch.admittedInput).not.toHaveProperty('admittedPresetSecretBindingsV1');
        expect(launch.context).toMatchObject({
            admittedPresetSecretBindingsV1: {
                requirements: [{ name: 'TOKEN', required: true }],
                bindings: { TOKEN: { ref: 'work-secret-reference' } },
                directTargets: [key],
            },
        });
        // This fixture observes the Action's admitted Role ID. The native CLI owner writes its birth snapshot.
        expect(applyInitialSessionCreationFactsToMetadata({}, launch.admittedInput ?? {}).work.viewPreferences)

            .toMatchObject({ toolCalls: 'hidden' });

        if (ingress === 'released daemon spawn') {
            const actionsSettings = normalizeActionsSettingsV1({ v: 1, actions: {
                'session.spawn_new': { approvalRequiredSurfaces: ['cli'] },
            } });
            const deferred = await executeLegacyDaemonPresetStart({
                options: SpawnDaemonSessionRequestSchema.parse({
                    directory: '/released-start', profileId: 'my-work', spawnNonce: 'work-from-preset-reviewed', agent: 'codex',
                }),
                executionTarget: { serverId: 'home', machineId: 'machine' },
                execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, actionsSettings }),
            });
            expect(deferred).toMatchObject({ type: 'error', errorDetail: { code: 'approval_required' } });
            expect(approvals).toHaveLength(1);
            expect(births).toHaveLength(1);
        }
    });
});
