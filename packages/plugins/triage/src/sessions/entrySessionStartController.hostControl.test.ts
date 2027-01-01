import { describe, expect, it, vi } from 'vitest';
import { PluginUiOpenNewSessionRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import { createTriageEntrySessionStartController, type TriageStartHostV1, type TriageEntrySessionStartRequestV1 } from './entrySessionStartController.js';
import { TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, TriageStartEntrySessionInputV1Schema } from '../actions/entrySessionProtocol.js';
import { TriageRunConfiguredActionInputV1Schema } from '../actions/configuredActionRunProtocol.js';
import { applyTriageActionLaunchModeV1, TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { describeTriageEntrySessionPhaseV1 } from '../ui/header/sessionStartOutcome.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../internalTasks/identity.js';
import { INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1 } from '../internalTasks/configuration.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';

import { TESTKIT_SPAWN_REQUEST } from './testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1 } from './actionResolution.js';
import { TRIAGE_PROJECTS_LIST_ACTION_ID_V1 } from './projectCandidates.js';

const request: TriageEntrySessionStartRequestV1 = {
    action: TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'fix')!,
    entryRef: testkitEntryRef(), display: { scopeLabel: 'example/repository', locator: { v: 1 } },
    sourceInstance: { source: testkitEntryRef().source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
    presentation: { label: 'Example issue' },
};
describe('Session start host-control preparation', () => {
    const taskEntry = {
        ...request,
        action: applyTriageActionLaunchModeV1(request.action, 'start')!,
        entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-created') },
        sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId },
        resolvedReferences: { status: 'resolved' },
        taskVersion: 4,
        pageOwned: true,
    } as const;

    const replaceAttempt = { sessionId: 'earlier-worker' };
    it.each([
        { name: 'Task Hand over with Add instructions', entry: { ...taskEntry, replaceAttempt },
            mode: 'review', taskComposer: 'instructions', prompt: undefined, replaceAttempt },
        { name: 'Task Add instructions', entry: taskEntry, mode: 'review', taskComposer: 'instructions', prompt: undefined },
        { name: 'Task Add instructions through a typed handoff', entry: { ...taskEntry, requestedTask: 'fix' },
            mode: 'review', taskComposer: 'instructions', prompt: undefined },
        { name: 'Task with configured instructions', entry: taskEntry, mode: 'review', taskComposer: 'instructions',
            prompt: 'Check the cache first.', configuredPrompt: 'Check the cache first.' },
        { name: 'issue Add instructions', entry: { ...request, entryRef: testkitEntryRef({ kindId: 'issue' }) },
            mode: 'review', taskComposer: undefined, prompt: 'Fix this.' },
        { name: 'Add instructions in the issue page\'s own field',
            entry: { ...request, entryRef: testkitEntryRef({ kindId: 'issue' }), pageOwned: { title: 'Fix #7', placeholder: 'What should be done?' } },
            mode: 'review', taskComposer: 'question', prompt: undefined },
        { name: 'configured instructions in the issue page\'s own field',
            entry: { ...request, entryRef: testkitEntryRef({ kindId: 'issue' }), pageOwned: { title: 'Fix #7' } },
            mode: 'review', taskComposer: 'question', prompt: 'Check the cache first.', configuredPrompt: 'Check the cache first.' },
        { name: 'pull request Add instructions', entry: request, mode: 'review', taskComposer: undefined, prompt: 'Fix this.' },
    ] as const)('opens $name with the right draft input', async (scenario) => {
        const { entry, mode, taskComposer, prompt } = scenario;
        const openNewSession = vi.fn<NonNullable<TriageStartHostV1['openNewSession']>>().mockResolvedValue(undefined);
        const owner = createTriageEntrySessionStartController({
            openNewSession, version: () => ({ methods: ['openNewSession'] }),
        } as unknown as TriageStartHostV1);
        try {
            const action = applyTriageActionLaunchModeV1(entry.action, mode)!;
            if (action.target.kind !== 'agent') throw new Error('Expected a configured Agent action');
            const configuredPrompt = 'configuredPrompt' in scenario ? {
                status: 'resolved' as const, invocationId: 'check-cache', text: scenario.configuredPrompt,
            } : undefined;
            owner.getSnapshot().start({
                ...entry,
                action: configuredPrompt === undefined ? action : {
                    ...action, target: { ...action.target, promptInvocationId: configuredPrompt.invocationId },
                },
                resolvedReferences: { status: 'resolved', prompt: configuredPrompt },
            });
            await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
            const seed = openNewSession.mock.calls[0]?.[0];
            expect(seed?.taskComposer).toBe(taskComposer);
            const pageOwned = 'pageOwned' in entry ? entry.pageOwned : undefined;
            expect(seed?.pageOwned).toEqual(typeof pageOwned === 'object' ? { ...pageOwned, placeOpen: true } : pageOwned);
            expect(seed?.prompt).toBe(prompt);
            expect(seed?.postCreateAction?.input).toHaveProperty('entryRef', entry.entryRef);
            const claim = seed?.postCreateAction?.input as { take?: unknown } | undefined;
            expect(claim?.take).toEqual('taskVersion' in entry ? {
                expectedVersion: 4, ...('replaceAttempt' in scenario ? { replaceAttempt: scenario.replaceAttempt } : {}),
            } : undefined);
            expect(seed?.attachments).toHaveLength(1);
        } finally { owner.dispose(); }
    });

    it.each([
        { folders: 1, pageOwned: { title: 'Fix #7' }, placement: { directory: '/test/workspace-0' }, query: 'saved' },
        { folders: 2, pageOwned: { title: 'Fix #7', placeOpen: true }, placement: { directory: '/test/workspace-0' }, query: 'repository' },
        { folders: 0, pageOwned: { title: 'Fix #7', placeOpen: true }, placement: undefined, query: 'repository' },
    ] as const)('opens Fix with a valid checkout seed and scopes the picker when $folders folders leave the place open', async ({ folders, pageOwned, placement, query }) => {
        const openNewSession = vi.fn<NonNullable<TriageStartHostV1['openNewSession']>>(async seed => {
            PluginUiOpenNewSessionRequestV1Schema.parse(seed);
        });
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/repository' } as const;
        const executeAction: TriageStartHostV1['executeAction'] = async (action) => {
            if (action === TRIAGE_PROJECTS_LIST_ACTION_ID_V1) return { items: Array.from({ length: folders }, (_, index) => ({
                projectKey: { id: `workspace_${index}` }, ...TESTKIT_SPAWN_REQUEST.executionTarget,
                rootPath: `/test/workspace-${index}`, label: 'example/repository', reachable: true, forge: repository,
            })), truncated: false };
            if (action === TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1) return {
                items: [{ id: 'existing-checkout', name: 'Existing checkout', checkout: 'reuse_workspace' }], coverage: 'complete',
            };
            throw new Error('Unexpected host action');
        };
        const owner = createTriageEntrySessionStartController({
            executeAction, openNewSession, version: () => ({ methods: ['openNewSession'] }),
        } as unknown as TriageStartHostV1);
        try {
            owner.getSnapshot().start({
                ...request, entryRef: testkitEntryRef({ kindId: 'issue' }), repository, pageOwned: { title: 'Fix #7' },
                action: applyTriageActionLaunchModeV1({ ...request.action, profileId: 'existing-checkout' }, 'review')!,
            });
            await vi.waitFor(() => {
                expect(openNewSession).toHaveBeenCalledOnce();
                expect(owner.getSnapshot().phase).toEqual({ kind: 'idle' });
            });
            const seed = openNewSession.mock.calls[0]?.[0];
            expect(seed?.pageOwned).toEqual(pageOwned);
            expect(seed?.checkoutIntent).toBe('reuseWorkspace');
            expect(seed?.placement).toEqual(placement && expect.objectContaining(placement));
            expect(seed?.projectQuery).toEqual(query === 'repository' ? { kind: query, repository } : { kind: query });
        } finally { owner.dispose(); }
    });

    it.each([
        { failureCode: 'session_checkout_choice_required', pageOwned: { title: 'Fix #7', placeOpen: true } },
        { failureCode: 'session_checkout_choice_unavailable', pageOwned: { title: 'Fix #7', placeOpen: true } },
        { failureCode: 'machine_target_not_current', pageOwned: { title: 'Fix #7' } },
    ] as const)('opens the page\'s own field after $failureCode and asks for the place only when the place was refused', async ({ failureCode, pageOwned }) => {
        const openNewSession = vi.fn<NonNullable<TriageStartHostV1['openNewSession']>>().mockResolvedValue(undefined);
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/repository' } as const;
        const executeAction: TriageStartHostV1['executeAction'] = async (action) => {
            if (action === TRIAGE_PROJECTS_LIST_ACTION_ID_V1) return { items: [{
                projectKey: { id: 'workspace_1' }, ...TESTKIT_SPAWN_REQUEST.executionTarget,
                rootPath: '/test/workspace', label: 'example/repository', reachable: true, forge: repository,
            }], truncated: false };
            if (action === TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1) return {
                items: [{ id: 'existing-checkout', name: 'Existing checkout', checkout: 'reuse_workspace' }], coverage: 'complete',
            };
            if (typeof action !== 'string' && action.localId === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                return { v: 1, type: 'creationFailed', failureCode };
            }
            throw new Error('Unexpected host action');
        };
        const owner = createTriageEntrySessionStartController({
            executeAction, openNewSession, version: () => ({ methods: ['openNewSession'] }),
        } as unknown as TriageStartHostV1);
        try {
            owner.getSnapshot().start({
                ...request, entryRef: testkitEntryRef({ kindId: 'issue' }), repository, pageOwned: { title: 'Fix #7' },
                action: applyTriageActionLaunchModeV1({ ...request.action, profileId: 'existing-checkout' }, 'start')!,
                fixButton: 'button', resolvedAgentTarget: TESTKIT_SPAWN_REQUEST.agentTarget,
            });
            await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
            expect(openNewSession.mock.calls[0]?.[0].pageOwned).toEqual(pageOwned);
        } finally { owner.dispose(); }
    });

    const taskDefaultInstruction = 'Fais-le et montre-moi le résultat.';

    it.each([
        { name: 'stock Task Fix', entry: taskEntry, prompt: undefined, taskComposer: 'instructions' },
        { name: 'edited Task Fix', entry: taskEntry, prompt: 'Fix this. Check the cache first.', taskComposer: undefined, edited: true },
        { name: 'issue Fix', entry: { ...request, entryRef: testkitEntryRef({ kindId: 'issue' }) }, prompt: 'Fix this.', taskComposer: undefined },
        { name: 'pull request Fix', entry: request, prompt: 'Fix this.', taskComposer: undefined },
    ] as const)('opens named $name without a Project with the right draft input', async (scenario) => {
        const openNewSession = vi.fn<NonNullable<TriageStartHostV1['openNewSession']>>().mockResolvedValue(undefined);
        const owner = createTriageEntrySessionStartController({
            openNewSession, version: () => ({ methods: ['openNewSession'] }),
        } as unknown as TriageStartHostV1);
        try {
            const action = applyTriageActionLaunchModeV1(scenario.entry.action, 'start')!;
            if (action.target.kind !== 'agent') throw new Error('Expected a configured Agent action');
            owner.getSnapshot().start({
                ...scenario.entry,
                action: 'edited' in scenario ? {
                    ...action, target: { ...action.target, seededFallbackInstruction: scenario.prompt },
                } : action,
                fixButton: 'button',
                resolvedAgentTarget: TESTKIT_SPAWN_REQUEST.agentTarget,
                resolvedReferences: { status: 'resolved' },
                taskDefaultInstruction,
            });
            await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
            const seed = openNewSession.mock.calls[0]?.[0];
            expect(seed?.prompt).toBe(scenario.prompt);
            expect(seed?.taskComposer).toBe(scenario.taskComposer);
            expect(seed?.agentTarget).toEqual(TESTKIT_SPAWN_REQUEST.agentTarget);
        } finally { owner.dispose(); }
    });

    it.each([
        { name: 'stock Task Fix', entry: taskEntry, text: taskDefaultInstruction },
        { name: 'edited Task Fix', entry: taskEntry, text: 'Fix this. Check the cache first.', edited: true },
        { name: 'issue Fix', entry: { ...request, entryRef: testkitEntryRef({ kindId: 'issue' }) }, text: 'Fix this.' },
        { name: 'pull request Fix', entry: request, text: 'Fix this.' },
    ] as const)('sends the right first message for named $name with a Project', async (scenario) => {
        const openNewSession = vi.fn();
        const profile = { id: 'existing-checkout', name: 'Existing checkout', checkout: 'reuse_workspace' };
        const project = {
            projectKey: { id: 'workspace_1' },
            ...TESTKIT_SPAWN_REQUEST.executionTarget,
            rootPath: '/test/workspace',
            label: 'example/repository',
            reachable: true,
            forge: { kind: 'github', deployment: 'https://github.com', repository: 'example/repository' },
        } as const;
        const inputs: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const executeAction: TriageStartHostV1['executeAction'] = async (action, input) => {
            if (action === TRIAGE_PROJECTS_LIST_ACTION_ID_V1) return { items: [project], truncated: false };
            if (action === TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1) return { items: [profile], coverage: 'complete' };
            if (typeof action === 'string' || action.localId !== TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                throw new Error('Unexpected host action');
            }
            inputs.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return { v: 1, type: 'opened', disposition: 'created', sessionId: 'new-session', delivery: 'accepted' };
        };
        const owner = createTriageEntrySessionStartController({
            executeAction, openNewSession,
            selectActionInput: async () => { throw new Error('Already selected the Session'); },
            version: () => ({ methods: [] }),
        });
        try {
            const action = applyTriageActionLaunchModeV1({ ...scenario.entry.action, profileId: profile.id }, 'start')!;
            if (action.target.kind !== 'agent') throw new Error('Expected a configured Agent action');
            owner.getSnapshot().start({
                ...scenario.entry,
                action: 'edited' in scenario ? {
                    ...action, target: { ...action.target, seededFallbackInstruction: scenario.text },
                } : action,
                fixButton: 'button',
                resolvedAgentTarget: TESTKIT_SPAWN_REQUEST.agentTarget,
                resolvedReferences: undefined,
                taskDefaultInstruction,
                repository: project.forge,
            });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', result: { type: 'opened' } });
            expect(inputs).toMatchObject([{
                destination: { kind: 'new', materialization: { directory: project.rootPath } },
                delivery: { text: scenario.text },
            }]);
            expect(openNewSession).not.toHaveBeenCalled();

            if ('taskVersion' in scenario.entry) {
                const recipient = { serverId: 'session-home', sessionId: 'existing-session' };
                const sendAction = {
                    ...scenario.entry.action,
                    target: {
                        ...action.target,
                        delivery: 'send' as const,
                        ...('edited' in scenario ? { seededFallbackInstruction: scenario.text } : {}),
                    },
                };
                const prepared = await owner.getSnapshot().prepareAction({
                    ...scenario.entry, action: sendAction, taskDefaultInstruction,
                }, { signal: new AbortController().signal }, recipient);
                const send = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
                expect(send.taskTake?.delivery.text).toBe(inputs[0]?.delivery?.text);
            }
        } finally { owner.dispose(); }
    });

    it('opens Ask on a Happier Task with its reference and without seeded text', async () => {
        const openNewSession = vi.fn<NonNullable<TriageStartHostV1['openNewSession']>>().mockResolvedValue(undefined);
        const owner = createTriageEntrySessionStartController({
            openNewSession, version: () => ({ methods: ['openNewSession'] }),
        } as unknown as TriageStartHostV1);
        try {
            const ask = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'ask')!;
            owner.getSnapshot().start({ ...taskEntry, action: ask, take: { expectedVersion: 4 } });
            await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
            const seed = openNewSession.mock.calls[0]?.[0];
            expect(seed?.taskComposer).toBe('question');
            expect(seed?.pageOwned).toBe(true);
            expect(seed?.prompt).toBeUndefined();
            expect(seed?.postCreateAction?.input).not.toHaveProperty('take');
            expect(seed?.attachments).toHaveLength(1);
        } finally { owner.dispose(); }
    });

    it.each([
        { workspaceMode: 'reference_only', name: 'retries the same Crew member and claim after uncertain delivery' },
        { workspaceMode: 'repository', name: 'retries the same Crew member and claim after uncertain delivery for a repository action' },
    ] as const)('$name', async ({ workspaceMode }) => {
        const sessionId = 'lead-session';
        const chosen = {
            ...taskEntry,
            action: { ...taskEntry.action, workspaceMode },
            take: { expectedVersion: 4 },
            settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/test/workspace' } },
            crew: { crewId: 'release-crew', crewRowId: 'check-imports' },
        } as const;
        const session = { v: 1, disposition: 'created', sessionId,
            sessionAddress: { serverId: 'crew-home', sessionId }, taskClaim: { attempt: { sessionId }, version: 5 } } as const;
        const pending = { ...session, type: 'openPending', delivery: 'outcomeUnknown', retryDelivery: true } as const;
        const executeAction = vi.fn()
            .mockResolvedValueOnce(pending)
            .mockResolvedValueOnce({ ...session, type: 'opened', delivery: 'accepted' });
        let keys = 0;
        const owner = createTriageEntrySessionStartController({ executeAction } as TriageStartHostV1, {
            mintCreationKey: () => `task-key-${++keys}`,
        });
        try {
            owner.getSnapshot().start(chosen);
            await vi.waitFor(() => expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', result: pending }));
            const input = executeAction.mock.calls[0]?.[1];
            expect(input).toMatchObject({
                destination: { kind: 'crew', crewId: chosen.crew.crewId, crewRowId: chosen.crew.crewRowId },
                entryRef: chosen.entryRef, sourceInstanceId: chosen.sourceInstance.sourceInstanceId, take: chosen.take,
            });

            owner.getSnapshot().start(taskEntry);
            await vi.waitFor(() => expect(executeAction).toHaveBeenCalledTimes(2));
            expect(executeAction.mock.calls[1]?.[1]).toEqual({
                ...input, resume: { phase: 'openPending', sessionId, serverId: 'crew-home', disposition: 'created', taskClaim: session.taskClaim },
            });
        } finally { owner.dispose(); }
    });

    it.each([
        { type: 'workspacePreparationFailed', choice: 'default' },
        { type: 'workspacePreparationFailed', choice: 'branch' },
        { type: 'creationFailed', choice: 'default' },
        { type: 'creationFailed', choice: 'branch' },
        { type: 'creationFailed', choice: 'committed' },
    ] as const)('handles $type with the $choice base choice without changing the original destination', async ({ type, choice }) => {
        const inputs: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const baseUnavailable = { predecessor: { ownerAccountId: 'owner', taskId: 'build' }, choices: ['branch', 'default'] };
        const openNewSession = vi.fn<NonNullable<TriageStartHostV1['openNewSession']>>().mockResolvedValue(undefined);
        const owner = createTriageEntrySessionStartController({
            openNewSession, version: () => ({ methods: ['openNewSession'] }),
            executeAction: async (action, input) => {
                if (typeof action === 'string' || action.localId !== TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                    throw new Error('Unexpected host action');
                }
                inputs.push(TriageStartEntrySessionInputV1Schema.parse(input));
                if (inputs.length !== 1) return { v: 1, type: 'opened', sessionId: 'created', disposition: 'created', delivery: 'accepted' };
                return type === 'workspacePreparationFailed'
                    ? { v: 1, type, reason: 'refused', retryable: false, failure: { codes: ['task_base_unavailable'] }, baseUnavailable }
                    : { v: 1, type, failureCode: 'task_base_unavailable', baseUnavailable,
                        ...(choice === 'committed' ? { committedSessionId: 'already-created' } : {}) };
            },
        } as TriageStartHostV1);
        try {
            owner.getSnapshot().start({
                ...taskEntry, pageOwned: { title: 'Fix Task' }, take: { expectedVersion: 4 },
                action: { ...taskEntry.action, workspaceMode: 'repository',
                    target: { kind: 'agent', delivery: 'send', promptInvocationId: null, seededFallbackInstruction: 'Verify the result.' } },
                openingText: 'Verify the result.',
                settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/test/workspace' } },
            });
            const refused = await owner.waitForSettled();
            expect(refused.phase).toMatchObject({ kind: 'settled', result: { type } });
            expect(inputs[0]).toMatchObject({ take: { expectedVersion: 4 }, delivery: { text: 'Verify the result.' } });
            if (choice === 'committed') {
                expect(refused.baseUnavailable).toBeUndefined();
                refused.retryWithProjectBase();
                refused.chooseBaseBranch();
                expect(inputs).toHaveLength(1);
                expect(openNewSession).not.toHaveBeenCalled();
                return;
            }
            expect(refused.baseUnavailable).toEqual(baseUnavailable);
            if (choice === 'branch') {
                refused.chooseBaseBranch();
                expect((await owner.waitForSettled()).authoringResult).toBe('seeded');
                expect(openNewSession).toHaveBeenCalledOnce();
                expect(openNewSession.mock.calls[0]?.[0]).toMatchObject({
                    agentTarget: TESTKIT_SPAWN_REQUEST.agentTarget,
                    pageOwned: { title: 'Fix Task', placeOpen: true },
                    placement: { kind: 'exactTarget', ...TESTKIT_SPAWN_REQUEST.executionTarget, directory: '/test/workspace' },
                    postCreateAction: { input: { entryRef: taskEntry.entryRef, take: inputs[0]?.take } },
                });
                expect(owner.getRecovery()).toBeNull();
                expect(inputs).toHaveLength(1);
                return;
            }
            refused.retryWithProjectBase();
            const settled = await owner.waitForSettled();
            expect(settled.phase).toMatchObject({ kind: 'settled', result: { type: 'opened', sessionId: 'created' } });
            expect(settled.baseUnavailable).toBeUndefined();
            expect(inputs).toHaveLength(2);
            expect(inputs[1]).toEqual({ ...inputs[0], take: { ...inputs[0]?.take, base: { kind: 'default' } } });
        } finally { owner.dispose(); }
    });

    it('reuses the unused Session when the same issue refuses Take twice', async () => {
        const inputs: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const unused = 'unused-session';
        const refusal = { v: 1, type: 'linkPending', sessionId: unused, disposition: 'created',
            outsideTake: { status: 'task_claimed', task: { ownerAccountId: 'account', taskId: 'task-a' },
                holder: { sessionId: 'winning-session' } } };
        const owner = createTriageEntrySessionStartController({
            executeAction: async (_id, input) => {
                inputs.push(TriageStartEntrySessionInputV1Schema.parse(input));
                return refusal;
            },
        } as TriageStartHostV1);
        const fix = { ...request, workflowSubject: 'issue' as const,
            action: { ...request.action, workspaceMode: 'reference_only' as const,
                target: { kind: 'agent' as const, delivery: 'send' as const, promptInvocationId: null,
                    seededFallbackInstruction: 'Fix this issue.' } },
            settlement: { executionTarget: { serverId: 'home-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'example.agent', localId: 'agent' } },
                directory: { kind: 'path', path: '/work' } },
        } satisfies TriageEntrySessionStartRequestV1;
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                owner.getSnapshot().start(fix);
                expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', result: refusal });
            }
            expect(inputs).toHaveLength(2);
            expect(inputs[0]).toMatchObject({ destination: { kind: 'new' } });
            expect(inputs[1]).toMatchObject({ resume: { phase: 'linkPending', sessionId: unused }, take: { kind: 'outside' } });
        } finally { owner.dispose(); }
    });

    it.each([
        { agent: 'Codex', pluginId: 'happier.codex', localId: 'codex', resumes: true },
        { agent: 'Claude', pluginId: 'happier.claude', localId: 'claude', resumes: false },
    ])('asks the picker again after outside Take refusal when it chooses $agent', async ({ pluginId, localId, resumes }) => {
        const unused = 'unused-session';
        const refusal = { v: 1, type: 'linkPending', sessionId: unused, disposition: 'created',
            outsideTake: { status: 'task_claimed', task: { ownerAccountId: 'account', taskId: 'task-a' },
                holder: { sessionId: 'winning-session' } } };
        const chosenCodex = { kind: 'agent', identity: { pluginId: 'happier.codex', localId: 'codex' } } as const;
        const chosenNext = { kind: 'agent', identity: { pluginId, localId } } as const;
        const project = { kind: 'sessionPlacement', candidate: {
            serverId: 'server-a', machineId: 'machine-a', rootPath: '/test/workspace',
        } } as const;
        const draft = { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/test/workspace' } };
        const selectActionInput = vi.fn()
            .mockResolvedValueOnce(project)
            .mockResolvedValueOnce({ kind: 'serverStartDraft', draft: { ...draft, agentTarget: chosenCodex } })
            .mockResolvedValueOnce(project)
            .mockResolvedValueOnce({ kind: 'serverStartDraft', draft: { ...draft, agentTarget: chosenNext } });
        const inputs: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const owner = createTriageEntrySessionStartController({
            executeAction: async (_id, input) => {
                inputs.push(TriageStartEntrySessionInputV1Schema.parse(input));
                return refusal;
            },
            selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as TriageStartHostV1);
        const fix = { ...request, workflowSubject: 'issue', resolvedReferences: { status: 'resolved' },
            action: { ...request.action, workspaceMode: 'reference_only',
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null,
                    seededFallbackInstruction: 'Fix this issue.' } },
            preference: { directory: '/test/workspace' },
        } as const satisfies TriageEntrySessionStartRequestV1;
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                owner.getSnapshot().start(fix);
                expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', result: refusal });
            }
            expect(selectActionInput.mock.calls.filter(([choice]) =>
                choice.hostAction?.projection === 'serverStartDraft')).toHaveLength(2);
            expect(inputs).toHaveLength(2);
            expect(inputs[0]).toMatchObject({ destination: { kind: 'new', spawn: { agentTarget: chosenCodex } } });
            expect(inputs[1]).toMatchObject({ destination: { kind: 'new', spawn: { agentTarget: chosenNext } } });
            if (resumes) {
                expect(inputs[1]?.resume).toMatchObject({ phase: 'linkPending', sessionId: unused });
                expect(inputs[1]?.destination).toEqual(inputs[0]?.destination);
            } else {
                expect(inputs[1]?.resume).toBeUndefined();
                expect(inputs[1]?.destination).not.toEqual(inputs[0]?.destination);
            }
        } finally { owner.dispose(); }
    });

    it.each(['compose', 'different agent', 'different text'] as const)(
        'starts fresh after outside Take refusal when the next press requests %s', async (change) => {
            const unused = 'unused-session';
            const refusal = { v: 1, type: 'linkPending', sessionId: unused, disposition: 'created',
                outsideTake: { status: 'task_claimed', task: { ownerAccountId: 'account', taskId: 'task-a' },
                    holder: { sessionId: 'winning-session' } } };
            const nextAgent = { kind: 'agent', identity: { pluginId: 'example.agent', localId: 'another-agent' } } as const;
            const inputs: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
            const openNewSession = vi.fn(async () => {});
            const selectActionInput = vi.fn()
                .mockResolvedValueOnce({ kind: 'sessionPlacement', candidate: {
                    serverId: 'server-a', machineId: 'machine-a', rootPath: '/test/workspace',
                } })
                .mockResolvedValueOnce({ kind: 'cancelled' });
            const owner = createTriageEntrySessionStartController({
                executeAction: async (_id, input) => {
                    inputs.push(TriageStartEntrySessionInputV1Schema.parse(input));
                    return refusal;
                },
                openNewSession, selectActionInput, version: () => ({ methods: ['openNewSession', 'selectActionInput'] }),
            } as unknown as TriageStartHostV1);
            const fix = { ...request, workflowSubject: 'issue', resolvedReferences: { status: 'resolved' },
                action: { ...request.action, workspaceMode: 'reference_only',
                    target: { kind: 'agent', delivery: 'send', promptInvocationId: null,
                        seededFallbackInstruction: 'Fix this issue.' } },
                settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/test/workspace' } },
            } as const satisfies TriageEntrySessionStartRequestV1;
            try {
                owner.getSnapshot().start(fix);
                expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', result: refusal });
                if (change === 'compose') {
                    owner.getSnapshot().start({ ...fix, launchMode: 'review', settlement: undefined,
                        action: applyTriageActionLaunchModeV1(fix.action, 'review')! });
                    await owner.waitForSettled();
                    expect(openNewSession).toHaveBeenCalledTimes(1);
                    expect(inputs).toHaveLength(1);
                } else if (change === 'different agent') {
                    owner.getSnapshot().start({ ...fix, settlement: undefined, resolvedAgentTarget: nextAgent,
                        preference: { directory: '/test/workspace' } });
                    await owner.waitForSettled();
                    expect(selectActionInput.mock.calls[1]?.[0]).toMatchObject({
                        hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                        draft: { agentTarget: nextAgent },
                    });
                    expect(inputs).toHaveLength(1);
                } else {
                    owner.getSnapshot().start({ ...fix, action: { ...fix.action,
                        target: { ...fix.action.target, seededFallbackInstruction: 'Fix this after checking the logs.' } } });
                    await owner.waitForSettled();
                    expect(inputs).toHaveLength(2);
                    expect(inputs[1]).toMatchObject({
                        destination: { kind: 'new' }, delivery: { text: 'Fix this after checking the logs.' },
                    });
                    expect(inputs[1]?.resume).toBeUndefined();
                }
            } finally { owner.dispose(); }
        });

    it('offers the Workflow Project on a different computer and starts with the person’s changed choice', async () => {
        const original = {
            projectKey: { id: 'old-project' }, serverId: 'server-a', machineId: 'old-machine',
            rootPath: '/old/job', label: 'Old job', reachable: true,
        };
        const chosenAtWorkflowStart = {
            ...original, projectKey: { id: 'project-b' }, machineId: 'other-machine',
            rootPath: '/other/project', label: 'Project B',
        };
        const settlement = {
            ...TESTKIT_SPAWN_REQUEST,
            executionTarget: { serverId: original.serverId, machineId: original.machineId },
            directory: { kind: 'path', path: original.rootPath },
        };
        const selectActionInput = vi.fn(async (_input: unknown) => ({ kind: 'serverStartDraft', draft: settlement }));
        const inputs: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const executeAction: TriageStartHostV1['executeAction'] = async (action, input) => {
            if (action === TRIAGE_PROJECTS_LIST_ACTION_ID_V1) {
                return { items: [original, chosenAtWorkflowStart], truncated: false };
            }
            inputs.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return { v: 1, type: 'opened', disposition: 'created', sessionId: 'new-session', delivery: 'accepted' };
        };
        const owner = createTriageEntrySessionStartController({
            executeAction, selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as unknown as TriageStartHostV1);
        try {
            owner.getSnapshot().start({
                ...taskEntry, action: { ...taskEntry.action, workspaceMode: 'reference_only' },
                startWorkspaceRefId: chosenAtWorkflowStart.projectKey.id,
            });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', result: { type: 'opened' } });
            expect(selectActionInput).toHaveBeenCalledOnce();
            expect(selectActionInput.mock.calls[0]?.[0]).toMatchObject({
                hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                draft: { executionTarget: { serverId: chosenAtWorkflowStart.serverId, machineId: chosenAtWorkflowStart.machineId },
                    directory: chosenAtWorkflowStart.rootPath },
            });
            expect(inputs).toMatchObject([{
                destination: { kind: 'new', materialization: { directory: original.rootPath },
                    spawn: { executionTarget: { machineId: original.machineId } } },
            }]);
        } finally { owner.dispose(); }
    });

    it.each([
        { source: 'internal', entry: taskEntry },
        { source: 'tracker', entry: { ...request, action: taskEntry.action, resolvedReferences: taskEntry.resolvedReferences } },
    ])('seeds the selected Agent in the $source Task Start draft when placement needs setup', async ({ entry }) => {
        const selectActionInput = vi.fn()
            .mockResolvedValueOnce({ kind: 'sessionPlacement', candidate: {
                serverId: 'server-a', machineId: 'machine-a', rootPath: '/test/workspace',
            } })
            .mockResolvedValueOnce({ kind: 'cancelled' });
        const executeAction = vi.fn();
        const owner = createTriageEntrySessionStartController({
            executeAction, selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as unknown as TriageStartHostV1);
        try {
            const agentTarget = TESTKIT_SPAWN_REQUEST.agentTarget;
            owner.getSnapshot().start({
                ...entry, action: { ...entry.action, workspaceMode: 'reference_only' },
                preference: { directory: '/test/workspace' }, resolvedAgentTarget: agentTarget,
            });
            await vi.waitFor(() => expect(selectActionInput).toHaveBeenCalledTimes(2));
            expect(selectActionInput.mock.calls[1]?.[0]).toMatchObject({
                hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                draft: { agentTarget },
            });
            expect(executeAction).not.toHaveBeenCalled();
        } finally { owner.dispose(); }
    });

    it.each([
        ['task_claimed', 'plugins.triage.tasks.give.refused.claimed'],
        ['task_version_conflict', 'plugins.triage.tasks.give.refused.changed'],
        ['failed', 'plugins.triage.surface.session.handoffUncertain'],
        ['uncertain', 'plugins.triage.surface.session.handoffUncertain'],
        ['unavailable', 'plugins.triage.surface.session.handoffUncertain'],
        ['on_hold', 'plugins.triage.tasks.give.refused.paused'],
    ] as const)('reports an outside Take outcome %s with the existing notice', (code, labelKey) => {
        const task = { ownerAccountId: 'account', taskId: 'task-a' };
        const outsideTake = code === 'on_hold' || code === 'task_version_conflict'
            ? { status: 'refused' as const, reason: code, task }
            : code === 'task_claimed' ? { status: code, task, holder: { sessionId: 'holder' } }
            : code === 'unavailable' ? { status: code } : { status: code, reason: 'transport_unavailable' };
        const notice = describeTriageEntrySessionPhaseV1({ kind: 'settled', result: {
            v: 1, type: 'linkPending', sessionId: 'unused', disposition: 'created', outsideTake,
        } });
        expect(notice).toMatchObject({ labelKey, ...(code === 'on_hold' ? { failureCode: code } : {}) });
    });
    it.each(['explicit Stop', 'ordinary exit', 'another Home'] as const)(
        'discloses only a person-Stop hold on the picked Session (%s)', async (outcome) => {
            const session = { sessionId: 'session-a', serverId: 'home-a' };
            const readSession = vi.fn<NonNullable<TriageStartHostV1['readSession']>>().mockResolvedValue({
                ...session, serverId: outcome === 'another Home' ? 'home-b' : session.serverId,
                lifecycle: 'inactive', runtime: 'unknown', operational: 'idle', workStatus: { state: 'idle' },
                ...(outcome === 'ordinary exit' ? {} : { hasExplicitStopHold: true }),
            });
            const owner = createTriageEntrySessionStartController({ readSession } as TriageStartHostV1);
            try {
                const prepared = await owner.getSnapshot().prepareAction({
                    ...request, destinationChoice: 'existingSession',
                }, { signal: new AbortController().signal }, session);
                const parsed = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
                expect(parsed.handoff.sessionChoice).toEqual({
                    kind: 'existing', session: { selector: 'sessions', addresses: [session] },
                });
                expect(describeTriageEntrySessionPhaseV1(owner.getSnapshot().phase)).toBeNull();
                if (outcome === 'explicit Stop') {
                    expect(parsed).toHaveProperty('recipientStopNotice', 'Stopped by a person');
                } else {
                    expect(parsed).not.toHaveProperty('recipientStopNotice');
                }
            } finally { owner.dispose(); }
        });
    it('presents a person-stopped Send receipt as attention with the original cause', () => {
        const session = { sessionId: 'session-a', serverId: 'home-a' };
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        try {
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: {
                kind: 'sendResult', session, result: { status: 'failed', code: 'resume_failed',
                    localId: 'native-receipt', admissionResult: { status: 'accepted', localId: 'native-receipt' },
                    errorDetail: { kind: 'launch_error', code: 'held_by_person', message: 'Explicit Stop hold' } },
            } } });
            expect(describeTriageEntrySessionPhaseV1(owner.getSnapshot().phase, { sessionName: 'Release checks' })).toMatchObject({
                tone: 'attention', label: 'Release checks is stopped by a person.',
                failure: { codes: expect.arrayContaining(['held_by_person']) },
            });
        } finally { owner.dispose(); }
    });
    it('replaces physical outcomes when automation starts a different run', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: { kind: 'entryExecution', status: 'seeded' }, status: 'seeded' } });
            owner.getSnapshot().start({ ...request, action: { ...request.action,
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null } } });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'instructionMissing' });
            expect(owner.getSnapshot().configuredResult).toBeNull();
        } finally { owner.dispose(); }
    });
    it('allows a fresh physical preparation after a settled host refusal', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'error', code: 'denied', message: 'Permission denied', retryable: false });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'dispatch' });
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).not.toBeNull();
        } finally { owner.dispose(); }
    });
    it('preserves known outcomes and refuses another start after the outer response is lost', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        const known = { v: 1, handoff: { kind: 'entryExecution', status: 'seeded' }, status: 'seeded' } as const;
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'success', result: known });
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'outcomeUnknown', code: 'timeout', message: 'Lost outer response' });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'handoffOutcomeUnknown' });
            expect(owner.getSnapshot().configuredResult).toEqual(known);
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).toBeNull();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'priorHandoffOutcomeUnknown' });
        } finally { owner.dispose(); }
    });
    it('forgets an uncertain configured request when explicitly reset', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        const session = { serverId: 'home-a', sessionId: 'session-a' };
        const options = { signal: new AbortController().signal };
        try {
            expect(await owner.getSnapshot().prepareAction(request, options, session)).not.toBeNull();
            owner.getSnapshot().settleAction({ status: 'success', result: {
                v: 1, handoff: { kind: 'uncertain', phase: 'send', session },
            } });
            expect(owner.getSnapshot().configuredResult?.handoff.kind).toBe('uncertain');

            owner.getSnapshot().reset();
            expect(owner.getSnapshot().phase.kind).toBe('idle');
            expect(await owner.getSnapshot().prepareAction(request, options, session)).not.toBeNull();
            expect(owner.getSnapshot().configuredResult).toBeNull();
            owner.getSnapshot().settleAction({ status: 'idle' });
            expect(owner.dispose(() => {})).toBe(false);
        } finally { owner.dispose(); }
    });
    it('reports an aborted prepared gesture as unknown instead of saying nothing started', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        const lifetime = new AbortController();
        try {
            await owner.getSnapshot().prepareAction(request, { signal: lifetime.signal });
            lifetime.abort();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'handoffOutcomeUnknown' });
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).toBeNull();
        } finally { owner.dispose(); }
    });
    it('prepares one configured run and consumes its recovery without a raw start invocation', async () => {
        const executeAction = vi.fn(async () => { throw Error('A host press alone executes the prepared Action'); });
        const owner = createTriageEntrySessionStartController({ executeAction } as unknown as TriageStartHostV1);
        try {
            const prepared = await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            const parsed = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
            expect(parsed.handoff.context).toEqual({ kind: 'entries', entries: [{ entryRef: request.entryRef,
                sourceInstanceId: request.sourceInstance.sourceInstanceId }], destination: 'single' });
            expect(executeAction).not.toHaveBeenCalled();
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: { kind: 'entryExecution', status: 'seeded' }, status: 'seeded' } });
            expect(owner.getSnapshot().authoringResult).toBe('seeded');
            expect(describeTriageEntrySessionPhaseV1(owner.getSnapshot().phase)).toBeNull();
            expect(owner.getSnapshot().phase.kind).toBe('handoffSettled');
        } finally { owner.dispose(); }
    });
    it('settles cancelled destination selection without invoking or retaining a busy phase', async () => {
        const executeAction = vi.fn(async (id: unknown) => {
            if (id === 'session.list') return { sessions: [{ id: 'session-a', serverId: 'home-a', updatedAt: 1 }], hasNext: false };
            throw Error('Cancelled preparation cannot invoke');
        });
        const selectActionInput = vi.fn(async () => ({ kind: 'cancelled' }));
        const owner = createTriageEntrySessionStartController({ executeAction,
            readSession: async () => ({ sessionId: 'session-a', serverId: 'home-a' }),
            selectActionInput,
        } as unknown as TriageStartHostV1);
        try {
            expect(await owner.getSnapshot().prepareAction({ ...request, destinationChoice: 'existingSession',
                action: { ...request.action, workspaceMode: 'reference_only' } },
                { signal: new AbortController().signal })).toBeNull();
            expect(selectActionInput).toHaveBeenCalledTimes(1);
            expect(owner.getSnapshot().phase.kind).toBe('idle');
            expect(executeAction.mock.calls.every(([id]) => id === 'session.list')).toBe(true);
        } finally { owner.dispose(); }
    });
});
