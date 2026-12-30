import { describe, expect, it, vi } from 'vitest';

import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createActionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { createActionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { projectWork, type WorkProjectionInput, type WorkReportSessionSource } from '../../work/workProjection';
import { projectSessionOverviewGroups } from './sessionOverviewGroups';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

const now = 1_000;

function report(sessionId: string, managerSessionId: string, options: Partial<Parameters<typeof createSessionListRenderableSessionFixture>[0]> = {},
    archived = false): WorkReportSessionSource {
    return {
        sessionId, managerSessionId, title: sessionId, agentId: null, facts: [], atMs: now, archived, stalled: false,
        statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            active: true, activeAt: now, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now, ...options,
        }), now),
    };
}

function overview(input: Partial<WorkProjectionInput>) {
    return projectSessionOverviewGroups({ projection: projectWork({
        sessionId: 'lead', serverId: 'home', accountId: 'account', agentEntries: [], managedRuns: [], reportSessions: [],
        workflowHeadlineRuns: [], ownTriggerRunIds: new Set(), describeAgentStatus: entry => entry.status,
        describeProgress: progress => String(progress.completed), ...input,
    }) });
}

describe('Session Overview groups', () => {
    it('finds reports at every depth below settled leads and keeps live descendants of archived Sessions', () => {
        const failed = { latestTurnStatus: 'failed', viewer: createSessionViewerFixture({
            attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' },
        }) } as const;
        const groups = overview({ reportSessions: [
            report('settled', 'lead'),
            report('archived', 'lead', failed, true),
            report('nested-failure', 'archived', failed),
            report('nested-approval', 'nested-failure', { hasPendingPermissionRequests: true, pendingRequestObservedAt: now }),
            report('nested-under-settled', 'settled', { hasPendingPermissionRequests: true, pendingRequestObservedAt: now }),
            report('failed-with-question', 'nested-failure', {
                latestTurnStatus: 'failed', hasPendingUserActionRequests: true, pendingRequestObservedAt: now,
                viewer: createSessionViewerFixture({ attention: {
                    needsAttention: true, reasons: ['failed', 'user_action_required'], primary: 'failed', presentation: 'full',
                } }),
            }),
            report('working', 'lead', { latestTurnStatus: 'in_progress' }),
            report('offline', 'lead', { active: false, presence: 0, latestTurnStatus: 'in_progress' }),
        ] });
        expect(groups.needsYou.map(item => item.key)).toEqual([
            'session:nested-under-settled', 'session:nested-approval', 'session:failed-with-question',
        ]);
        expect(groups.needsYou[2]?.status.state).toBe('failed');
        expect(groups.didntWork.map(item => item.key)).toEqual(['session:nested-failure']);
        expect(groups.ongoing.map(item => item.key)).toEqual(['session:working', 'session:offline']);
    });

    it('puts what the person can answer before what else waits, newest first in each', () => {
        const asks = { hasPendingUserActionRequests: true, pendingRequestObservedAt: now };
        const stuck = { pendingBlockedCount: 1, viewer: createSessionViewerFixture({
            attention: { needsAttention: true, reasons: ['pending_blocked'], primary: 'pending_blocked', presentation: 'full' },
        }) };
        const groups = overview({ reportSessions: [
            { ...report('older-message', 'lead', stuck), atMs: 700 },
            { ...report('newer-message', 'lead', stuck), atMs: 900 },
            { ...report('older-question', 'lead', asks), atMs: 100 },
            { ...report('newer-question', 'lead', asks), atMs: 200 },
        ] });
        expect(groups.needsYou.map(item => item.key)).toEqual([
            'session:newer-question', 'session:older-question', 'session:newer-message', 'session:older-message',
        ]);
    });

    it('ranks real outcomes by settlement time and keeps a command approval under a failed Workflow', () => {
        const store = createActionOperationStore();
        const command = (operationId: string): ActionOperationSnapshotV1 => ({
            version: 1, operationId, revision: 1, actionId: 'projects.script.run', state: 'accepted',
            scope: { accountId: 'account', machineId: 'machine', sessionId: 'lead' }, title: operationId,
            createdAt: 1, cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'script',
                serverId: 'home', machineId: 'machine', workspaceRefId: 'workspace', cwd: '/repo',
                originRun: { kind: 'workflow_run', serverId: 'home', runId: 'run' },
            },
        });
        const approval = { ...command('approval'), setupReview: {
            kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'digest',
            reviewedEffect: { commands: ['setup'] },
        } } satisfies ActionOperationSnapshotV1;
        const failed = { ...command('command'), state: 'failed', startedAt: 2, settledAt: 4_000,
            error: { errorCode: 'exit', error: 'Exit 1' } } satisfies ActionOperationSnapshotV1;
        store.mergeSnapshots({ serverId: 'home', snapshots: [approval, failed] });
        const selectors = createActionOperationSelectors();
        const read = (recovered = false) => overview({
            actionOperations: selectors.selectAll(store.getSnapshot()),
            managedRuns: [
                { title: 'Run', word: 'failed', run: createWorkflowRunSummaryFixture({
                    id: 'run', state: recovered ? 'succeeded' : 'failed', finishedAt: new Date(2_000).toISOString(),
                    workflowCustodyState: null, attentionRequired: !recovered, invocationAttentionRequired: !recovered, failureUnseen: false,
                }) },
                { title: 'Mixed', word: 'succeeded', run: createWorkflowRunSummaryFixture({
                    id: 'mixed', state: 'succeeded', finishedAt: new Date(3_000).toISOString(), hasFailedSteps: true, workflowCustodyState: null,
                }) },
                { title: 'Held', word: 'failed', run: createWorkflowRunSummaryFixture({
                    id: 'held', state: 'failed', workflowCustodyState: null, attentionRequired: true, invocationAttentionRequired: true,
                    heldStep: { kind: 'child_session_permission', invocationId: 'invocation', sessionId: 'child', label: 'Held step' },
                }) },
            ],
            agentEntries: [{
                id: 'timeout', kind: 'execution_run', status: 'timedOut', title: 'Timeout', metaDetail: null,
                startedAtMs: 1, endedAtMs: 5_000, provenance: 'local', detailState: 'loaded',
                parentId: null, runId: 'timeout', sidechainId: null, subagentId: null, attentionKinds: [],
            }],
        });
        expect(read().needsYou.map(item => item.title)).toEqual(['approval', 'Held']);
        expect(read().didntWork.map(item => item.title)).toEqual(['Timeout', 'command', 'Mixed', 'Run']);
        expect(read(true).didntWork.map(item => item.title)).toEqual(['Timeout', 'command', 'Mixed']);
    });
});
