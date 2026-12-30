import { describe, expect, it } from 'vitest';
import { ApprovalRequestV2Schema, isDiscussionTaskReturnApproval } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1, buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { readActionApprovalReview } from './actionApprovalReview';
import { canShowApprovalQuickActions } from './approvalQuickActions';

describe('canShowApprovalQuickActions', () => {
    it('offers simple approval decisions only for the exact open, readable request', () => {
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                serverId: 'request-home', actionId: 'account.name.set', requestId: 'request-a' } });
        const artifact = { id: 'approval-a', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact;
        const quickActionsFor = (value: DecryptedArtifact) => canShowApprovalQuickActions(readOpenApprovalInboxEntry(value), 'request-home');
        expect(quickActionsFor(artifact)).toBe(true);
        expect(canShowApprovalQuickActions(readOpenApprovalInboxEntry(artifact), '')).toBe(false);
        const held = ApprovalRequestV2Schema.parse({ ...request, automaticChecks: {
            phase: 'override', humanApprovalRequired: true, subjects: [], selectionStatus: 'ready', notices: [],
            selected: [{ automationId: 'release-checks', triggerId: 'before-rename', ownerAccountId: 'author',
                triggerRevision: 1, workflowId: 'rename-checks', workflowRevision: 1, phase: 'before', actionIds: [request.actionId],
                mode: 'wait', onFailure: 'ask' }], consents: [],
            runs: [{ automationId: 'release-checks', triggerId: 'before-rename', runId: 'check-run' }],
            results: [{ automationId: 'release-checks', triggerId: 'before-rename', runId: 'check-run', outcome: 'failed' }],
        } });
        expect(quickActionsFor({ ...artifact, header: buildApprovalRequestArtifactHeaderV1(held), body: JSON.stringify(held) })).toBe(false);
        for (const unavailable of [
            { ...artifact, body: null },
            { ...artifact, body: '{broken' },
            { ...artifact, header: { ...artifact.header, actionId: 'session.stop' } },
            { ...artifact, body: JSON.stringify({ ...request, actionArgs: { name: 'Captain', unreviewed: true } }) },
            { ...artifact, body: JSON.stringify({ ...request, unknownAuthority: true }) },
            { ...artifact, header: { ...artifact.header, actionId: 'unknown.action' }, body: JSON.stringify({ ...request,
                actionId: 'unknown.action', executionOriginV1: { ...request.executionOriginV1, actionId: 'unknown.action' } }) },
            { ...artifact, body: JSON.stringify({ ...request, actionArgs: {} }) },
            { ...artifact, header: buildApprovalRequestArtifactHeaderV1({ ...request, status: 'rejected' }),
                body: JSON.stringify({ ...request, status: 'rejected' }) },
        ]) expect(quickActionsFor(unavailable)).toBe(false);
        const plugin = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
            createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
            qualifiedActionId: 'acme.publisher/actions/publish', sourceCustody: { kind: 'development', registeredRootId: 'root-a' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish',
            input: { destination: 'releases' }, secretInputPaths: [] });
        expect(quickActionsFor({ ...artifact, header: buildTargetActionApprovalArtifactHeaderV1(plugin), body: JSON.stringify(plugin) }))
            .toBe(false);
    });
});

it.each([
    { actionId: 'discussion.post', localId: 'ordinary-draft', taskReturn: false },
    { actionId: 'discussion.reply', localId: 'reply-draft', taskReturn: false },
    { actionId: 'discussion.post', localId: 'task-return-approved-work', taskReturn: true },
])('requires full review only for a Task return ($localId)', ({ actionId, localId, taskReturn }) => {
    const sessionId = 'agent-session';
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId },
        requestedSurface: 'agent', discussionDraftReview: true, actionId, summary: 'Post the draft',
        actionArgs: { discussionId: 'discussion', localId, content: { v: 1, parts: [{ t: 'text', text: 'Draft' }] },
            ...(actionId === 'discussion.reply' ? { replyTarget: { kind: 'message', messageId: 'root' } } : {}) },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
            caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            serverId: 'request-home', serverIdentityId: 'srv_request_home', accountId: 'author',
            sessionId, machineId: 'machine', actionId, requestId: localId },
    });
    expect(isDiscussionTaskReturnApproval(request)).toBe(taskReturn);
    expect(readActionApprovalReview(request)).toMatchObject({ admission: { status: 'available' }, simple: !taskReturn });
});

it.each([
    { does: 'places a saved widget on Home', actionId: 'home.hub.layout.update', simple: false,
        actionArgs: { intent: { kind: 'widget_add', instance: { v: 1, id: 'look-up', bindings: {}, definition: { kind: 'artifact', artifactId: 'saved' } } } } },
    { does: 'hides a Home section', actionId: 'home.hub.layout.update', simple: true,
        actionArgs: { intent: { kind: 'visibility', sectionId: 'builtin:machine_storage', hidden: true } } },
])('answers from a compact row only when it says everything ($does)', ({ actionId, actionArgs, simple }) => {
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId: 'agent-session' },
        requestedSurface: 'agent', actionId, summary: 'Change Home', actionArgs,
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
            caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
            serverId: 'request-home', serverIdentityId: 'srv_request_home', accountId: 'author',
            sessionId: 'agent-session', machineId: 'machine', actionId, requestId: 'home-change' },
    });
    expect(readActionApprovalReview(request).simple).toBe(simple);
});
