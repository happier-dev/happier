import { afterEach, describe, expect, it } from 'vitest';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { readRuntimeIssueMessageMeta } from '../transcript/events/runtimeIssueMessage';
import { resolveTranscriptMessageDisplayText } from '../transcript/messageDisplayText';
import { describeSessionLastTurnFailure, presentSessionRuntimeIssue } from './sessionRuntimeIssuePresentation';

const previous = storage.getState();

describe('a failed turn in the owner\'s app', () => {
    afterEach(() => { storage.setState(previous, true); });

    it('keeps the cause, the account and the raw words a visitor never reads', () => {
        const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1_000,
            agentId: 'codex', agentTurnId: 'turn-1', code: 'claude_billing_error', sanitizedPreview: 'Acme Models refused owner@example.test',
            failureCause: { phase: 'turn', failureReason: 'unknown', httpStatus: 402 } };
        const billing = 'The provider refused this for billing. Add credit there, or choose another model.';
        const meta = { source: 'runtime' as const, runtimeIssueV1: issue };
        expect(readRuntimeIssueMessageMeta(meta)).toBe(issue);
        expect(resolveTranscriptMessageDisplayText({ kind: 'agent-text', id: 'a', localId: null, createdAt: 1, text: 'raw', meta }).text).toBe(billing);
        expect(presentSessionRuntimeIssue(issue).technicalLines.map(line => line.key)).toEqual(['output', 'code', 'phase', 'http-status']);
        storage.getState().applySessions([{ ...createSessionFixture({ id: 's1' }), latestTurnStatus: 'failed', lastRuntimeIssue: issue }]);
        expect(storage.getState().sessions.s1?.lastRuntimeIssue).toEqual(issue);
        expect(describeSessionLastTurnFailure(storage.getState().sessions.s1?.lastRuntimeIssue)).toContain(billing);
    });
});
