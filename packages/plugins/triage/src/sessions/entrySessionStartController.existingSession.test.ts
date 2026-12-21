import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginActionHandlerUnavailableFixture } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import type { PluginUiActionControlExecution, ComposerTransactionV1 } from '@happier-dev/plugin-sdk/ui';
import { PLUGIN_ACTION_INPUT_SCHEMAS, type ActionExecutorDeps } from '@happier-dev/protocol';
import { resolveActionSessionTargets } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { TRIAGE_ACCOUNT_ACTIONS } from '../accountDefinition.js';
import { ActionSessionAddressV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } from '@happier-dev/triage-protocol/v1';
import { createTriageRunConfiguredActionHandler } from '../actions/configuredActionRun.js';
import { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1, TriageRunConfiguredActionInputV1Schema,
    type TriageRunConfiguredActionInputV1 } from '../actions/configuredActionRunProtocol.js';
import { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import { testkitConfiguredInstance, testkitTriageActionId } from './testkit/entrySessionTestkit.test-support.js';
import { projectTriageEntrySessionSettlement } from '../ui/header/useEntrySessionStart.js';
import { createTriageEntrySessionStartController, type TriageEntrySessionStartRequestV1,
    type TriageStartHostV1 } from './entrySessionStartController.js';
import { describeTriageEntrySessionPhaseV1 } from '../ui/header/sessionStartOutcome.js';

function fixture(delivery: 'send' | 'compose' = 'send', rejected = false, uncertainOnce = false, dispatchFailure?: Extract<PluginUiActionControlExecution, { ok: false }>) {
    const entryRef = testkitEntryRef({ kindId: 'issue' });
    const request: TriageEntrySessionStartRequestV1 = {
        action: { actionId: 'ask', label: 'Ask', enabled: true, appliesTo: ['issue'], profileId: null,
            workspaceMode: 'reference_only', target: { kind: 'agent', promptInvocationId: null, delivery,
                ...(delivery === 'send' ? { seededFallbackInstruction: 'Investigate the issue.' } : {}) } },
        entryRef, display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
        sourceInstance: { source: entryRef.source, sourceInstanceId: testkitConfiguredInstance().instance.sourceInstanceId },
        presentation: { label: 'Issue context' },
    };
    const operands: TriageRunConfiguredActionInputV1[] = [];
    const addresses: ActionSessionAddressV1[] = [];
    const sends: Array<{ input: ReturnType<typeof PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send']['parse']>; options: unknown }> = [];
    const edits: ComposerTransactionV1[] = [];
    const unexpected: string[] = [];
    const boundaryErrors: unknown[] = [];
    let address: ActionSessionAddressV1 = { serverId: 'home-a', sessionId: 'same-session' };
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const host = {
        context: async () => ({ targetedContributions: {
            target: { pluginId: 'happier.triage', immutableGenerationId: 'target-1' },
            points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol, contributions: [{
                contributor: { pluginId: entryRef.source.pluginId, contributionId: entryRef.source.localId, immutableGenerationId: 'source-1' },
                protocol, descriptor: { v: 1, purpose: 'triage-source', displayName: 'Example source',
                    kinds: [{ id: 'issue', displayName: 'Issue', workflowSubject: 'issue' }] }, operations: [], surfaces: [],
            }] }] }],
        } }),
        readSession: async () => address,
        selectActionInput: async () => ({ kind: 'sessionAddress', session: address }),
        readComposer: async () => ({ status: 'ready', snapshot: { revision: 1,
            ref: { kind: 'session', sessionId: address.sessionId }, text: '', attachments: [],
            state: { editable: true }, capabilities: {} } }),
        applyComposer: async (_ref: unknown, transaction: ComposerTransactionV1) => { edits.push(transaction); return { status: 'applied' }; },
        executeAction: async (id: unknown, input: JsonValue, options?: unknown): Promise<unknown> => {
            const localId = testkitTriageActionId(id);
            if (localId === 'session.list') return { sessions: [{ id: address.sessionId, serverId: address.serverId, updatedAt: 1 }], hasNext: false };
            if (localId === 'actions/read-v1') return { v: 1, availability: 'parsed', revision: '1', actions: [request.action] };
            if (localId === 'entries/reobserve-v1') return { kind: 'observed', entryRef, observation: {
                sourceInstanceId: request.sourceInstance.sourceInstanceId, observedAtMs: 1,
                outcome: { kind: 'present', locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer() },
            } };
            if (localId === 'entries/read-detail-v1') return { kind: 'read', instance: testkitConfiguredInstance(), linkedSessions: [] };
            if (localId === 'sessions/link-entry-v1') return { v: 1, status: 'linked' };
            if (id === 'session.message.send') {
                sends.push({ input: PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'].parse(input), options });
                if (uncertainOnce && sends.length === 1) throw new Error('Reply lost at transport');
                return rejected ? { status: 'rejected', code: 'session_input_target_update_required' } : { status: 'accepted', localId: 'native-receipt' };
            }
            unexpected.push(String(id));
            throw new Error(`Unexpected Action ${String(id)}`);
        },
    };
    // Host UI/Action RPCs are the system boundary, not the internal configured handoff.
    const controller = createTriageEntrySessionStartController(host as unknown as TriageStartHostV1);
    const dispatch = async (input: JsonValue) => {
        const operand = TriageRunConfiguredActionInputV1Schema.parse(input);
        operands.push(operand);
        const declaration = TRIAGE_ACCOUNT_ACTIONS[TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1].sessionTarget;
        if (!declaration) throw new Error('Configured Action must declare its Session operand');
        // The authorized Home reference read is the only replaced admission boundary.
        const transport = { resolveSessionReference: async ({ sessionId, context }: Parameters<NonNullable<ActionExecutorDeps['resolveSessionReference']>>[0]) => {
            const authorized = [{ serverId: 'home-a', sessionId: 'same-session' }, { serverId: 'home-b', sessionId: 'same-session' }]
                .find(candidate => candidate.serverId === context.serverId && candidate.sessionId === sessionId);
            return authorized ? { kind: 'unique' as const, address: authorized } : { kind: 'none' as const };
        } } satisfies Pick<ActionExecutorDeps, 'resolveSessionReference'>;
        const sessionTargetsV1 = await resolveActionSessionTargets(transport, {
            actionId: 'action.invoke', declaration, input: operand,
            context: { surface: 'ui', authority: 'present_user', serverId: 'home-a' },
        });
        if (!sessionTargetsV1 || 'ok' in sessionTargetsV1) throw new PluginError({
            code: sessionTargetsV1 && 'ok' in sessionTargetsV1 ? sessionTargetsV1.errorCode : 'session_target_unavailable',
        });
        address = ActionSessionAddressV1Schema.parse(sessionTargetsV1.targets[0]);
        addresses.push(address);
        const context = { ui: host, signal: new AbortController().signal,
            sessionTargetsV1 } as unknown as PluginAccountActionContext;
        try { return await createTriageRunConfiguredActionHandler()(input, context); }
        catch (error) { boundaryErrors.push(error); throw error; }
    };
    const send = async (session?: ActionSessionAddressV1) => {
        const prepared = await controller.getSnapshot().prepareAction({ ...request, destinationChoice: 'existingSession' },
            { signal: new AbortController().signal }, session);
        if (prepared?.input === undefined) return null;
        const execution: PluginUiActionControlExecution = dispatchFailure ?? await dispatch(prepared.input)
            .then(result => ({ ok: true as const, result }))
            .catch((error: unknown) => {
                if (!(error instanceof PluginError)) throw error;
                return { ok: false as const, errorCode: error.code, error: error.message };
            });
        controller.getSnapshot().settleAction(projectTriageEntrySessionSettlement(execution, (_key, fallback) => fallback ?? 'Action failed'));
        return execution.ok ? controller.getSnapshot().configuredResult : null;
    };
    return { controller, request, send, operands, addresses, sends, edits, unexpected, boundaryErrors, setAddress: (value: ActionSessionAddressV1) => { address = value; } };
}

describe('entry existing Session handoff', () => {
    it('does not describe a known pre-handler refusal as an uncertain handoff', async () => {
        const missing = createPluginActionHandlerUnavailableFixture();
        const f = fixture('send', false, false, { ok: false, errorCode: missing.code, error: missing.message, effectAttempted: false });
        await f.send({ serverId: 'home-a', sessionId: 'same-session' });
        expect(f.controller.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'dispatch',
            failure: { codes: ['plugin_action_handler_missing'] } });
        expect(f.sends).toEqual([]);
    });
    it('retains the dispatch refusal and request identity for the existing failure presenter', async () => {
        const f = fixture('send', false, false, { ok: false, errorCode: 'target_unavailable',
            error: 'Recipient unavailable', requestId: 'send-request', effectAttempted: false });
        await f.send({ serverId: 'home-a', sessionId: 'same-session' });
        expect(f.controller.getSnapshot().phase).toMatchObject({ kind: 'unavailable',
            failure: { codes: ['target_unavailable'], requestId: 'send-request' } });
        expect(f.sends).toEqual([]);
    });

    it('leaves the Session untouched when the host confirmation is declined', async () => {
        const f = fixture('send', false, false, { ok: false, errorCode: 'plugin_action_current_intent_rejected',
            error: 'Declined', effectAttempted: false });
        await f.send({ serverId: 'home-a', sessionId: 'same-session' });
        expect(f.controller.getSnapshot().phase).toEqual({ kind: 'idle' });
        expect(f.sends).toEqual([]);
        expect(f.edits).toEqual([]);
    });

    it('keeps equal Session ids on two Homes distinct and returns native receipts', async () => {
        const f = fixture();
        for (const serverId of ['home-a', 'home-b']) {
            const session = { serverId, sessionId: 'same-session' };
            const result = await f.send(session);
            expect(f.boundaryErrors).toEqual([]);
            expect(result).toMatchObject({
                handoff: { kind: 'sendResult', session, result: { status: 'accepted', localId: 'native-receipt' } },
            });
        }
        expect(f.sends.map(send => send.options)).toEqual([
            expect.objectContaining({ sessionAddress: { serverId: 'home-a', sessionId: 'same-session' } }),
            expect.objectContaining({ sessionAddress: { serverId: 'home-b', sessionId: 'same-session' } }),
        ]);
        expect(f.unexpected).toEqual([]);
    });

    it('refuses an existing Session outside the authorized corpus before the configured handler sends', async () => {
        const f = fixture();
        await f.send({ serverId: 'unavailable-home', sessionId: 'same-session' });
        expect(f.controller.getSnapshot().phase).toMatchObject({ kind: 'unavailable',
            failure: { codes: ['session_target_unavailable'] } });
        expect(f.sends).toEqual([]);
        expect(f.edits).toEqual([]);
    });

    it('Find refuses an instructionless compose action rather than inventing a Fix instruction for Send', async () => {
        const f = fixture('compose');
        const session = { serverId: 'home-b', sessionId: 'same-session' };
        f.setAddress(session);
        await f.send();
        const settled = f.controller.getSnapshot();
        expect(settled.phase).toMatchObject({ kind: 'handoffSettled', result: {
            handoff: { kind: 'unavailable', reason: 'configuredActionUnavailable' },
        } });
        expect(f.operands[0]?.handoff).toMatchObject({ task: 'investigate', delivery: 'send',
            agentChoice: { kind: 'configured' }, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } } });
        expect(f.addresses).toEqual([session]);
        expect(f.edits).toEqual([]);
        expect(f.sends).toEqual([]);
        expect(f.unexpected).toEqual([]);
    });

    it('retains a configured Send refusal code for the host presenter', async () => {
        const f = fixture('send', true);
        const result = await f.send({ serverId: 'home-b', sessionId: 'same-session' });
        expect(result?.handoff).toMatchObject({ kind: 'sendResult', result: { status: 'rejected', code: 'session_input_target_update_required' } });
        expect(describeTriageEntrySessionPhaseV1(f.controller.getSnapshot().phase))
            .toMatchObject({ tone: 'warning', failureCode: 'session_input_target_update_required' });
    });

    it('retains the Send warning when the host result has no string recovery code', () => {
        const notice = describeTriageEntrySessionPhaseV1({
            kind: 'handoffSettled',
            result: { v: 1, handoff: { kind: 'sendResult', session: { serverId: 'home-b', sessionId: 'same-session' },
                result: { status: 'rejected', code: 42 } } },
        });
        expect(notice).toMatchObject({ tone: 'warning' });
        expect(notice).not.toHaveProperty('failureCode');
    });

    it.each([
        ['held_by_person', 'plugins.triage.surface.session.stoppedByPerson'],
        ['held_by_manager', 'plugins.triage.surface.session.heldIn'],
    ] as const)('names a person only for a Send a person held (%s)', (errorCode, labelKey) => {
        // A managing Session's hold reads as an ordinary wait: the person here cannot run that Session's Resume.
        expect(describeTriageEntrySessionPhaseV1({
            kind: 'handoffSettled',
            result: { v: 1, handoff: { kind: 'sendResult', session: { serverId: 'home-b', sessionId: 'same-session' },
                result: { status: 'held', failureCause: { errorCode } } } },
        })).toMatchObject({ labelKey });
    });

    it('leaves the picked Session quiet while the host awaits confirmation (N13)', async () => {
        const f = fixture();
        const session = { serverId: 'home-b', sessionId: 'same-session' };
        await f.controller.getSnapshot().prepareAction({ ...f.request, destinationChoice: 'existingSession' },
            { signal: new AbortController().signal }, session);
        const phase = f.controller.getSnapshot().phase;
        expect(phase).toEqual({ kind: 'choosing' });
        expect(describeTriageEntrySessionPhaseV1(phase, { sessionName: 'Checkout fix' })).toBeNull();
    });

    it('echoes canonical recovery after an uncertain send instead of minting a second delivery', async () => {
        const f = fixture('send', false, true);
        const session = { serverId: 'home-b', sessionId: 'same-session' };
        const first = await f.send(session);
        expect(first?.handoff).toMatchObject({ kind: 'uncertain', phase: 'send', session });
        expect(describeTriageEntrySessionPhaseV1(f.controller.getSnapshot().phase)?.tone).toBe('warning');
        expect((await f.send(session))?.handoff)
            .toMatchObject({ kind: 'sendResult', result: { status: 'accepted' } });
        expect(f.operands[1]?.resumeStart).toEqual(first?.recovery);
        expect(f.sends[1]?.input).toEqual(f.sends[0]?.input);
    });

    it('refuses another Home with the same Session id and still retries the original Send', async () => {
        const f = fixture('send', false, true);
        const original = { serverId: 'home-a', sessionId: 'same-session' };
        const first = await f.send(original);
        expect(first?.handoff).toMatchObject({ kind: 'uncertain', phase: 'send', session: original });

        expect(await f.send({ ...original, serverId: 'home-b' })).toBeNull();
        expect(f.controller.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'priorHandoffOutcomeUnknown' });
        expect(f.sends).toHaveLength(1);

        expect((await f.send(original))?.handoff)
            .toMatchObject({ kind: 'sendResult', session: original, result: { status: 'accepted' } });
        expect(f.operands[1]?.resumeStart).toEqual(first?.recovery);
        expect(f.sends[1]?.input).toEqual(f.sends[0]?.input);
    });

    it('dispatches profile, prompt, PR entry facts, and project registry reads concurrently on Start a Session (R2-UI-4)', async () => {
        const entryRef = testkitEntryRef({ kindId: 'pull-request' });
        const inFlight: string[] = [];
        const resolvers = new Map<string, (value: unknown) => void>();
        const host = {
            executeAction: (id: unknown) => {
                const name = testkitTriageActionId(id) ?? String(id);
                inFlight.push(name);
                return new Promise((resolve) => { resolvers.set(name, resolve); });
            },
            openSurface: async () => {},
            selectActionInput: async () => null,
        } as unknown as TriageStartHostV1;
        const controller = createTriageEntrySessionStartController(host);
        controller.getSnapshot().start({
            action: {
                actionId: 'review',
                label: 'Review',
                enabled: true,
                appliesTo: ['pullRequest'],
                profileId: 'profile-1',
                workspaceMode: 'pull_request',
                target: { kind: 'agent', promptInvocationId: 'prompt-1', delivery: 'compose' },
            },
            entryRef,
            display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/repository' },
            sourceInstance: { source: entryRef.source, sourceInstanceId: testkitConfiguredInstance().instance.sourceInstanceId },
            sourceContributions: {
                target: { pluginId: 'happier.triage', immutableGenerationId: 'target-1' },
                points: [],
            },
            presentation: { label: 'PR context' },
        });
        await Promise.resolve();
        // Cost contract (R2-UI-4): all independent pre-launch reads must start in parallel (4 RTTs -> 1 RTT).
        expect(inFlight).toEqual(expect.arrayContaining([
            'sessions.spawn.profiles.list',
            'prompts.invocation.resolve',
            'entries/reobserve-v1',
            'projects.list',
        ]));
        controller.dispose();
    });

    it('reads linked sessions concurrently when comparisonDestination is requested (R2-UI-4)', async () => {
        const entryRef = testkitEntryRef({ kindId: 'issue' });
        const readCalls: string[] = [];
        const sessionResolvers: Array<(value: unknown) => void> = [];
        const host = {
            executeAction: async (id: unknown) => {
                if (String(id) === 'projects.list') return { items: [], truncated: false };
                throw new Error(`Unexpected action ${String(id)}`);
            },
            readSession: (sessionId: string) => {
                readCalls.push(sessionId);
                return new Promise((resolve) => { sessionResolvers.push(resolve); });
            },
            openSurface: async () => {},
            selectActionInput: async () => null,
        } as unknown as TriageStartHostV1;
        const controller = createTriageEntrySessionStartController(host);
        controller.getSnapshot().start({
            action: {
                actionId: 'ask',
                label: 'Ask',
                enabled: true,
                appliesTo: ['issue'],
                profileId: null,
                workspaceMode: 'reference_only',
                target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
            },
            entryRef,
            display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
            sourceInstance: { source: entryRef.source, sourceInstanceId: testkitConfiguredInstance().instance.sourceInstanceId },
            presentation: { label: 'Issue context' },
            comparisonDestination: 'diff',
            linkedSessionIds: ['sess-1', 'sess-2', 'sess-3'],
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        // Cost contract (R2-UI-4): all linked sessions must be read concurrently, not sequentially.
        expect(readCalls).toEqual(['sess-1', 'sess-2', 'sess-3']);
        controller.dispose();
    });
});
