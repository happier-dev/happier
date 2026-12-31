import { afterEach, describe, expect, it } from 'vitest';
import { SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readProviderRuntimeRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storageStore';
import { readRuntimeIssueMessageMeta } from '../transcript/events/runtimeIssueMessage';
import { resolveTranscriptMessageDisplayText } from '../transcript/messageDisplayText';
import { projectTranscriptFindText } from '../transcript/find/transcriptFindText';
import { describeSessionLastTurnFailure, presentExecutionRunFailure, presentExecutionRunFailureSummary, presentSessionRuntimeIssue } from './sessionRuntimeIssuePresentation';

const previous = storage.getState();

describe('a failed turn in the owner\'s app', () => {
    afterEach(() => { storage.setState(previous, true); });

    it('gives the same provider outage recovery in a conversation and on a Run', () => {
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1_000,
            agentTurnId: 'turn-1', code: 'agent_session_error',
            failureCause: { code: 'provider_endpoint_unavailable', phase: 'turn', failureReason: 'unknown', httpStatus: 503 },
        });
        const row = resolveTranscriptMessageDisplayText({
            kind: 'agent-text', id: 'a', localId: null, createdAt: 1, text: 'Provider request failed',
            meta: { source: 'runtime', runtimeIssueV1: issue },
        }, { ownerAccountId: undefined });
        const runError = { code: issue.code, runtimeIssueV1: issue };
        expect(row.text).toContain('Try again shortly');
        expect(presentExecutionRunFailure(runError)?.message).toBe(row.text);
        expect(presentExecutionRunFailureSummary(runError)?.summary).toBe(row.text);
    });

    it('gives a next step for an HTTP refusal that names no cause', () => {
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1_000,
            code: 'codex_app_server_turn_failed',
            failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 404 },
        });
        const words = t('session.runtimeFailure.providerRefusedStatus', { status: 404 });
        expect(words).toContain('HTTP 404');
        expect(presentExecutionRunFailureSummary({ code: issue.code, runtimeIssueV1: issue }).summary).toBe(words);
        // The command line says the same English sentence.
        expect(readProviderRuntimeRefusalV1(issue)?.text).toBe(words);
    });

    it.each([
        { agentId: 'codex', code: 'codex_app_server_turn_failed', failureReason: 'unclassified_provider_error',
            providerErrorMessage: 'Invalid image in your last message. Please remove it and try again.' },
        { agentId: 'pi', code: 'pi_provider_session_error', failureReason: 'unknown', httpStatus: 400,
            providerErrorMessage: 'messages.2.content.1.image.source.base64: The image was refused' },
        { agentId: 'opencode', code: 'opencode_provider_session_error', failureReason: 'unknown', httpStatus: 400,
            providerErrorCode: 'invalid_request_error',
            providerErrorMessage: 'messages.2.content.1.image.source.base64: The image was refused' },
    ])('offers a way back after a $agentId attachment refusal', ({ agentId, code, ...failureCause }) => {
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1_000,
            agentId, agentTurnId: 'turn-1', code, failureCause: { phase: 'turn', retryable: false, ...failureCause },
        });
        const row = {
            kind: 'agent-text' as const, id: 'a', localId: null, createdAt: 1, text: failureCause.providerErrorMessage,
            meta: { source: 'runtime' as const, runtimeIssueHasNativeReason: true as const, runtimeIssueV1: issue },
        };
        const displayed = resolveTranscriptMessageDisplayText(row, { ownerAccountId: undefined }).text;
        expect(displayed).toContain(failureCause.providerErrorMessage);
        expect(displayed).toContain('Conversation only');
        expect(displayed).toContain('start a new Session');
        expect(displayed).toContain('without the attachment');
        expect(resolveTranscriptMessageDisplayText(row, { ownerAccountId: undefined, sessionRestart: 'unavailable' }).text)
            .not.toContain('Conversation only');
    });

    it.each([true, false])('explains recovery for a retained picture (cause has native reason: %s)', causeHasReason => {
        const reason = 'This model does not support image inputs.';
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1_000,
            agentId: 'opencode', agentTurnId: 'turn-2', code: 'opencode_provider_session_error',
            failureCause: {
                phase: 'turn', failureReason: 'unknown', httpStatus: 400, providerErrorCode: 'invalid_request_error',
                ...(causeHasReason ? { providerErrorMessage: reason } : {}),
            },
        });
        const row = {
            kind: 'agent-text' as const, id: 'later-turn-failure', localId: null, createdAt: 1_000,
            text: `Test Agent turn failed: ${reason}`,
            meta: { source: 'runtime' as const, runtimeIssueHasNativeReason: true as const, runtimeIssueV1: issue },
        };
        const displayed = resolveTranscriptMessageDisplayText(row, { ownerAccountId: undefined }).text;
        expect(displayed).toContain(reason);
        expect(displayed).toContain('Choose a model that can read pictures');
        expect(displayed).toContain('Rewind → Conversation only on the message with the picture, if available.');
        expect(projectTranscriptFindText(row)[0]?.sourceText).toBe(displayed);
        expect(resolveTranscriptMessageDisplayText({
            ...row,
            meta: { ...row.meta, runtimeIssueV1: { ...issue, inputRejected: true } },
        }, { ownerAccountId: undefined }).text).not.toContain('Choose a model that can read pictures');
    });

    it('explains when a shared connection cannot apply its reasoning limits in the transcript row', () => {
        const code = 'request_constraint_unsupported';
        const meta = { source: 'runtime' as const, runtimeIssueV1: SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential', occurredAt: 1_000,
            agentTurnId: 'turn-1', code: 'team_credential', teamCredential: { v: 1, resourceId: 'shared', reasonCode: code },
        }) };
        expect(readRuntimeIssueMessageMeta(meta)?.teamCredential?.reasonCode).toBe(code);
        const row = resolveTranscriptMessageDisplayText({
            kind: 'agent-text', id: 'a', localId: null, createdAt: 1, text: 'Agent request failed', meta,
        }, { ownerAccountId: undefined });
        expect(row.text).toMatch(/can.t apply its reasoning limits to the request.s reasoning settings/i);
    });

    it('keeps the cause, the account and the raw words a visitor never reads', () => {
        const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1_000,
            agentId: 'codex', agentTurnId: 'turn-1', code: 'claude_billing_error', sanitizedPreview: 'Acme Models refused owner@example.test',
            failureCause: { phase: 'turn', failureReason: 'unknown', httpStatus: 402 } };
        const billing = 'The provider refused this for billing. Add credit there, or choose another model.';
        const meta = { source: 'runtime' as const, runtimeIssueV1: issue };
        expect(readRuntimeIssueMessageMeta(meta)).toBe(issue);
        expect(resolveTranscriptMessageDisplayText({ kind: 'agent-text', id: 'a', localId: null, createdAt: 1, text: 'raw', meta }, { ownerAccountId: undefined }).text).toBe(billing);
        expect(presentSessionRuntimeIssue(issue).technicalLines.map(line => line.key)).toEqual(['output', 'code', 'phase', 'http-status']);
        storage.getState().applySessions([{ ...createSessionFixture({ id: 's1' }), latestTurnStatus: 'failed', lastRuntimeIssue: issue }]);
        expect(storage.getState().sessions.s1?.lastRuntimeIssue).toEqual(issue);
        expect(describeSessionLastTurnFailure(storage.getState().sessions.s1?.lastRuntimeIssue)).toContain(billing);
    });
});
