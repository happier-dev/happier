import { expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';

import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';

import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

it.each([
    { editable: true, withAutomaticChecks: false },
    { editable: true, withAutomaticChecks: true },
    { editable: false, withAutomaticChecks: false },
])('applies only the person’s declared Action edits ($editable, checks: $withAutomaticChecks)', async ({ editable, withAutomaticChecks }) => {
    const artifactId = 'draft-approval';
    const action = { pluginId: 'example.messages', localId: editable ? 'send' : 'send-fixed' };
    const input = { text: 'Original draft', conversationId: 'bound-conversation' };
    const effects: unknown[] = [];
    const runtime = createExternalActionRuntime('global', action.pluginId, undefined, undefined, undefined, undefined, undefined,
        'writesRemote', undefined, {
            localId: action.localId,
            surfaces: ['agent'],
            inputSchema: { type: 'object', additionalProperties: false, required: ['text', 'conversationId'],
                properties: { text: { type: 'string', minLength: 1 }, conversationId: { type: 'string' } } },
            confirmation: { title: 'Send', inputFields: [{ path: 'text', title: 'Message', ...(editable ? { editable: true as const } : {}) }] },
            run: async (accepted, context) => {
                effects.push({ accepted, invocationId: context.invocationId, sessionId: context.session?.id });
                return { sent: true };
            },
        });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let request: TargetActionApprovalRequestV1 | null = null;
    const read = async () => request && structuredClone(request);
    const invoke = createDaemonExternalActionContributedInvoker({
        acquireRuntimeRegistryLease, requestCurrentIntent: createTargetActionCurrentIntentAdapter({
            read, create: async proposed => {
                request = TargetActionApprovalRequestV1Schema.parse(proposed);
                return { artifactId, request };
            },
        }),
    });
    const replay = createDaemonExternalActionContributedApprovalReplay({
        credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease,
        isApprovalExecutionOriginCurrent: async () => true,
        targetActionApprovals: {
            targetActionApprovalsGet: read,
            targetActionApprovalsUpdate: async ({ request: next }) => {
                if (!request) throw new Error('Missing approval');
                const transition = admitTargetActionApprovalTransition(request, next);
                if (transition.ok) request = TargetActionApprovalRequestV1Schema.parse(next);
                return transition;
            },
        },
    });
    const executor = createActionExecutor({
        invokeContributedAction: invoke, approvalsGet: read, targetActionApprovalReplay: replay,
        ...(withAutomaticChecks ? { actionAutomations: {
            select: async () => ({ status: 'ready' as const, subjects: [], before: [], after: [] }),
            settle: async () => {},
        } } : {}),
    });
    const agent: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'bot-session', starterDepth: 0, turnDepth: 0 },
        defaultSessionId: 'bot-session', serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1',
        executionRunTargetMachineId: 'machine-local', actionRequestId: 'original-invocation',
    };
    const person: ActionExecutorContext = {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
        actionRequestId: 'person-decision',
    };
    const approve = (narrowedInput: unknown, context: ActionExecutorContext = person) =>
        executor.execute('approval.request.decide', { artifactId, decision: 'approve', narrowedInput }, context);
    try {
        expect(await executor.execute('action.invoke', { action, input }, agent)).toMatchObject({
            ok: true, result: { kind: 'approval_request_created', artifactId },
        });
        expect(await read()).toMatchObject({ status: 'open', input });
        if (withAutomaticChecks) expect(await read()).toMatchObject({
            automaticChecks: { phase: 'consent', humanApprovalRequired: true },
        });
        const edited = { text: 'Person’s final answer' };
        if (!editable) {
            expect(await approve(edited)).toMatchObject({ ok: false, errorCode: 'approval_invalid' });
            expect(await read()).toMatchObject({ status: 'open', input });
            expect(effects).toEqual([]);
            return;
        }

        expect(await approve(edited, agent)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
        expect(await approve(edited, { ...person, runtimeAccountId: 'different-account' })).toMatchObject({
            ok: false, errorCode: 'present_user_required',
        });
        expect(await approve(undefined, { ...person, runtimeAccountId: 'different-account' })).toMatchObject({
            ok: false, errorCode: 'present_user_required',
        });
        expect(await approve({ ...edited, conversationId: 'different-conversation' })).toMatchObject({ ok: false });
        expect(await approve({ text: '' })).toMatchObject({ ok: false });
        expect(await read()).toMatchObject({ status: 'open', input });
        expect(effects).toEqual([]);

        const approved = await approve(edited);
        expect(approved, JSON.stringify({ approved, request: await read() })).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(await read()).toMatchObject({ input, decision: { narrowedInput: edited }, execution: { ok: true } });
        if (withAutomaticChecks) expect(await read()).toMatchObject({
            automaticChecks: { phase: 'passed', humanDecision: { narrowedInput: edited } },
        });
        expect(await approve({ text: 'Another press' })).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(effects).toEqual([{
            accepted: { ...input, ...edited }, invocationId: artifactId, sessionId: 'bot-session',
        }]);
    } finally {
        await runtime.dispose();
    }
});
