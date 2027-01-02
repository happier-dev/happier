import { expect, it } from 'vitest';

import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createApprovalAutomaticChecksV1 } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/plugin-sdk/resources';

import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAnalyticsViewAccountActions } from '../../../../../packages/plugins/analytics-views/src/viewAccountActions';
import { encodeAnalyticsViewArtifact } from '../../../../../packages/plugins/analytics-views/src/viewArtifact';

import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

it('creates an Analytics View from its approved development Action with the immediate plugin caller', async () => {
    const approvalId = 'analytics-view-create-approval';
    const artifactId = '801966f3-d5b5-48ed-ac17-4bdfb457dd53';
    const sourceCustody = { kind: 'development', registeredRootId: 'analytics-views-fixture' } as const;
    const source = { kind: 'database-query', savedQuery: { ownerAccountId: 'account-1', rowId: 'query', revision: 1 } };
    const presentation = { kind: 'table' };
    const title = 'Recent orders';
    const write = {
        header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title },
        body: JSON.stringify({ v: 1, source, presentation }),
    };
    const writes: unknown[] = [];
    const callers: ActionExecutorContext['actionCaller'][] = [];
    const artifactExecutor = createActionExecutor({ artifactAction: async ({ input }) => {
        writes.push(input);
        return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
    } });
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected nested plugin Action'); },
        actionExecutor: {
            execute: async (id, input, context) => {
                callers.push(context?.actionCaller);
                return artifactExecutor.execute(id, input, context);
            },
        },
    });
    const runtime = createExternalActionRuntime('global', ANALYTICS_VIEWS_PLUGIN_ID,
        async context => { await context.services.actions.execute('artifact.create', write); },
        undefined, undefined, undefined, services, 'writesRemote', undefined,
        { localId: ANALYTICS_VIEW_ACTION_IDS.create, sourceCustody });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
        requestCurrentIntent: createTargetActionCurrentIntentAdapter({
            create: async request => { stored = request; return { artifactId: approvalId }; }, read,
        }),
    });
    const replay = createDaemonExternalActionContributedApprovalReplay({
        credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease,
        isApprovalExecutionOriginCurrent: async () => true,
        targetActionApprovals: {
            targetActionApprovalsGet: read,
            targetActionApprovalsUpdate: async ({ request }) => {
                stored = TargetActionApprovalRequestV1Schema.parse(request);
                return { ok: true };
            },
        },
    });
    const executor = createActionExecutor({ invokeContributedAction: invoke, approvalsGet: read, targetActionApprovalReplay: replay });
    try {
        await expect(executor.execute('action.invoke', {
            action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
            input: { title, source, presentation },
        }, {
            surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
            serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1',
            executionRunTargetMachineId: 'machine-local',
        })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: approvalId } });
        expect(writes).toEqual([]);
        const result = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
        });
        const evidence = JSON.stringify({ result, execution: (await read())?.execution });
        expect(callers, evidence).toMatchObject([{
            kind: 'plugin', pluginId: ANALYTICS_VIEWS_PLUGIN_ID, contributionLocalId: ANALYTICS_VIEW_ACTION_IDS.create, sourceCustody,
        }]);
        expect(result, evidence).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(writes).toEqual([write]);
    } finally {
        await runtime.dispose();
        await services.dispose();
    }
});

it('replays an approved write with the requesting Session Turn after the Session has moved on', async () => {
    const approvalId = 'turn-approval';
    const action = { pluginId: 'acme.turn-custody', localId: 'write' };
    const sessionId = 'requesting-session';
    const askingTurn = 'asking-turn';
    const laterTurn = 'later-turn';
    const origin = (sourceTurnId: string) => ({ sourceSessionId: sessionId, sourceTurnId, via: 'action' as const });
    const requester = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const handled: Array<{ sessionId?: string; turnId?: string }> = [];
    const runtime = createExternalActionRuntime('global', action.pluginId, async context => {
        handled.push({ sessionId: context.requesterSessionId, turnId: context.requesterTurnId });
    }, undefined, undefined, undefined, undefined, 'writesRemote', undefined, {
        localId: action.localId, surfaces: ['agent', 'cli', 'plugin'], sourceCustody: { kind: 'development', registeredRootId: 'turn-custody-fixture' },
    });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const executor = createActionExecutor({
        approvalsGet: read,
        invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({
                create: async request => { stored = TargetActionApprovalRequestV1Schema.parse(request); return { artifactId: approvalId }; },
                read,
            }),
        }),
        targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
            credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease,
            isApprovalExecutionOriginCurrent: async () => true,
            readInstallationIdentity: () => null,
            targetActionApprovals: {
                targetActionApprovalsGet: read,
                targetActionApprovalsUpdate: async ({ request }) => {
                    stored = TargetActionApprovalRequestV1Schema.parse(request);
                    return { ok: true };
                },
            },
        }),
    });
    try {
        const requested = await executor.execute('action.invoke', { action, input: {} }, {
            surface: 'agent', authority: 'account_automation', actionCaller: requester, defaultSessionId: sessionId,
            defaultSessionMachineId: 'machine-local', callerPermissionMode: 'default',
            sessionInputSource: origin(askingTurn), runtimeAccountId: 'account-1',
            serverId: 'server-external', serverIdentityId: 'srv_home', executionRunTargetMachineId: 'machine-local',
        });
        expect(requested, JSON.stringify(requested)).toMatchObject({
            ok: true, result: { kind: 'approval_request_created', artifactId: approvalId },
        });
        expect(await read()).toMatchObject({ status: 'open', executionOriginV1: { caller: requester, sessionInputSource: origin(askingTurn) } });
        expect(handled).toEqual([]);

        const approved = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
            defaultSessionId: sessionId, sessionInputSource: origin(laterTurn),
        });
        expect(approved, JSON.stringify({ approved, execution: (await read())?.execution })).toMatchObject({
            ok: true, result: { status: 'executed' },
        });
        expect(handled).toEqual([{ sessionId, turnId: askingTurn }]);
    } finally {
        await runtime.dispose();
    }
});

it.each(['agent', 'mcp'] as const)('saves the Analytics View from the one approval its waiting Account Action received (%s)', async surface => {
    const approvalId = 'analytics-view-live-approval';
    const artifactId = '801966f3-d5b5-48ed-ac17-4bdfb457dd53';
    const action = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create };
    const input = { title: 'Recent orders', presentation: { kind: 'table' as const },
        source: { kind: 'database-query' as const, savedQuery: { ownerAccountId: 'account-1', rowId: 'query', revision: 1 } } };
    const create = createAnalyticsViewAccountActions({ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'unused-query-read' })[ANALYTICS_VIEW_ACTION_IDS.create];
    const writes: unknown[] = [];
    const childAsks: unknown[] = [];
    const saved: unknown[] = [];
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected nested plugin Action'); },
        // Artifact storage and the Inbox are external; the nested Action keeps its default approval policy.
        actionExecutor: createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {} }),
            approvalsCreate: async request => { childAsks.push(request); return { artifactId: 'second-approval' }; },
            artifactAction: async ({ input: write }) => {
                writes.push(write);
                return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
            },
        }),
    });
    const runtime = createExternalActionRuntime('global', ANALYTICS_VIEWS_PLUGIN_ID, async context => {
        saved.push(await create.run(input, context as unknown as PluginAccountActionContext));
    }, undefined, undefined, undefined, services, 'writesRemote', undefined,
    { localId: ANALYTICS_VIEW_ACTION_IDS.create, surfaces: ['agent', 'mcp'], executionTarget: 'account' });
    // An Account host holds the waiting request; it has no Machine to replay it on.
    const { resolveCurrentPluginApprovalReplayPlacement: _placement, ...accountRuntime } = runtime;
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: { ...accountRuntime, revalidateAccountExecution: async () => true },
        source: 'committed', durableRevision: 1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
        if (!stored) throw new Error('Missing approval');
        const transition = admitTargetActionApprovalTransition(stored, request);
        if (!transition.ok) return transition;
        stored = TargetActionApprovalRequestV1Schema.parse(request);
        return { ok: true as const };
    };
    const created = Promise.withResolvers<void>();
    const controller = new AbortController();
    const executor = createActionExecutor({
        approvalsGet: read,
        targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }),
        invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease,
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read, update,
                create: async (request, onReady) => {
                    stored = request;
                    onReady?.({ artifactId: approvalId, request });
                    created.resolve();
                    return { artifactId: approvalId };
                } }) }),
    });
    try {
        const pending = executor.execute('action.invoke', { action, input }, {
            surface, authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'server-external',
            serverIdentityId: 'srv_home', runtimeAccountId: 'account-1', executionRunTargetMachineId: 'machine-local',
            signal: controller.signal,
        });
        await Promise.race([created.promise, pending.then(result => {
            throw new Error(`Create settled before requesting approval: ${JSON.stringify(result)}`);
        })]);
        expect(await read()).toMatchObject({ status: 'open', requestedSurface: surface, approvalInputCustody: 'live_only' });
        expect(writes).toEqual([]);
        const decision = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1' });
        expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
        const result = await pending;
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(childAsks).toEqual([]);
        expect(saved).toEqual([{ artifactId, revision: { headerVersion: 1, bodyVersion: 1 } }]);
        expect(writes).toEqual([encodeAnalyticsViewArtifact(input)]);
    } finally {
        controller.abort();
        await runtime.dispose();
        await services.dispose();
    }
});

it.each(['checks', 'settings'] as const)("keeps an answer that no person gave from standing in for a review when its durable replay saves a View (%s)", async answeredBy => {
    const approvalId = 'analytics-view-check-only-approval';
    const artifactId = '801966f3-d5b5-48ed-ac17-4bdfb457dd53';
    const write = {
        header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Recent orders' },
        body: JSON.stringify({ v: 1, source: { kind: 'database-query' }, presentation: { kind: 'table' } }),
    };
    const writes: unknown[] = [];
    const childAsks: unknown[] = [];
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected nested plugin Action'); },
        // The person set the document write to Require; only their review may admit it.
        actionExecutor: createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
                'artifact.create': { approvalRequiredSurfaces: ['cli', 'agent', 'mcp', 'api'] } } }),
            approvalsCreate: async request => { childAsks.push(request); return { artifactId: 'second-approval' }; },
            artifactAction: async ({ input }) => {
                writes.push(input);
                return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
            },
        }),
    });
    const runtime = createExternalActionRuntime('global', ANALYTICS_VIEWS_PLUGIN_ID,
        async context => { await context.services.actions.execute('artifact.create', write); },
        undefined, undefined, undefined, services, 'writesRemote', undefined,
        { localId: ANALYTICS_VIEW_ACTION_IDS.create, sourceCustody: { kind: 'development', registeredRootId: 'analytics-views-fixture' } });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const replay = createDaemonExternalActionContributedApprovalReplay({
        credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease,
        isApprovalExecutionOriginCurrent: async () => true,
        targetActionApprovals: {
            targetActionApprovalsGet: read,
            targetActionApprovalsUpdate: async ({ request }) => {
                stored = TargetActionApprovalRequestV1Schema.parse(request);
                return { ok: true };
            },
        },
    });
    const executor = createActionExecutor({
        invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({
                create: async request => { stored = request; return { artifactId: approvalId }; }, read,
            }) }),
        approvalsGet: read, targetActionApprovalReplay: replay,
    });
    try {
        await expect(executor.execute('action.invoke', {
            action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
            input: { title: 'Recent orders', source: { kind: 'database-query' }, presentation: { kind: 'table' } },
        }, {
            surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
            serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1',
            executionRunTargetMachineId: 'machine-local',
        })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: approvalId } });
        // The automatic checks passed, or the person's settings answered, without asking them: execution is admitted, review is not.
        stored = TargetActionApprovalRequestV1Schema.parse({ ...stored, ...(answeredBy === 'settings' ? { askedForSavedData: true } : { status: 'approved', automaticChecks: {
            ...createApprovalAutomaticChecksV1({ status: 'ready', subjects: [], before: [], after: [] }, false), phase: 'passed' } }) });
        const result = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve', ...(answeredBy === 'settings' ? { bySettings: true } : {}) }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
        });
        const evidence = JSON.stringify({ result, execution: (await read())?.execution, childAsks });
        expect(writes, evidence).toEqual([]);
        if (answeredBy === 'settings') expect((await read())?.decision, evidence).toEqual({ kind: 'approve', decidedAtMs: expect.any(Number), decidedVia: 'settings' });
        // The person's Require preference still decides: the write asks or refuses, never runs silently.
        expect(childAsks.length > 0 || (await read())?.execution?.ok === false, evidence).toBe(true);
    } finally {
        await runtime.dispose();
        await services.dispose();
    }
});
