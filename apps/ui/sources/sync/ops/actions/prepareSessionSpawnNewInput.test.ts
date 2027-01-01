import { settingsDefaults } from '@/sync/domains/settings/settings';
import { describe, expect, it } from 'vitest';
import { buildManagedSessionDefaultsContext, resolveManagedSessionDefaults } from '@happier-dev/protocol/teams/managedDefaults';
import { SESSION_MESSAGE_COLLECT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import { projectSessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildNewSessionAuthoringDraftFromResolvedInputs, buildSessionSpawnNewInputV2FromAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { ExternalActionRequesterInvocationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readProjectTitle } from '@/sync/domains/workspaces/projectGroupDisplay';
import { prepareSessionStartActionInvocationV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createUiPrepareSessionSpawnNewInput } from './prepareSessionSpawnNewInput';

const projectAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const authoredAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const executionTarget = { serverId: 'home', machineId: 'selected' };
const projectTarget = { serverId: 'home', machineId: 'project-machine' };
const work = { id: 'work', label: 'Work', models: [], legs: [
    { group: { service: { pluginId: 'test.provider', localId: 'first' }, groupId: 'one' }, fallback: { agentTarget: projectAgent, modelId: 'fallback' } },
    { group: { service: { pluginId: 'test.provider', localId: 'second' }, groupId: 'two' } },
] };

describe('UI Session authoring preparation', () => {
    it('retains the selected order in the protected spawn invocation after the saved pool is deleted', async () => {
        const pool = work;
        let settings = { ...settingsDefaults, multiProviderPoolsV1: [pool] };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: async () => settings,
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }) });
        const prepared = await prepare({ executionTarget, directory: { kind: 'path', path: '/repo' },
            multiProviderPoolId: 'work' }, { surface: 'ui' });
        settings = { ...settings, multiProviderPoolsV1: [] };
        const invocation = ExternalActionRequesterInvocationV1Schema.parse({
            caller: { kind: 'host' }, surface: 'ui', authority: 'present_user', sessionCreationDefaults: prepared.defaults,
        });
        expect(invocation.sessionCreationDefaults).toMatchObject({ multiProviderPool: pool });
    });

    it.each(['work', undefined, null] as const)('preserves the meaning of the draft pool choice %s', async multiProviderPoolId => {
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: async () => ({ ...settingsDefaults, defaultMultiProviderPoolIdV1: 'work', multiProviderPoolsV1: [work] }),
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }),
            resolveDefaultAgentTarget: async () => projectAgent,
        });
        const prepared = await prepare({ executionTarget, directory: { kind: 'path', path: '/repo' }, multiProviderPoolId }, { surface: 'ui' });
        expect(prepared.input.executionTarget).toEqual(executionTarget);
        expect(prepared.input.agentTarget).toEqual(multiProviderPoolId === null ? projectAgent : undefined);
        expect(prepared.input.multiProviderPoolId).toBe(multiProviderPoolId);
    });

    it.each([undefined, 'mapped'] as const)('captures the implicit pool only when the authored model %s has a route', async modelId => {
        const { fallback: _fallback, ...leg } = work.legs[0]!;
        const pool = { ...work, legs: [leg], models: [[{ agentTarget: authoredAgent, modelId: 'mapped' }]] };
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: async () => ({ ...settingsDefaults, defaultMultiProviderPoolIdV1: 'work', multiProviderPoolsV1: [pool] }),
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }),
            resolveDefaultAgentTarget: async () => projectAgent,
        });
        const prepared = await prepare({
            executionTarget, directory: { kind: 'path', path: '/repo' },
            ...(modelId ? { modelSelectionInput: { modelId, updatedAt: 1 } } : {}),
        }, { surface: 'ui' });
        expect(prepared.defaults).toMatchObject({ multiProviderPool: modelId ? pool : null });
        expect(prepared.input.agentTarget).toEqual(modelId ? undefined : projectAgent);
    });

    it('preserves an omitted Agent when captured Project defaults coexist with an Account default pool', async () => {
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: async () => { throw new Error('Captured Project defaults already include their Settings inputs'); },
            readMultiProviderPoolSettings: () => ({ defaultMultiProviderPoolIdV1: 'work', multiProviderPoolsV1: [work] }),
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }),
        });
        const prepared = await prepare({ executionTarget, directory: { kind: 'path', path: '/repo' } }, {
            surface: 'ui', sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { defaultAgentTarget: projectAgent } }),
                authoredChoices: { executionTarget },
            },
        });
        expect(prepared.input.agentTarget).toBeUndefined();
        expect(prepared.input.multiProviderPoolId).toBeUndefined();
    });

    it('names the missing folder instead of failing without a cause', async () => {
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: async () => settingsDefaults,
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }) });
        await expect(prepare({ executionTarget, agentTarget: authoredAgent }, { surface: 'voice' })).rejects.toMatchObject({
            errorCode: 'invalid_parameters', details: { missing: 'directory' }, effectAttempted: false,
        });
    });

    it.each(['ui', 'voice'] as const)('carries the requester’s unique Team share into the %s spawn input', async surface => {
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: async () => settingsDefaults,
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }) });
        const prepared = await prepare({ executionTarget, agentTarget: authoredAgent, directory: { kind: 'path', path: '/repo' },
            initialAccess: { grants: [{ subject: { kind: 'team', teamId: 'requester-team' }, accessLevel: 'view', canApprovePermissions: false }] },
        }, { surface });
        expect(prepared.input.primaryTeamId).toBe('requester-team');
    });

    it('sends No primary Team with a Team grant and the separately captured defaults', async () => {
        const teamId = 'requester-team';
        const approvalProfileId = 'team-approval';
        const grants = [{ subject: { kind: 'team' as const, teamId }, accessLevel: 'view' as const, canApprovePermissions: false }];
        const draft = buildNewSessionAuthoringDraftFromResolvedInputs({
            executionTarget: { kind: 'machine', target: executionTarget },
            directory: '/repo', prompt: 'Start', agentTarget: authoredAgent, connectedServices: null,
            access: { grants }, primaryTeamId: null,
        });
        const input = buildSessionSpawnNewInputV2FromAuthoringDraft({
            draft, creationKey: 'no-primary-team', permissionMode: 'default', configurationUpdatedAtMs: 1,
        });
        const request = projectSessionSpawnNewActionAuthoringInputV2(input);
        expect.soft(request.primaryTeamId).toBeNull();
        const unexpectedRead = async (): Promise<never> => { throw new Error('Captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead, createLoader: () => ({ readSource: unexpectedRead }) });
        const context = buildManagedSessionDefaultsContext({ primaryTeamId: null, sharedTeamIds: [teamId],
            team: { id: teamId, policy: { managedDefaults: { team: { approvalProfileId }, groups: {} } } } });
        const prepared = await prepare(request, {
            surface: 'ui', sessionCreationDefaults: { context, authoredChoices: { executionTarget } },
        });
        expect(prepared.defaults.context).toMatchObject({ primaryTeamId: teamId, teamDefaults: { team: { approvalProfileId } } });
        expect(prepared.input).toMatchObject({ primaryTeamId: null, initialAccess: { grants } });
    });

    it.each([false, true])('preserves typed optional defaults notes without refusing authored creation, captured=%s', async captured => {
        const failure = { ok: false as const, errorCode: 'defaults_unavailable', error: 'defaults_unavailable', effectAttempted: false };
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: captured ? unexpectedRead : async () => settingsDefaults,
            createLoader: () => ({ readSource: unexpectedRead, readHome: async () => { throw new Error('Home unavailable'); } }) });
        const prepared = await prepare({ executionTarget, agentTarget: authoredAgent, directory: { kind: 'path', path: '/repo' } }, {
            surface: 'ui', ...(captured ? { sessionCreationDefaults: { context: buildManagedSessionDefaultsContext({}),
                unavailableDefaults: [failure], authoredChoices: { executionTarget, agentTarget: authoredAgent } } } : {}),
        });
        expect(prepared.input.executionTarget).toEqual(executionTarget);
        expect(prepared.input.agentTarget).toEqual(authoredAgent);
        expect(prepared.defaults.unavailableDefaults).toEqual([failure]);
    });

    it.each(['project-list', undefined] as const)('uses the captured Project roster or the current Account fallback (Project=%s)', async projectList => {
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured Project defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
            createLoader: () => ({ readSource: unexpectedRead }), readDefaultSubagentsCrewId: () => 'account-list',
            readProjectTitle: project => readProjectTitle({ workspaceRefs: [
                { id: 'checkout', serverId: 'home', machineId: 'selected', rootPath: '/home/ana/code/storefront', projectKey: 'web', createdAtMs: 1 },
            ], organizations: [] }, project),
        });
        let defaultSubagentsList: unknown;
        await prepare({ executionTarget, agentTarget: authoredAgent, directory: { kind: 'path', path: '/repo' },
            projectContext: { projectRef: { serverId: executionTarget.serverId, projectKey: 'web' } },
        }, { surface: 'ui', sessionCreationDefaults: {
            context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { subagentsCrewId: projectList } }),
            authoredChoices: { executionTarget, agentTarget: authoredAgent },
        } }, undefined, undefined, readList => { defaultSubagentsList = readList(); });
        expect(await defaultSubagentsList).toEqual(projectList
            ? { crewId: projectList, source: { kind: 'project_personal', name: 'storefront' } }
            : { crewId: 'account-list', source: { kind: 'account' } });
    });

    it('opens the applicable Project roster once while the independent Agent lookup is pending', async () => {
        const agentEntered = createDeferred<void>();
        const agentResult = createDeferred<typeof authoredAgent>();
        const reads: string[] = [];
        const crew = CrewArtifactV1Schema.parse({ name: 'Release crew', members: [
            { rowId: 'check', label: 'Checker', as: 'subagent', job: 'Check the release' },
        ] });
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: async () => { throw new Error('Captured defaults already include their inputs'); },
            createLoader: () => ({ readSource: async () => { throw new Error('Captured Project defaults already include their inputs'); } }),
            readDefaultSubagentsCrewId: () => 'account-list',
            resolveDefaultAgentTarget: () => {
                agentEntered.resolve();
                return agentResult.promise;
            },
        });
        const start = prepareSessionStartActionInvocationV1(prepare, {
            executionTarget, directory: { kind: 'path', path: '/repo' },
            projectContext: { projectRef: { serverId: executionTarget.serverId, projectKey: 'web' } },
        }, { surface: 'ui', sessionCreationDefaults: {
            context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { subagentsCrewId: 'project-list' } }),
            authoredChoices: { executionTarget },
        } }, { artifactAction: async ({ input }) => {
            const artifactId = (input as { artifactId: string }).artifactId;
            reads.push(artifactId);
            return { artifact: { artifactId, ownerAccountId: 'account', access: 'view', publicAudience: 'none',
                header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew),
                revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 } };
        } });
        await Promise.race([agentEntered.promise, start]);
        const whileAgentWasPending = [...reads];
        agentResult.resolve(authoredAgent);
        const admitted = await start;
        expect(whileAgentWasPending).toEqual(['project-list']);
        expect(reads).toEqual(['project-list']);
        expect(admitted.input.agentTarget).toEqual(authoredAgent);
        expect(admitted.context.admittedSessionRolesV1?.crew).toMatchObject({
            source: { kind: 'project_personal' }, rows: crew.members,
        });
    });

    it('applies the controller approval profile to fresh Cloud and preserves retained defaults', async () => {
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: async () => ({
                ...settingsDefaults,
                actionsSettingsV1: {
                    ...settingsDefaults.actionsSettingsV1,
                    machineApprovalProfiles: { [executionTarget.machineId]: 'cloud-controller-approval' },
                },
            }),
            createLoader: () => ({ readSource: async () => { throw new Error('No Source was requested'); } }),
        });
        const base = {
            executionTarget,
            agentTarget: projectAgent,
            directory: { kind: 'managed' },
            sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
            initialInput: { text: 'Start in the saved environment' },
        } as const;
        const configuration = {
            mode: { value: null, updatedAtMs: 0 },
            model: { value: null, updatedAtMs: 0 },
            permissionIntent: { value: null, updatedAtMs: 0 },
            options: {},
        };
        const selection = { kind: 'provider_session.v1', source: 'cloud' } as const;
        const fresh = await prepare({
            ...base, configuration: { ...configuration, providerEnvironment: { selection: { savedEnvironmentId: 'environment-5' } } },
        }, { surface: 'ui' });
        const retained = await prepare({
            ...base, configuration: { ...configuration, providerSessionResume: { ...selection, providerSessionId: 'thread-8' } },
        }, { surface: 'ui' }, undefined, undefined, () => {
            throw new Error('A retained Session must not open a roster from current defaults');
        });

        expect(fresh.defaults.context.memberDefaults?.approvalProfileId).toBe('cloud-controller-approval');
        expect(fresh.input.configuration?.providerEnvironment).toEqual({ selection: { savedEnvironmentId: 'environment-5' } });
        expect(retained.defaults.context.memberDefaults?.approvalProfileId).toBeUndefined();
    });

    it.each([
        { start: 'provider', afterMinutes: null },
        { start: 'replay', afterMinutes: 7 },
    ] as const)('uses the admitted Account Collect choice without rereading settings for a $start start', async ({ start, afterMinutes }) => {
        const unexpectedRead = async (): Promise<never> => { throw new Error('retained start must use its captured data'); };
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: unexpectedRead,
            readRawSettings: unexpectedRead,
            createLoader: () => ({ readSource: unexpectedRead }),
            capturedRawSettings: { [SESSION_MESSAGE_COLLECT_SETTING_ID]: { afterMinutes } },
        });
        const retained = start === 'provider'
            ? { configuration: {
                mode: { value: null, updatedAtMs: 0 },
                model: { value: null, updatedAtMs: 0 },
                permissionIntent: { value: null, updatedAtMs: 0 },
                options: {},
                providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'thread-8' } as const,
            } }
            : { sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'source', forkPoint: { type: 'latest' } } as const };
        const prepared = await prepare({
            executionTarget, agentTarget: authoredAgent, directory: { kind: 'path', path: '/repo' }, ...retained,
        }, { surface: 'ui' });
        expect(prepared.defaults.sessionMessageCollect).toMatchObject({
            source: 'member', value: { afterMinutes },
        });
    });

    it('uses native Account Agent preference for a Preset without querying its hidden controller inventory', async () => {
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const queriedTargets: unknown[] = [];
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
            createLoader: () => ({ readPersonalDefaults: unexpectedRead, readSource: unexpectedRead, readTeam: unexpectedRead, readHome: unexpectedRead }),
            bindPreset: async () => ({ input: { selection: { kind: 'preset', homeId: 'home', id: 'shared', revision: 1 },
                controller: { machineId: 'hidden-controller', installationId: 'installed' } } }),
            resolveDefaultAgentTarget: async target => {
                queriedTargets.push(target);
                if (target) throw new Error('controller inventory is not admitted by a Preset');
                return projectAgent;
            },
        });
        const prepared = await prepare({ directory: { kind: 'path', path: '/project' } }, {
            surface: 'ui', sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { placement: { kind: 'preset', homeId: 'home', presetId: 'shared' } } }),
                authoredChoices: {},
            },
        });
        expect(prepared.input.agentTarget).toEqual(projectAgent);
        expect(prepared.input.executionTarget).toEqual({ serverId: 'home', machineId: 'hidden-controller' });
        expect(queriedTargets).toEqual([null]);
    });
    it('uses the native inventory default on the effective Project Machine only when Agent is unset', async () => {
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const inventoryTargets: unknown[] = [];
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
            createLoader: () => ({ readPersonalDefaults: unexpectedRead, readSource: unexpectedRead, readTeam: unexpectedRead, readHome: unexpectedRead }),
            resolveDefaultAgentTarget: async target => { inventoryTargets.push(target); return projectAgent; },
        });
        const prepared = await prepare({ executionTarget, directory: { kind: 'path', path: '/project' } }, {
            surface: 'ui', sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { placement: { kind: 'machine', target: projectTarget } } }),
                authoredChoices: {},
            },
        });
        expect(prepared.input.agentTarget).toEqual(projectAgent);
        expect(prepared.input.executionTarget).toEqual(projectTarget);
        expect(inventoryTargets).toEqual([projectTarget]);
    });
    it.each([
        ['nobody chose an Agent', {}, undefined, 'glm-4.7'],
        ['the Home names a model for it', {}, 'home-model', 'home-model'],
        ['the start names its own Agent', { agentTarget: projectAgent }, undefined, undefined],
    ] as const)('starts the Agent used last with the model used last: %s', async (_case, authored, homeModel, expected) => {
        const key = buildBackendTargetKeyV2(projectAgent);
        const model = (modelId: string, providerConnectionId: string | null) => SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1,
            ref: { agentTargetKey: key, providerConnectionId, modelId } });
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead, createLoader: () => ({ readSource: unexpectedRead }),
            resolveDefaultAgentTarget: async () => projectAgent,
            readRememberedModelSelection: (target, home) => buildBackendTargetKeyV2(target) === key && home === 'home'
                ? model('glm-4.7', 'my-connection') : null,
        });
        const prepared = await prepare({ executionTarget, directory: { kind: 'path', path: '/repo' }, ...authored }, {
            surface: 'ui', sessionCreationDefaults: { authoredChoices: { executionTarget, ...authored },
                context: buildManagedSessionDefaultsContext(homeModel
                    ? { home: { modelByAgentTargetKey: { [key]: model(homeModel, null) } } } : {}) },
        });
        expect(prepared.input.agentTarget).toEqual(projectAgent);
        expect(prepared.input.modelSelection?.ref.modelId).toBe(expected);
    });
    it('keeps the selected Muse Agent and model when sending a Project build draft', async () => {
        const muse = { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } as const;
        const modelSelection = { v: 1, updatedAt: 5, ref: {
            agentTargetKey: buildBackendTargetKeyV2(muse), providerConnectionId: null,
            modelId: 'muse-spark-1.3-contributor',
        } } as const;
        const draft = buildNewSessionAuthoringDraftFromResolvedInputs({
            executionTarget: { kind: 'machine', target: executionTarget },
            directory: '/project/checkout', prompt: 'Build this app', agentTarget: muse, modelSelection, connectedServices: null,
        });
        const input = buildSessionSpawnNewInputV2FromAuthoringDraft({
            draft, creationKey: 'project-build-first-send', permissionMode: 'default',
            configurationUpdatedAtMs: 5, initialMessage: draft.prompt,
        });
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: unexpectedRead, createLoader: () => ({ readSource: unexpectedRead }),
            resolveDefaultAgentTarget: async () => projectAgent,
        });
        // The composer selected Muse. The Account fallback would select another Agent, which has its own Home model default.
        const homeModel = { v: 1, updatedAt: 1, ref: { agentTargetKey: buildBackendTargetKeyV2(projectAgent),
            providerConnectionId: null, modelId: 'gpt-default' } } as const;
        const context = buildManagedSessionDefaultsContext({ home: {
            modelByAgentTargetKey: { [buildBackendTargetKeyV2(projectAgent)]: homeModel } } });
        const prepared = await prepare(projectSessionSpawnNewActionAuthoringInputV2(input), { surface: 'ui', sessionCreationDefaults: {
            context, authoredChoices: { executionTarget },
        } });
        expect(prepared.input).toMatchObject({ agentTarget: muse, modelSelection,
            initialInput: { text: 'Build this app' } });
        const preparedAgent = prepared.input.agentTarget;
        if (!preparedAgent) throw new Error('Expected the prepared start to select an Agent');
        const preparedAgentKey = buildBackendTargetKeyV2(preparedAgent);
        expect(prepared.input.modelSelection?.ref.agentTargetKey).toBe(preparedAgentKey);
        // The receiving Machine resolves model defaults from these choices; they must key by Muse too.
        const machineDecision = resolveManagedSessionDefaults({ ...prepared.defaults.context,
            agentTargetKey: preparedAgentKey,
            explicitChoices: { defaultAgentTarget: prepared.defaults.authoredChoices.agentTarget,
                modelByAgentTargetKey: { [preparedAgentKey]: modelSelection } } });
        expect(machineDecision.model.value?.ref.agentTargetKey).toBe(buildBackendTargetKeyV2(muse));
    });

    it('preserves explicit Machine sandbox and Project file intent through preparation', async () => {
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
            createLoader: () => ({ readPersonalDefaults: unexpectedRead, readSource: unexpectedRead, readTeam: unexpectedRead, readHome: unexpectedRead }),
            resolveDefaultAgentTarget: unexpectedRead });
        const sessionPlacement = { kind: 'machine', target: executionTarget, projectFiles: { kind: 'copy_once' },
            configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'fresh',
                provisioner: { pluginId: 'example.sandbox', localId: 'local' }, presetId: 'development' } } as const;
        const prepared = await prepare({ executionTarget, agentTarget: authoredAgent,
            directory: { kind: 'path', path: '/project' }, sessionPlacement }, {
            surface: 'ui', sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { placement: { kind: 'machine', target: projectTarget } } }),
                authoredChoices: { executionTarget, sessionPlacement, agentTarget: authoredAgent },
            },
        });
        expect(prepared.input.sessionPlacement).toEqual(sessionPlacement);
    });
    it.each([false, true])('keeps the already acquired managed target with optional placement carrier=%s', async withPlacement => {
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
            createLoader: () => ({ readPersonalDefaults: unexpectedRead, readSource: unexpectedRead, readTeam: unexpectedRead, readHome: unexpectedRead }),
            resolveDefaultAgentTarget: unexpectedRead });
        const sessionPlacement = { kind: 'managed', projectFiles: { kind: 'copy_once' } } as const;
        const prepared = await prepare({ executionTarget, agentTarget: authoredAgent,
            directory: { kind: 'path', path: '/project' }, ...(withPlacement ? { sessionPlacement } : {}),
            managedCreation: { homeId: 'home', managedId: 'acquired' } }, {
            surface: 'ui', sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { placement: { kind: 'machine', target: projectTarget } } }),
                authoredChoices: { agentTarget: authoredAgent,
                    sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'previously-selected' } },
            },
        });
        expect(prepared.input.executionTarget).toEqual(executionTarget);
        expect(prepared.input.sessionPlacement).toEqual(withPlacement ? sessionPlacement : { kind: 'machine', target: executionTarget });
        expect(prepared.input.managedCreation).toEqual({ homeId: 'home', managedId: 'acquired' });
        expect(prepared.defaults.managedPresetAcquisition).toBeUndefined();
    });
    it.each([false, true])('uses the captured Project context and preserves authored Agent choice=%s before native admission', async explicit => {
        // The capture already admitted the selected records. These I/O ports
        // must remain unused while the real builder/resolver and native admission run.
        const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
        const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
            createLoader: () => ({ readPersonalDefaults: unexpectedRead, readSource: unexpectedRead, readTeam: unexpectedRead, readHome: unexpectedRead }),
            resolveDefaultAgentTarget: unexpectedRead,
        });
        const prepared = await prepare({ executionTarget, directory: { kind: 'path', path: '/project' },
            ...(explicit ? { agentTarget: authoredAgent } : {}) }, {
            surface: 'ui', sessionCreationDefaults: {
                context: buildManagedSessionDefaultsContext({ personalDefaultsRow: { defaultAgentTarget: projectAgent,
                    placement: { kind: 'machine', target: projectTarget } } }),
                authoredChoices: explicit ? { agentTarget: authoredAgent, executionTarget } : {},
            },
        });
        expect(prepared.input.agentTarget).toEqual(explicit ? authoredAgent : projectAgent);
        expect(prepared.input.executionTarget).toEqual(explicit ? executionTarget : projectTarget);
        expect(prepared.defaults.authoredChoices).toEqual(explicit ? { agentTarget: authoredAgent, executionTarget } : {});
    });
});
