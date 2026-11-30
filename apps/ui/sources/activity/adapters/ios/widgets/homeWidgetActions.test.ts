import { expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';

import { resolveActivityInteractionCommand } from '@/activity/actions/resolveActivityInteractionCommand';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildWorkflowActivityItem } from '@/activity/source/buildWorkflowActivityItem';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { readLiveActivityAskRequest, readLiveActivityPermissionChoices } from '@/activity/presentation/buildLiveActivitySessionFacts';
import { createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { projectHomeWidgetActivitySubjects } from '@/activity/adapters/ios/widgets/homeWidgetActivitySubjects';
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
