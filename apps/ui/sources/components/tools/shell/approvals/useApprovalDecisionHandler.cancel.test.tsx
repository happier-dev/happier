import { beforeEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAgentApprovalRequest, installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalExecutionV1Schema, ApprovalRequestSchema, ApprovalRequestV2Schema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { API_TOKEN_FULL_GRANT_V1} from '@happier-dev/protocol/auth/apiTokenGrant';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { buildApprovalRequestArtifactHeaderV1, buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { act } from '@/dev/testkit';
import * as React from 'react';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { captureActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { alertApprovalFailure, assertApprovalExecutionSucceeded, presentApprovalFailure, presentRecordedApprovalFailure, useApprovalDecisionHandler } = await import('./useApprovalDecisionHandler');

describe('built-in approval decisions through the canonical owner', () => {
    it('presents the typed Workflow reason for both recorded and live approval failures', async () => {
        const failure = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
            details: { code: 'target_unavailable', reason: 'target_binding_mismatch' } } as const;
        const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const expected = { reason: formatWorkflowProblemMessage(new WorkflowActionError({
            rawCode: failure.errorCode, message: failure.error, failure,
        })), code: failure.errorCode };
        expect(presentRecordedApprovalFailure(failure)).toEqual(expected);
        let caught: unknown;
        try { assertApprovalExecutionSucceeded(ApprovalExecutionV1Schema.parse({ ...failure, executedAtMs: 3 })); }
        catch (error) { caught = error; }
        expect(presentApprovalFailure(caught)).toEqual(expected);
    });
    it.each([
        ['runtime_action_disabled', 'runtime_action_disabled:browser:browser_automation_runtime_provisioning', 'approvals.decisionError'],
        ['target_unavailable', 'target_unavailable', 'errors.actionTargetUnavailable'],
        ['computer_target_not_available', 'computer_target_not_available', 'computerUse.picker.closed'],
    ] as const)('keeps %s diagnostics out of the human-facing failure fallback', (errorCode, error, reason) => {
        expect(presentApprovalFailure({ errorCode, error }, error))
            .toEqual({ reason: t(reason), code: errorCode });
    });
    it('keeps the readable reason apart from its typed code for every Action', () => {
        const failure = { errorCode: 'sandbox_unavailable', error: 'Managed Chromium sandbox is unavailable. Allow it once.' };
        expect(presentApprovalFailure(failure, failure.error)).toEqual({ reason: failure.error, code: 'sandbox_unavailable' });
        // Typed copy that already names the problem carries no code to show.
        expect(presentApprovalFailure({ errorCode: 'approval_stale', error: 'x' }, 'x')).toEqual({ reason: t('approvals.staleFailure'), code: null });
    });
    it('reads an approved change that met a newer revision as unapplied, in words, for a recorded request and a live decision', () => {
        // The executor's English diagnostic is not the product copy, and the stale basis is not a failure of the action.
        const failure = { errorCode: 'conflict', error: 'Reviewed Session metadata revision changed' };
        expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.conflictFailure'), code: null });
        expect(presentApprovalFailure(failure, failure.error)).toEqual({ reason: t('approvals.conflictFailure'), code: null });
    });
    it('never promises that nothing was written when a file refused after others were', () => {
        const failure = { errorCode: 'hash_mismatch', error: 'hash_mismatch', effectAttempted: true };
        expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.failureNoReason'), code: 'hash_mismatch' });
    });
    it.each(['coach_remedy_unavailable', 'coach_evidence_not_current', 'hash_mismatch'])(
        'says a Coach fix or a file changed after it was reviewed, never that no reason was recorded (%s)', errorCode => {
            const failure = { errorCode, error: errorCode };
            expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.conflictFailure'), code: errorCode });
            expect(presentApprovalFailure(failure, errorCode)).toEqual({ reason: t('approvals.conflictFailure'), code: errorCode });
        });
    it.each([
        'database_transaction_conflict_exhausted',
        'project_requester_home_unavailable',
    ])('reads the transient availability failure %s as a busy server that changed nothing, keeping the code for details', (errorCode) => {
        expect(presentApprovalFailure({ errorCode, error: errorCode }, errorCode))
            .toEqual({ reason: t('approvals.transientFailure'), code: errorCode });
        expect(presentApprovalFailure(new HappyError('transport detail', false, { code: errorCode })))
            .toEqual({ reason: t('approvals.transientFailure'), code: errorCode });
        expect(presentRecordedApprovalFailure({ errorCode, error: errorCode }))
            .toEqual({ reason: t('approvals.transientFailure'), code: errorCode });
    });
    it.each([
        ['project_requester_home_unavailable', true],
        ['database_connection_unavailable', false],
        ['access_denied', false],
    ] as const)('offers the same answer again only when nothing ran (%s)', async (code, offered) => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const retry = vi.fn();
        alertApprovalFailure(new HappyError('transport detail', false, { code }), undefined, retry);
        const button = vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(({ text }) => text === t('common.retry'));
        expect(Boolean(button)).toBe(offered);
        button?.onPress?.();
        expect(retry).toHaveBeenCalledTimes(offered ? 1 : 0);
    });
    it('keeps connection loss uncertain for plain, recorded, and decision-executor failures', () => {
        const errorCode = 'database_connection_unavailable';
        const expected = { reason: t('errors.scmOutcomeUnknown'), code: errorCode };
        expect(presentApprovalFailure({ errorCode })).toEqual(expected);
        expect(presentRecordedApprovalFailure({ errorCode, error: errorCode })).toEqual(expected);
        expect(presentApprovalFailure(new HappyError('private transport detail', false, { code: errorCode })))
            .toEqual(expected);
    });
    it('retains the exact typed failure code in the shared decision failure presentation', () => {
        expect(presentApprovalFailure(new HappyError('private transport detail', false,
            { code: 'approval_origin_unavailable' }))).toEqual({ reason: t('approvals.decisionError'), code: 'approval_origin_unavailable' });
        expect(presentApprovalFailure(new Error('private transport detail'))).toEqual({ reason: t('approvals.decisionError'), code: null });
        expect(presentApprovalFailure(new HappyError('private transport detail', false,
            { code: 'present_user_required' })).reason).toBe(t('approvals.decisionAuthorityError'));
    });
    it('reports exact-daemon route refusal with its code before recording a Machine decision', async () => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://missing-replay.test', accountId: 'bob' });
        const request = ApprovalRequestSchema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'source' }, requestedSurface: 'agent',
            actionId: 'session.stop', actionArgs: { sessionId: 'source' }, summary: 'Stop session',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId: 'source', starterDepth: 0, turnDepth: 0 },
                serverId, machineId: 'missing-machine', actionId: 'session.stop', requestId: 'missing-route' } });
        const artifact = { id: 'missing-route-approval', header: buildApprovalRequestArtifactHeaderV1(request) };
        const hook = await renderHook(() => useApprovalDecisionHandler(artifact, request, 'source', serverId));
        try {
            await expect(hook.getCurrent()('approve')).rejects.toMatchObject({ code: 'approval_origin_unavailable' });
            expect(harness.requests.filter(({ path }) => path.includes('/rpc'))).toEqual([]);
        } finally { await hook.unmount(); }
    });
    beforeEach(async () => { standardCleanup(); await harness.reset(); });
    it('records an explicit trigger Skip through the existing decision owner before applying the original effect', async () => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://trigger-skip.test',
            accountId: 'bob', teamsEnabled: true });
        await harness.requireUiApproval(serverId, 'teams.update');
        harness.answer(serverId, '/v1/teams/update', { body: teamSummaryFixture({ name: 'Garden' }) });
        const artifactId = await createAgentApprovalRequest({ serverId, actionId: 'teams.update',
            actionInput: { v: 1, teamId: 'team-1', name: 'Garden' }, actionRequestId: 'trigger-skip' });
        const context = await captureActionAccountContext(serverId);
        try {
            const original = await context.fetchArtifact(artifactId);
            if (!original || typeof original.body !== 'string') throw new Error('Expected pending approval');
            const matched = approvalArtifactBodyMatchesHeaderV1(original.header ?? {}, original.body);
            if (matched?.family !== 'built_in' || matched.request.v !== 2) throw new Error('Expected V2 approval');
            const selected = { automationId: 'shared-workflow', triggerId: 'check', triggerRevision: 1,
                ownerAccountId: 'alice', workflowId: 'workflow', workflowRevision: 1,
                actionIds: ['teams.update'], phase: 'before', mode: 'wait', onFailure: 'ask' };
            const request = ApprovalRequestV2Schema.parse({ ...matched.request, automaticChecks: {
                phase: 'consent', humanApprovalRequired: true,
                humanDecision: { kind: 'approve', authority: 'present_user', decidingAccountId: 'bob', decidedAtMs: 2 },
                subjects: [], selectionStatus: 'ready', notices: [], selected: [selected],
                consents: [{ automationId: selected.automationId, triggerId: selected.triggerId, decision: 'pending' }],
                runs: [], results: [],
            } });
            await context.updateArtifact(artifactId, buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request), original);
            const artifact = await context.fetchArtifact(artifactId);
            if (!artifact) throw new Error('Expected pending automatic consent');
            const hook = await renderHook(() => useApprovalDecisionHandler(artifact, request, '', serverId));
            try {
                const options = { triggerConsent: { automationId: selected.automationId,
                    triggerId: selected.triggerId, decision: 'skip' as const }, onExecution: vi.fn() };
                await expect(hook.getCurrent()('approve', options)).resolves.toBe(true);
                expect(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId) ?? 'null')).toMatchObject({
                    status: 'executed', automaticChecks: { consents: [{ decision: 'skip' }], runs: [],
                        notices: [{ code: 'action_automation_skipped', reason: 'consentSkipped' }] },
                    execution: { ok: true },
                });
            } finally { await hook.unmount(); }
        } finally { context.dispose(); }
    });
    it.each(['pending', 'declined', 'declined_lost_response', 'pending_lost_response', 'publication_pending'] as const)('reconciles a failed draft decline against its %s original', async disposition => {
        const privateDraft = disposition !== 'publication_pending';
        const pending = disposition.startsWith('pending') || !privateDraft;
        const lostResponse = disposition.endsWith('lost_response');
        const serverId = await harness.addHome({ name: 'Draft Home', serverUrl: 'https://draft-decline.test',
            serverIdentityId: 'srv_draft_decline', accountId: 'bob', currentAccount: true });
        await installOwnMachineApprovalReplayBoundary({ harness, serverId, accountId: 'bob', machineId: 'machine' });
        const actionArgs = { discussionId: 'discussion', localId: 'draft-reply',
            content: { v: 1, parts: [{ t: 'text', text: 'A private draft' }] },
            replyTarget: { kind: 'message', messageId: 'question' } };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'source' }, requestedSurface: 'agent',
            actionId: 'discussion.reply', actionArgs, ...(privateDraft ? { discussionDraftReview: true } : {}), summary: 'Review the answer',
            executionOriginV1: buildApprovalExecutionOriginV1({ actionId: 'discussion.reply', input: actionArgs,
                targetSessionId: null, context: { surface: 'agent', authority: 'account_automation', serverId,
                    serverIdentityId: 'srv_draft_decline', runtimeAccountId: 'bob', actionCaller: { kind: 'host' },
                    defaultSessionId: 'source', defaultSessionMachineId: 'machine', actionRequestId: 'draft-reply',
                    discussionReplyReturn: { serverId: 'srv_draft_decline', requestLocalId: 'question', acceptedTurnId: 'turn' } } }),
        });
        const artifact = { id: 'draft-decline', header: buildApprovalRequestArtifactHeaderV1(request) };
        await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            ...artifact, header: encodePlainArtifactStoredContent(artifact.header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) });
        const failureCause = lostResponse ? { phase: 'session.message.reply', errorClass: 'TypeError' } as const
            : { phase: 'session.message.reply', errorClass: 'HttpStatusError', errorCode: 'database_transaction_conflict_exhausted', httpStatus: 503 } as const;
        // The Home HTTP transport is the boundary; the draft routing, decision
        // executor and presentation beneath it remain real.
        const reviewPath = '/v2/sessions/source/messages/by-local-id/question/reply';
        harness.answer(serverId, `POST ${reviewPath}`, lostResponse ? { dispatchThenFail: true }
            : { status: 503, body: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } });
        harness.answer(serverId, `GET ${reviewPath}`, { body: { v: 1, status: 'available', progress: {
            v: 1, mode: 'return', discussion: { discussionId: 'discussion', messageId: 'question',
                throughSeq: 1, participantSessionId: 'source' }, acceptedTurnId: 'turn',
            disposition: !pending ? 'released' : 'return_pending',
            outcome: !pending ? { kind: 'declined' } : { kind: 'answer', result: { sessionId: 'source', messageId: 'answer' } },
        } } });
        const hook = await renderHook(() => useApprovalDecisionHandler(artifact, request, 'source', serverId));
        try {
            const onExecution = vi.fn();
            const failure: unknown = await hook.getCurrent()('reject', { onExecution }).catch((error: unknown) => error);
            if (!pending) {
                expect(failure).toBe(true);
                expect(onExecution).toHaveBeenCalledOnce();
                expect(ApprovalRequestV2Schema.parse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifact.id) ?? 'null')).status).toBe('rejected');
            } else {
                expect(failure).toMatchObject({ code: 'unavailable', failureCause });
                if (!lostResponse) expect(presentApprovalFailure(failure).reason).toBe(t('approvals.transientFailure'));
                expect(onExecution).not.toHaveBeenCalled();
                expect(ApprovalRequestV2Schema.parse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifact.id) ?? 'null')).status).toBe('open');
            }
            if (pending) {
                const { useInlineApprovalDecision, ApprovalInlineDecisionBar } = await import('@/components/approvals/ApprovalInlineDecision');
                const { Modal } = await import('@/modal');
                vi.mocked(Modal.alert).mockClear();
                const onDecided = vi.fn();
                const inline = await renderHook(() => useInlineApprovalDecision(artifact, request, 'source', serverId, onDecided));
                try {
                    await act(async () => { await inline.getCurrent().answer('reject'); });
                    const decisionFailure = inline.getCurrent().failure;
                    expect(decisionFailure).toMatchObject({ decision: 'reject', cause: { code: 'unavailable', failureCause } });
                    const requestId = decisionFailure?.cause instanceof HappyError ? decisionFailure.cause.requestId : undefined;
                    expect(requestId).toEqual(expect.any(String));
                    expect(inline.getCurrent().deciding).toBeNull();
                    expect(onDecided).not.toHaveBeenCalled();
                    expect(Modal.alert).not.toHaveBeenCalled();
                    if (!lostResponse) {
                        const screen = await renderScreen(React.createElement(ApprovalInlineDecisionBar, {
                            decision: inline.getCurrent(), testIDPrefix: 'draft-review', layout: 'inline',
                            onOpenPage: vi.fn(), openPageLabel: 'Review',
                        }));
                        try {
                            expect(screen.findHostByTestId('draft-review-failure')).not.toBeNull();
                            expect(screen.getTextContent()).toContain(t('approvals.transientFailure'));
                            expect(screen.getTextContent()).toContain(t('common.retry'));
                            expect(screen.getTextContent()).not.toContain(failureCause.phase);
                            await screen.pressByTestIdAsync('draft-review-failure-details-toggle');
                            expect(screen.getTextContent()).toContain(failureCause.phase);
                            expect(screen.getTextContent()).toContain(requestId);
                            expect(screen.getTextContent()).toContain('database_transaction_conflict_exhausted');
                        } finally { await screen.unmount(); }
                    }
                    harness.answer(serverId, `POST ${reviewPath}`, { body: { v: 1, ok: true, progress: {
                        v: 1, mode: 'return', disposition: 'released', acceptedTurnId: 'turn',
                        ...(privateDraft ? { outcome: { kind: 'declined' } } : {
                            outcome: { kind: 'answer', result: { sessionId: 'source', messageId: 'answer' } },
                            returnPublication: { kind: 'failed', failure: { code: 'approval_rejected', phase: 'action_admission', retryable: false } },
                        }),
                        discussion: { discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: 'source' },
                    } } });
                    await act(async () => { await inline.getCurrent().answer('reject'); });
                    expect(inline.getCurrent().failure).toBeNull();
                    expect(onDecided).toHaveBeenCalledWith('reject');
                } finally { await inline.unmount(); }
            }
        } finally { await hook.unmount(); }
    });
    it.each(['executed', 'failed', 'refused'] as const)('retains the daemon decision receipt for a %s outcome without replay authority', async status => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://approval-settlement.test',
            serverIdentityId: 'srv_approval-settlement', accountId: 'bob', currentAccount: true });
        await installOwnMachineApprovalReplayBoundary({ harness, serverId, accountId: 'bob', machineId: 'machine' });
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'source' }, requestedSurface: 'agent',
            // APPR-S1 step 2: Account title edits replay in the app; archive
            // remains Session-placed and exercises the exact-daemon receipt.
            actionId: 'session.archive', actionArgs: { sessionId: 'source' }, summary: 'Archive session',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'api', caller: { kind: 'host' },
                serverId, serverIdentityId: 'srv_approval-settlement', accountId: 'bob', principalId: 'principal', credentialId: 'credential',
                machineId: 'machine', sessionId: 'source', target: { kind: 'session', sessionId: 'source' },
                actionId: 'session.archive', requestId: 'title-request', externalActionInputSignature: 'a'.repeat(4412),
                externalActionExecutionAuthorization: { v: 1, token: 'synthetic-private-daemon-authorization', binding: {
                    serverIdentityId: 'srv_approval-settlement', accountId: 'bob', principalId: 'principal', credentialId: 'credential',
                    grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine', custodianAccountId: 'bob', installationId: 'machine-installation',
                    actionId: 'session.archive', requestId: 'title-request', requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'session', sessionId: 'source' },
                } },
            } });
        const artifact = { id: 'lost-title-receipt', header: buildApprovalRequestArtifactHeaderV1(request) };
        await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            ...artifact, header: encodePlainArtifactStoredContent(artifact.header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) });
        // The daemon is the process boundary: it committed a valid settlement
        // before the HTTP caller lost its receipt. The public reader remains real.
        let decisionRequestId: string | undefined;
        harness.answer(serverId, '/v1/actions/approval.request.decide', { select: async input => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
            decisionRequestId = envelope.requestId;
            if (status === 'refused') return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
                actionId: 'approval.request.decide', requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
                    failureCause: { phase: 'session.archive', errorClass: 'RpcError', errorCode: 'machine_offline', httpStatus: null } },
            }) };
            const execution = status === 'executed' ? { executedAtMs: 3, ok: true, result: {} }
                : { executedAtMs: 3, ok: false, requestId: envelope.requestId, effectAttempted: false,
                    errorCode: 'target_unavailable', error: 'target_unavailable',
                    failureCause: { phase: 'session.archive', errorClass: 'RpcError', errorCode: 'machine_offline', httpStatus: null } };
            const settled = ApprovalRequestV2Schema.parse({ ...request, status, updatedAtMs: 3,
                decision: { kind: 'approve', decidedAtMs: 2 }, execution });
            const context = await captureActionAccountContext(serverId);
            try {
                // The deciding executor already persisted consent. Use the
                // actual current revision and Artifact codec for settlement,
                // rather than silently losing a hard-coded revision-1 CAS.
                const basis = await context.fetchArtifact(artifact.id);
                if (!basis) throw new Error('Expected the approval before daemon settlement');
                await context.updateArtifact(artifact.id, buildApprovalRequestArtifactHeaderV1(settled), JSON.stringify(settled), basis);
                const persisted = await context.fetchArtifact(artifact.id);
                expect(persisted?.isDecrypted).toBe(true);
                expect(approvalArtifactBodyMatchesHeaderV1(persisted?.header ?? {},
                    typeof persisted?.body === 'string' ? persisted.body : null)?.request.status).toBe(status);
            } finally { context.dispose(); }
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide', requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' } }) };
        } });
        const hook = await renderHook(() => useApprovalDecisionHandler(artifact, request, 'source', serverId));
        try {
            if (status === 'executed') await expect(hook.getCurrent()('approve')).resolves.toBe(true);
            else {
                const failure: unknown = await hook.getCurrent()('approve').catch((error: unknown) => error);
                const { alertApprovalFailure } = await import('./useApprovalDecisionHandler');
                const { Modal } = await import('@/modal');
                vi.mocked(Modal.alert).mockClear();
                alertApprovalFailure(failure);
                const details = vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
                expect(details).toBeDefined();
                await details?.onPress?.();
                const disclosed = String(vi.mocked(Modal.alert).mock.calls[1]?.[1]);
                expect(disclosed).toContain('target_unavailable');
                expect(disclosed).toContain('session.archive');
                expect(disclosed).toContain('machine_offline');
                expect(disclosed).toContain('false');
                expect(decisionRequestId).toEqual(expect.any(String));
                expect(disclosed).toContain(decisionRequestId);
                if (status === 'failed') {
                    const recorded = JSON.parse(harness.artifacts(serverId).readPlainBody(artifact.id) ?? 'null');
                    expect(recorded.execution.requestId).toBe(decisionRequestId);
                }
            }
            expect(harness.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
            expect(harness.artifacts(serverId).readPlainBody(artifact.id)).toContain('synthetic-private-daemon-authorization');
        } finally { await hook.unmount(); }
    });
    it.each([
        { name: 'recorded on the approval', recorded: true },
        { name: 'recorded after a choice about automatic checks', recorded: true, triggerConsent: { automationId: 'automation', triggerId: 'trigger', decision: 'skip' as const } },
        { name: 'that never reached the approval', recorded: false },
    ])('settles a plugin Action on its card for a refusal $name', async ({ recorded, triggerConsent }) => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://plugin-refusal.test',
            serverIdentityId: 'srv_plugin-refusal', accountId: 'bob', currentAccount: true });
        await installOwnMachineApprovalReplayBoundary({ harness, serverId, accountId: 'bob', machineId: 'machine' });
        const origin = 'srv_plugin-refusal';
        const request = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'source' }, requestedSurface: 'agent',
            qualifiedActionId: 'com.acme.files/actions/edit', input: { path: 'prices.xlsx' }, secretInputPaths: [],
            sourceCustody: { kind: 'development', registeredRootId: '/plugins/files' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
            replayPlacement: { serverId: origin, machineId: 'machine' },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId: 'source', starterDepth: 0, turnDepth: 0 },
                serverId: origin, serverIdentityId: origin, accountId: 'bob', machineId: 'machine', sessionId: 'source',
                target: { kind: 'machine', machineId: 'machine' }, actionId: 'action.invoke', requestId: 'edit-prices' },
            summary: 'Change prices',
        });
        const artifact = { id: 'plugin-refusal', header: buildTargetActionApprovalArtifactHeaderV1(request) };
        await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            ...artifact, header: encodePlainArtifactStoredContent(artifact.header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) });
        // The computer ran the plugin's Action: it answers with the plugin's refusal, beside the record it settled.
        const refusal = { ok: false as const, errorCode: 'hash_mismatch', error: 'hash_mismatch' };
        harness.answer(serverId, '/v1/actions/approval.request.decide', { select: async input => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
            if (recorded) {
                const settled = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'failed', updatedAtMs: 3,
                    decision: { kind: 'approve', decidedAtMs: 2 }, execution: { executedAtMs: 3, ...refusal } });
                const context = await captureActionAccountContext(serverId);
                try {
                    const basis = await context.fetchArtifact(artifact.id);
                    if (!basis) throw new Error('Expected the approval before its settlement');
                    await context.updateArtifact(artifact.id, buildTargetActionApprovalArtifactHeaderV1(settled), JSON.stringify(settled), basis);
                } finally { context.dispose(); }
            }
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                requestId: envelope.requestId, execution: refusal }) };
        } });
        const hook = await renderHook(() => useApprovalDecisionHandler(artifact, request, 'source', serverId));
        try {
            const onExecution = vi.fn();
            const answer: unknown = await hook.getCurrent()('approve', { onExecution, ...(triggerConsent ? { triggerConsent } : {}) }).catch((error: unknown) => error);
            // After such a choice the card is the only answer, as for the App's own Actions.
            if (triggerConsent) expect(answer).toBe(true);
            else {
                expect(answer).toMatchObject({ code: 'hash_mismatch' });
                expect(presentApprovalFailure(answer).reason).toBe(t('approvals.conflictFailure'));
            }
            // A card that got its execution says it by itself; without one the person still needs the window.
            if (recorded) expect(onExecution).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(refusal));
            else expect(onExecution).not.toHaveBeenCalled();
            expect(harness.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
        } finally { await hook.unmount(); }
    });
    it.each(['executed', 'outcome_unknown', 'unmounted'] as const)('follows the Artifact observer after a non-terminal readback until %s', async status => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://approval-settlement.test',
            serverIdentityId: 'srv_approval-settlement', accountId: 'bob', currentAccount: true });
        await installOwnMachineApprovalReplayBoundary({ harness, serverId, accountId: 'bob', machineId: 'machine' });
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'source' }, requestedSurface: 'agent',
            // APPR-S1 step 2: Account title edits replay in the app; archive
            // remains Session-placed and exercises the exact-daemon receipt.
            actionId: 'session.archive', actionArgs: { sessionId: 'source' }, summary: 'Archive session',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'api', caller: { kind: 'host' },
                serverId, serverIdentityId: 'srv_approval-settlement', accountId: 'bob', principalId: 'principal', credentialId: 'credential',
                machineId: 'machine', sessionId: 'source', target: { kind: 'session', sessionId: 'source' },
                actionId: 'session.archive', requestId: 'title-request', externalActionInputSignature: 'a'.repeat(4412),
                externalActionExecutionAuthorization: { v: 1, token: 'synthetic-private-daemon-authorization', binding: {
                    serverIdentityId: 'srv_approval-settlement', accountId: 'bob', principalId: 'principal', credentialId: 'credential',
                    grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine', custodianAccountId: 'bob', installationId: 'machine-installation',
                    actionId: 'session.archive', requestId: 'title-request', requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'session', sessionId: 'source' },
                } },
            } });
        const artifact = { id: 'lost-title-receipt', header: buildApprovalRequestArtifactHeaderV1(request) };
        await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            ...artifact, header: encodePlainArtifactStoredContent(artifact.header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) });
        // The daemon response is ambiguous while the Artifact is still executing.
        let decisionRequestId: string | undefined;
        let settle: (() => Promise<void>) | undefined;
        harness.answer(serverId, '/v1/actions/approval.request.decide', { select: async input => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
            decisionRequestId = envelope.requestId;
            const execution = status !== 'outcome_unknown' ? { executedAtMs: 3, ok: true, result: {} }
                : { executedAtMs: 3, ok: false, requestId: envelope.requestId, effectAttempted: true,
                    errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown',
                    failureCause: { phase: 'session.archive', errorClass: 'RpcError', errorCode: 'machine_offline', httpStatus: null } };
            const settled = ApprovalRequestV2Schema.parse({ ...request, status: status === 'unmounted' ? 'executed' : status, updatedAtMs: 3,
                decision: { kind: 'approve', decidedAtMs: 2 }, execution });
            settle = async () => {
                const context = await captureActionAccountContext(serverId);
                try {
                    // The deciding executor already persisted consent. Use the
                    // actual current revision and Artifact codec for settlement,
                    // rather than silently losing a hard-coded revision-1 CAS.
                    const basis = await context.fetchArtifact(artifact.id);
                    if (!basis) throw new Error('Expected the approval before daemon settlement');
                    await context.updateArtifact(artifact.id, buildApprovalRequestArtifactHeaderV1(settled), JSON.stringify(settled), basis);
                    const persisted = await context.fetchArtifact(artifact.id);
                    expect(persisted?.isDecrypted).toBe(true);
                    expect(approvalArtifactBodyMatchesHeaderV1(persisted?.header ?? {},
                        typeof persisted?.body === 'string' ? persisted.body : null)?.request.status).toBe(status === 'unmounted' ? 'executed' : status);
                } finally { context.dispose(); }
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                publishHomeAccountChange(serverId, [artifact.id], { changeKinds: ['artifact'] });
            };
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide', requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' } }) };
        } });
        const { useApprovalArtifact } = await import('@/components/approvals/useApprovalArtifact');
        const { alertApprovalFailure } = await import('./useApprovalDecisionHandler');
        const { Modal } = await import('@/modal');
        const hook = await renderHook(() => {
            const observed = useApprovalArtifact({ artifactId: artifact.id, serverId, observeWhileUnfocused: true });
            const matched = observed.artifact && approvalArtifactBodyMatchesHeaderV1(observed.artifact.header ?? {}, observed.artifact.body);
            const approval = matched?.family === 'built_in' ? matched.request : request;
            return { decide: useApprovalDecisionHandler(artifact, approval, 'source', serverId), status: approval.status };
        });
        try {
            vi.mocked(Modal.alert).mockClear();
            let finished = false;
            const decision = hook.getCurrent().decide('approve').catch(error => { alertApprovalFailure(error); return false; })
                .then(value => { finished = true; return value; });
            await vi.waitFor(() => expect(settle).toBeDefined());
            // The real public read is still non-terminal after the ambiguous acknowledgement.
            await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
            expect(finished).toBe(false);
            expect(Modal.alert).not.toHaveBeenCalled();
            if (status === 'unmounted') {
                await hook.unmount();
                expect(await decision).toBe(false);
                expect(Modal.alert).toHaveBeenCalled();
                return;
            }
            await act(async () => { await settle!(); });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe(status));
            expect(await decision).toBe(status === 'executed');
            if (status === 'executed') expect(Modal.alert).not.toHaveBeenCalled();
            else expect(Modal.alert).toHaveBeenCalledWith(t('toolView.pending.unknownTitle'),
                t('toolView.pending.unknownDescription'), expect.any(Array));
            expect(harness.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(1);
        } finally { await hook.unmount(); }
    });
    it('preserves a typed effect refusal after the approval decision was recorded', async () => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://effect-failure.test',
            accountId: 'bob', teamsEnabled: true });
        await harness.requireUiApproval(serverId, 'teams.update');
        harness.answer(serverId, '/v1/teams/update', { status: 409, body: { error: 'team_archived' } });
        const artifactId = await createAgentApprovalRequest({ serverId, actionId: 'teams.update',
            actionInput: { v: 1, teamId: 'team-1', name: 'Garden' }, actionRequestId: 'rename-effect-refused' });
        const context = await captureActionAccountContext(serverId);
        try {
            const artifact = await context.fetchArtifact(artifactId);
            if (!artifact || typeof artifact.body !== 'string') throw new Error('Expected pending approval');
            const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
            if (parsed?.family !== 'built_in') throw new Error('Expected built-in approval');
            const hook = await renderHook(() => useApprovalDecisionHandler(artifact, parsed.request, '', serverId));
            try {
                const onExecution = vi.fn();
                const failure: unknown = await hook.getCurrent()('approve', { onExecution }).catch((error: unknown) => error);
                expect(failure).toMatchObject({ code: 'team_archived' });
                expect(presentApprovalFailure(failure).code).toBe('team_archived');
                expect(onExecution).toHaveBeenCalledOnce();
                expect(onExecution).toHaveBeenCalledWith(expect.objectContaining({
                    ok: false, errorCode: 'team_archived',
                }));
                expect(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId) ?? 'null')).toMatchObject({
                    status: 'failed', decision: { kind: 'approve' }, execution: { ok: false, errorCode: 'team_archived' },
                });
            } finally { await hook.unmount(); }
        } finally { context.dispose(); }
    });
    it.each(['the press started while it was still open', 'the settled receipt is already on screen'] as const)(
        'reports a durably stale V2 execution when %s', async shown => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://stale-effect.test',
            accountId: 'bob', teamsEnabled: true });
        await harness.requireUiApproval(serverId, 'teams.update');
        const artifactId = await createAgentApprovalRequest({ serverId, actionId: 'teams.update',
            actionInput: { v: 1, teamId: 'team-1', name: 'Garden' }, actionRequestId: 'stale-effect' });
        const request = ApprovalRequestV2Schema.parse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId)!));
        // The daemon/other app already settled the request. Store its receipt
        // at the Home boundary; an arbitrary HTTP409 is a Home conflict, not
        // proof of an approval-domain stale execution.
        const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'failed', updatedAtMs: request.updatedAtMs + 2,
            decision: { kind: 'approve', decidedAtMs: request.updatedAtMs + 1 },
            execution: { executedAtMs: request.updatedAtMs + 2, ok: false, errorCode: 'approval_stale', error: 'approval_stale',
                details: { reason: 'session_changed' } },
        });
        const context = await captureActionAccountContext(serverId);
        try {
            const basis = await context.fetchArtifact(artifactId);
            if (!basis) throw new Error('Expected the approval before settlement');
            await context.updateArtifact(artifactId, buildApprovalRequestArtifactHeaderV1(settled), JSON.stringify(settled), basis);
        } finally { context.dispose(); }
        const hook = await renderHook(() => useApprovalDecisionHandler({ id: artifactId, header: null },
            shown === 'the settled receipt is already on screen' ? settled : request, '', serverId));
        try {
            if (shown === 'the settled receipt is already on screen') {
                // Its page already says why. Pressing again only sends the recorded answer; nothing runs.
                const onExecution = vi.fn();
                await expect(hook.getCurrent()('approve', { onExecution })).resolves.toBe(true);
                expect(onExecution.mock.calls[0]?.[0]).toMatchObject({ ok: false, errorCode: 'approval_stale' });
                expect(presentRecordedApprovalFailure(settled.execution!).reason).toBe(t('approvals.staleSessionChanged'));
            } else {
                const decision = hook.getCurrent()('approve');
                await expect(decision).rejects.toMatchObject({ code: 'approval_stale', canTryAgain: false });
                const failure: unknown = await decision.catch((error: unknown) => error);
                expect(presentApprovalFailure(failure).reason).toBe(t('approvals.staleSessionChanged'));
            }
            expect(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId)!)).toMatchObject({
                status: 'failed', decision: { kind: 'approve' }, execution: { ok: false, errorCode: 'approval_stale' },
            });
            expect(harness.requestsFor('/v1/teams/update')).toHaveLength(0);
        } finally { await hook.unmount(); }
    });
    it('leaves a legacy request open without recording consent or attempting an effect', async () => {
        const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://stale-approval.test', accountId: 'bob' });
        const request = ApprovalRequestSchema.parse({
            v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'mcp' }, requestedSurface: 'mcp',
            actionId: 'session.spawn_new', summary: 'Create session', serverId,
            actionArgs: { creationKey: 'api:stale-directory', executionTarget: { serverId, machineId: 'machine' },
                directory: '/repo/new', organizationPlacement: { folderId: null, tagIds: [] },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                initialInput: { text: 'Inspect this repository.' } },
            sessionCreationDirectoryApproval: { v: 1, executionTarget: { serverId, machineId: 'machine' }, directory: '/repo/new' },
        });
        const artifact = { id: 'stale-approval', header: buildApprovalRequestArtifactHeaderV1(request) };
        const response = await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            ...artifact, header: encodePlainArtifactStoredContent(artifact.header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) });
        expect(response?.ok).toBe(true);
        const hook = await renderHook(() => useApprovalDecisionHandler(artifact, request, '', serverId));
        // APPROVALS-SIMPLIFY step 2 resolves V1 as legacy/unavailable before
        // consent; it no longer manufactures a failed execution receipt.
        await expect(hook.getCurrent()('approve')).resolves.toBe(false);
        expect(JSON.parse(harness.artifacts(serverId).readPlainBody(artifact.id) ?? 'null')).toEqual(request);
        expect(harness.requests.filter(({ path }) => path.includes('/rpc'))).toEqual([]);
        await hook.unmount();
    });
    it('cancels a real pending Machine open without running the physical effect', async () => {
        await loadSyncSingletonForTests();
        const serverId = await harness.addHome({ name: 'Terminal Home', serverUrl: 'https://terminal-cancel.test',
            serverIdentityId: 'srv_terminal-cancel', accountId: 'bob', currentAccount: true });
        await installOwnMachineApprovalReplayBoundary({ harness, serverId, accountId: 'bob', machineId: 'machine' });
        await harness.requireUiApproval(serverId, 'machines.terminal.open');
        const artifactId = await createAgentApprovalRequest({ serverId, actionId: 'machines.terminal.open',
            actionInput: { serverId, machineId: 'machine', terminalKey: 'owned-member', cwd: '/accepted' }, actionRequestId: 'open-own-member' });
        const context = await captureActionAccountContext(serverId);
        try {
            const artifact = await context.fetchArtifact(artifactId);
            if (!artifact || typeof artifact.body !== 'string') throw new Error('Expected actual pending Artifact');
            const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
            if (parsed?.family !== 'built_in') throw new Error('Expected built-in approval');
            const hook = await renderHook(() => useApprovalDecisionHandler(artifact, parsed.request, '', serverId));
            expect(await hook.getCurrent()('cancel')).toBe(true);
            const canceled = harness.artifacts(serverId).readPlainBody(artifactId);
            expect(canceled && JSON.parse(canceled)).toMatchObject({ status: 'canceled' });
            expect(canceled && JSON.parse(canceled)).not.toHaveProperty('decision');
            expect(harness.requests.filter(request => request.path.includes('/rpc'))).toEqual([]);
            await hook.unmount();
        } finally { context.dispose(); }
    });
});
