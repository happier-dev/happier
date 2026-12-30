import { expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';

import { resolveActivityInteractionCommand } from '@/activity/actions/resolveActivityInteractionCommand';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildWorkflowActivityItem } from '@/activity/source/buildWorkflowActivityItem';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { readLiveActivityAskRequest, readLiveActivityPermissionChoices } from '@/activity/presentation/buildLiveActivitySessionFacts';
import { createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { projectHomeWidgetActivitySubjects, readHomeWidgetWorkflowAction } from '@/activity/adapters/ios/widgets/homeWidgetActivitySubjects';
import { settleHomeWidgetAction } from '@/activity/actions/homeWidgetActionOffer';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { projectHomeWidgetSnapshot } from '@/activity/adapters/ios/widgets/homeWidgetData';

const now = 1_762_000_000_000;
const requester = { serverId: 'home', accountId: 'requesting-person' };
const installed = { serverId: 'home', accountId: 'machine-owner' };
const policy = resolveActivitySurfacePolicy({ activitySurfacesEnabled: true, widgetsEnabled: true });

function project(account = requester, privacy: 'include_preview' | 'title_only' = 'include_preview') {
    const base = createSessionFixture();
    const session = createSessionFixture({
        active: true, activeAt: now, id: 'session', serverId: account.serverId,
        latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
        pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
        metadata: { ...base.metadata!, flavor: 'claude' },
        access: createSessionAccessFixture('edit', { approveRuntimePermissions: true }),
        viewer: createSessionViewerFixture({
            relevance: { relevant: true, reasons: ['responsible_for_me'] },
            attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
        }),
        agentState: { controlledByUser: null, requests: {
            ask: { kind: 'permission', tool: 'Bash', arguments: {}, createdAt: now - 50,
                nativeChoices: { requirementId: 'requirement', source: 'native-agent', choices: [
                    { id: 'yes', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
                    { id: 'no', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
                ] },
            },
        } },
    });
    const candidate = { ...buildSessionActivityAttention({ nowMs: now, session }),
        directActionCapability: { canExecute: true, reason: 'allowed' as const } };
    const request = readLiveActivityAskRequest(candidate);
    expect(request?.id).toBe('ask');
    expect(readLiveActivityPermissionChoices(candidate, request!).map(choice => choice.id)).toEqual(['yes', 'no']);
    return projectHomeWidgetActivitySubjects({
        candidates: [candidate], fingerprint: '', privacyModeFor: () => privacy,
    }, new Map([[account.serverId, account]]), policy);
}

it.each([['allowOnce', 'yes'], ['deny', 'no']] as const)('executes a current %s widget offer only for its requester', async (kind, choiceId) => {
    const subjects = project();
    const snapshot = projectHomeWidgetSnapshot(subjects[0]!, false);
    const target = snapshot.actions?.find(action => action.kind === kind)?.target;
    expect(target).toEqual(expect.any(String));
    const resolve = (current: ReturnType<typeof project>) => resolveActivityInteractionCommand({
        actionIdentifier: target!, surfaceName: 'HappierWidget.sessions', defaultActionIdentifier: '', data: {},
        homeWidgetSubjects: current,
    });
    const command = resolve(subjects);
    expect(command).toMatchObject({ kind: 'executeAction', actionId: 'session.permission.respond',
        payload: { sessionId: 'session', requestId: 'ask', nativeChoice: { requirementId: 'requirement', choiceId } },
        target: { serverId: requester.serverId, accountId: requester.accountId } });
    expect(resolve(project(installed))).toEqual({ kind: 'ignore', reason: 'stale' });
    expect(resolve(project(requester, 'title_only'))).toEqual({ kind: 'ignore', reason: 'stale' });
    expect(projectHomeWidgetSnapshot(project(requester, 'title_only')[0]!, false)).not.toHaveProperty('actions');
    expect(snapshot.decisionsAllowed).toBe(true);
    if (command.kind !== 'executeAction') throw new Error('Expected a Session Action');
    const effects: string[] = [];
    // Model the Session transport boundary of a Machine installed by another
    // person. Only the Home credential of the sharing recipient may answer.
    const executor = createActionExecutor({
        sessionPermissionRespond: async ({ context, requestId }) => {
            if (context?.runtimeAccountId !== requester.accountId) {
                return { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
            }
            effects.push(`${context.runtimeAccountId}:${requestId}`);
            return { ok: true };
        },
    });
    const executeAs = (accountId: string) => executor.execute(command.actionId, command.payload, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: command.target.serverId!, runtimeAccountId: accountId,
    });
    expect(await executeAs(command.target.accountId!)).toMatchObject({ ok: true });
    expect(await executeAs(installed.accountId)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(effects).toEqual(['requesting-person:ask']);
});

it('marks this exact unseen Workflow failure through the Run read-state Action', () => {
    const summary = createWorkflowRunSummaryFixture({
        id: 'run', state: 'failed', failureUnseen: true, revision: 3,
        ownerAccountId: requester.accountId, finishedAt: new Date(now).toISOString(),
    });
    const item = buildWorkflowActivityItem({ id: summary.id, updatedAt: now, summary, metadata: null }, requester)!;
    const subjects = projectHomeWidgetActivitySubjects({
        items: [item], candidates: [], fingerprint: '', privacyModeFor: () => 'include_preview',
    }, new Map([[requester.serverId, requester]]), policy);
    const target = projectHomeWidgetSnapshot(subjects[0]!, false).actions?.find(action => action.kind === 'markSeen')?.target;
    expect(target).toEqual(expect.any(String));
    expect(resolveActivityInteractionCommand({
        actionIdentifier: target!, surfaceName: 'HappierWidget.workflow', defaultActionIdentifier: '', data: {},
        homeWidgetSubjects: subjects,
    })).toMatchObject({
        kind: 'executeAction', actionId: 'workflow.run.read_state.set',
        payload: { runId: summary.id, revision: summary.revision, failedAt: summary.finishedAt },
    });
});

it.each(['approve', 'retry', 'choices', 'structured', 'plan'] as const)('projects the Workflow %s case for cold-launch actions', async kind => {
    const held = kind !== 'retry';
    const summary = createWorkflowRunSummaryFixture({
        id: 'run', state: held ? 'running' : 'failed', ownerAccountId: requester.accountId, revision: 9,
        workflowCustodyState: 'settled', failureUnseen: false,
        ...(held ? { attentionRequired: true, heldCount: 1, heldStep: { kind: 'waiting_for_review', invocationId: 'invocation', label: 'Continue' } } : {}),
    });
    const item = buildWorkflowActivityItem({ id: summary.id, updatedAt: now, summary, metadata: null }, requester)!;
    const [subject] = projectHomeWidgetActivitySubjects({
        items: [item], candidates: [], fingerprint: '', privacyModeFor: () => 'include_preview',
    }, new Map([[requester.serverId, requester]]), policy);
    const index = createWorkflowInvocationIndexFixture({ runId: 'run', id: 'invocation',
        lifecycle: held ? 'waiting_for_review' : 'failed', contentRevision: '7' });
    const available = { kind: 'available' as const };
    const unavailable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };
    const detail = { index, parentRevision: 9, progress: { kind: 'happier.workflow-progress.v1',
        blockKind: (held && kind !== 'structured' && kind !== 'plan' ? 'wait' : 'step') as 'wait' | 'step' | 'root',
        attempt: index.attempt, logicalInvocationRecordId: index.id, invocationPath: { blockId: 'step', scope: [] },
        ...(kind === 'choices' ? { wait: { choices: [{ id: 'ship', label: 'Ship' }] } } : {}),
        ...(kind === 'structured' || kind === 'plan' ? {
            resultContract: { kind: 'json', schema: { type: 'object' } },
            result: kind === 'structured' ? { document: 'Release notes', status: 'Verified on staging' } : { document: 'Release plan' },
        } : {}) },
        recoveryAvailability: { retry: { ...available, causalInvocationIds: ['invocation'] },
            continueSameConversation: unavailable as typeof unavailable | typeof available,
            continueFreshAgent: available as typeof unavailable | typeof available,
            reattach: unavailable, restoreWorkspace: unavailable } };
    const definition = createWorkflowDefinitionFixture();
    const acceptedContext = {
        startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: summary.machineId,
        executionTarget: { kind: 'detached_run' }, materializedLeaves: [], frozenChildren: {},
        workspaceTarget: { project: { machineId: summary.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
    };
    const read = async (actionId: string) => ({ ok: true as const, result:
        actionId === 'workflow.run.get' ? { run: summary, callerAccess: { canEdit: true }, definition,
                acceptedContext, authoredDefinition: definition, checkpoint: null }
            : actionId === 'workflow.run.invocations.list'
                ? { parentRevision: 9, invocations: [index] } : { invocation: detail } });
    const execute = createFrontDoorActionExecute({ execute: read });
    const offered = await readHomeWidgetWorkflowAction(subject!, execute, new AbortController().signal);
    const actions = projectHomeWidgetSnapshot(offered, false).actions;
    if (kind === 'choices' || kind === 'plan') {
        expect(actions?.find(action => action.kind === 'approve')).toBeUndefined();
        return;
    }
    const target = actions?.find(action => action.kind === (held ? 'approve' : 'retry'))?.target;
    expect(target).toEqual(expect.any(String));
    const tap = (account = requester) => resolveActivityInteractionCommand({
        actionIdentifier: target!, surfaceName: 'HappierWidget.workflow', defaultActionIdentifier: '', data: {},
        homeWidgetReplayScopes: [account],
    });
    const command = tap();
    expect(command).toMatchObject({ kind: 'executeAction',
        actionId: held ? 'workflow.run.invocations.complete_review' : 'workflow.run.invocations.retry',
        payload: { runId: 'run', invocation: { recordId: 'invocation' }, ...(held
            ? { expectedContentRevision: '7', mode: 'use_result' }
            : { expectedRevision: 9, causalInvocationIds: ['invocation'], conversation: 'fresh_agent', input: { kind: 'original' } }) },
    });
    expect(tap(installed)).toEqual({ kind: 'openHomeWidget', route: '/', fallbackReason: 'not_authenticated' });
    expect(resolveActivityInteractionCommand({
        actionIdentifier: target!, surfaceName: 'HappierWidget.workflow', defaultActionIdentifier: '', data: {},
        homeWidgetReplayScopes: [requester], homeWidgetActionsEnabled: false,
    })).toMatchObject({ kind: 'openHomeWidget', fallbackReason: 'feature_disabled',
        route: expect.stringContaining('invocationId=invocation') });
    if (command.kind !== 'executeAction' || !command.homeWidgetAction) throw new Error('Expected the exact Action');
    const seen: unknown[] = [];
    const owner = createActionExecutor({
        workflowAction: async invocation => {
            seen.push(invocation.input);
            return { ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' };
        },
    });
    const refused = await owner.execute(command.actionId, command.payload, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: command.target.serverId!, runtimeAccountId: command.target.accountId!,
    });
    expect(seen).toEqual([command.payload]);
    const pending = settleHomeWidgetAction(command.homeWidgetAction, refused);
    expect(pending).toMatchObject({
        phase: 'failed', errorCode: 'currentness_conflict', fallback: held ? 'openReview' : 'open',
    });
    expect(projectHomeWidgetSnapshot(offered, false, undefined, pending).pendingAction).toEqual({
        phase: 'failed', errorCode: 'currentness_conflict', fallback: held ? 'openReview' : 'open', target: pending!.target,
    });
    expect(resolveActivityInteractionCommand({ actionIdentifier: pending!.target, surfaceName: 'HappierWidget.workflow',
        defaultActionIdentifier: '', data: {}, homeWidgetReplayScopes: [requester] })).toMatchObject({
        kind: 'openHomeWidget', route: expect.stringContaining('invocationId=invocation'),
    });
    if (!held) {
        detail.recoveryAvailability.continueSameConversation = available;
        const ambiguous = await readHomeWidgetWorkflowAction(subject!, execute, new AbortController().signal);
        expect(projectHomeWidgetSnapshot(ambiguous, false).actions?.some(action => action.kind === 'retry')).toBeFalsy();
        detail.recoveryAvailability.continueSameConversation = unavailable;
        detail.recoveryAvailability.continueFreshAgent = unavailable;
        const unavailableRetry = await readHomeWidgetWorkflowAction(subject!, execute, new AbortController().signal);
        expect(projectHomeWidgetSnapshot(unavailableRetry, false).actions?.some(action => action.kind === 'retry')).toBeFalsy();
        detail.progress.blockKind = 'root';
        detail.progress.invocationPath.blockId = '$root';
        const structuralRetry = await readHomeWidgetWorkflowAction(subject!, execute, new AbortController().signal);
        expect(projectHomeWidgetSnapshot(structuralRetry, false).actions?.find(action => action.kind === 'retry')?.target).toBe(target);
    }
});
