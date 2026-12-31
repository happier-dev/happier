import { expect, it } from 'vitest';
import { buildRuntimeAuthRecoveryAttemptId, buildRuntimeAuthSignInReportId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { createReducer, normalizeRawMessage, reducer } from '@happier-dev/session-core';
import type { Message } from '@happier-dev/session-core/messages';

import { createRuntimeFailureTranscriptProjector } from '../../../../../../cli/src/agent/runtime/session/transcripts/runtimeFailureTranscript';
import { buildAcpAgentMessageEnvelope } from '../../../../../../cli/src/api/session/acpMessageEnvelope';
import { RuntimeAuthRecoveryScheduler } from '../../../../../../cli/src/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthRecoveryAttemptTransitionLocalId } from '../../../../../../cli/src/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryProjection';
import { filterVisibleTranscriptMessageIds } from './runtimeIssueRepeatProjection';

it('keeps failures from two accounts visible until their own sign-in is proved', async () => {
    const sessionId = 'two-sign-ins';
    const serviceId = 'happier.agent.claude/claude-subscription';
    const rows: NonNullable<ReturnType<typeof normalizeRawMessage>>[] = [];
    const append = (id: string, value: unknown) => {
        const row = normalizeRawMessage(id, id, rows.length + 1, value, { seq: rows.length + 1 });
        if (!row) throw new Error('Expected a stored transcript record');
        rows.push(row);
    };
    const write = createRuntimeFailureTranscriptProjector({
        provider: 'claude', providerName: 'Claude',
        session: {
            sessionId,
            enqueueAgentMessageCommitted: async (provider, body, options) => {
                if (body.type === 'message') append(options.localId, buildAcpAgentMessageEnvelope({ provider, body, meta: options.meta }));
                return { persisted: true, delivered: true, committedSequence: rows.length + 1 };
            },
        },
    });
    const fail = async (turnId: string, profileId: string) => {
        const issue: SessionRuntimeIssueV1 = {
            v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error',
            code: 'provider_endpoint_auth_required', agentId: 'claude', occurredAt: 1,
            usageLimit: {
                v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
                connectedService: { serviceId, profileId, groupId: null },
            },
        };
        await write({ sessionId, kind: 'turn-failed', turnId, sequence: rows.length + 1, emittedAtMs: 1,
            diagnostic: { code: issue.code, severity: 'error' } }, { issue });
    };
    const visible = (messages: readonly Message[]) => filterVisibleTranscriptMessageIds(
        messages.map(row => row.id), Object.fromEntries(messages.map(row => [row.id, row])),
    );
    await fail('work-turn', 'work');
    await fail('personal-turn', 'personal');
    const before = reducer(createReducer(), rows, null).messages;
    expect(before).toHaveLength(2);
    const [work, personal] = before;
    expect(work?.meta?.runtimeIssueV1?.usageLimit?.connectedService).toEqual({ serviceId, profileId: null, groupId: null });
    expect.soft(visible(before)).toEqual([work!.id, personal!.id]);

    // The reconnect notice about a refused message is that message's own row; one without such a row stays.
    const notice = (diagnosticLocalId: string) => {
        const localId = buildRuntimeAuthRecoveryAttemptTransitionLocalId({
            attemptId: buildRuntimeAuthRecoveryAttemptId(buildRuntimeAuthSignInReportId(diagnosticLocalId)), transition: 'terminal' });
        return normalizeRawMessage(localId, localId, 10, { role: 'agent', content: { type: 'event', id: localId, data: {
            type: 'connected-service-runtime-auth-recovery', status: 'cancelled', terminal: true, serviceId, profileId: 'work',
            reason: 'connected_service_credential_reconnect_required',
        } } }, { seq: 10 })!;
    };
    const noticed = reducer(createReducer(), [...rows, notice(work!.localId!), notice('another-turn')], null).messages;
    expect(noticed).toHaveLength(4);
    const kept = noticed.find(row => row.localId === notice('another-turn').localId);
    expect(visible(noticed)).toEqual([work!.id, personal!.id, kept!.id].map(id => noticed.find(row => row.id === id
        || row.localId === before.find(old => old.id === id)?.localId)!.id));

    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, recover: async () => ({ status: 'not_classified' }) });
    try {
        const classification = { kind: 'auth_expired', serviceId, profileId: 'work', groupId: null, resetsAtMs: null,
            planType: null, rateLimits: null, source: 'structured_provider_error' } as const;
        await scheduler.beginClassifiedFailure({ reportId: buildRuntimeAuthSignInReportId(work!.localId!),
            sessionId, switchesThisTurn: 0, classification });
        await scheduler.markSucceededByKey({ sessionId, serviceId, profileId: 'work', groupId: null });
        const event = scheduler.readForSession(sessionId)[0]?.pendingVisibleEvents?.find(event => event.transition === 'recovered');
        if (!event) throw new Error('The scheduler did not publish the proved sign-in');
        const localId = buildRuntimeAuthRecoveryAttemptTransitionLocalId(event);
        append(localId, { role: 'agent', content: { type: 'event', id: localId, data: event.transcriptEvent } });
        const after = reducer(createReducer(), rows, null).messages;
        const otherFailure = after.find(row => row.localId === personal!.localId);
        const recovered = after.find(row => row.localId === localId && row.kind === 'agent-event');
        if (!otherFailure || !recovered) throw new Error('Expected the other failure and the recovery notice');
        expect.soft(visible(after.filter(row => row.id !== otherFailure.id))).toEqual([recovered.id]);
        expect(visible(after)).toEqual([otherFailure.id, recovered.id]);
    } finally {
        scheduler.dispose();
    }
});
