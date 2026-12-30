import { describe, expect, it } from 'vitest';

import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { answerStartsSession, canStartSession, nextMessageStartsSession } from './sessionStartAccess';

describe('canStartSession', () => {
    it('lets a person start their own Session, also one that runs on somebody else’s computer', () => {
        expect(canStartSession({ access: createSessionAccessFixture('owner') })).toBe(true);
    });

    it.each(['edit', 'admin'] as const)('leaves a Session shared with this person (%s) for its owner to start', level => {
        expect(canStartSession({ access: createSessionAccessFixture(level) })).toBe(false);
    });

    it('lets a person who may send start a cloud Session on the Home, and nobody who may only read it', () => {
        const runtimePlacement = { kind: 'home' as const };
        expect(canStartSession({ access: createSessionAccessFixture('edit'), runtimePlacement })).toBe(true);
        expect(canStartSession({ access: createSessionAccessFixture('view'), runtimePlacement })).toBe(false);
    });
});

describe('nextMessageStartsSession', () => {
    const session = createSessionFixture({ access: createSessionAccessFixture('owner'), active: false });

    it('is true for the person’s own stopped Session unless their setting only queues messages', () => {
        expect(nextMessageStartsSession(session, 'online_only')).toBe(true);
        expect(nextMessageStartsSession(session, 'when_available')).toBe(true);
        expect(nextMessageStartsSession(session, 'manual')).toBe(false);
    });

    it('is false for an archived Session and for one this person may not start', () => {
        expect(nextMessageStartsSession({ ...session, archivedAt: 1 }, 'online_only')).toBe(false);
        expect(nextMessageStartsSession({ ...session, access: createSessionAccessFixture('view') }, 'online_only')).toBe(false);
    });

    it.each([undefined, 'lead'])('is true for the owner of an explicitly stopped Session and false for a guest (manager: %s)', managerSessionId => {
        const stopped = { ...session, metadata: { ...session.metadata!, sessionExplicitStopV1: {
            v: 1 as const, cause: 'explicit_stop' as const, requestId: 'stop', requestedAtMs: Date.now() - 1_000,
            ...(managerSessionId ? { managerSessionId } : {}) } } };
        expect(nextMessageStartsSession(stopped, 'online_only')).toBe(true);
        expect(nextMessageStartsSession({ ...stopped, access: createSessionAccessFixture('edit'),
            runtimePlacement: { kind: 'home' } }, 'online_only')).toBe(false);
    });

    it('is false while its computer sleeps and messages may not wake it', () => {
        const starts = (wakeState: 'asleep' | null, state: 'asleep' | null) => nextMessageStartsSession(session, 'online_only', true,
            { managedInputRuntime: { nativeReady: state === null, wakeState, state } });
        expect(starts('asleep', 'asleep')).toBe(true);
        expect(starts(null, 'asleep')).toBe(false);
        expect(starts(null, null)).toBe(true);
    });
});

describe('answerStartsSession', () => {
    const lost = createSessionFixture({ access: createSessionAccessFixture('owner'), active: false, latestTurnStatus: 'failed',
        lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 2 } });

    it('is true for the person’s own lost Session, also before its owner view is loaded, as in a list', () => {
        expect(answerStartsSession(lost, 'online_only', true)).toBe(true);
        expect(answerStartsSession({ ...lost, metadataLayoutVersion: 1, ownerMetadataView: undefined }, 'online_only', true)).toBe(true);
    });

    it('is false while the computer is away, when messages only queue, and once a person ended the Session', () => {
        expect(answerStartsSession(lost, 'online_only', false)).toBe(false);
        expect(answerStartsSession(lost, 'manual', true)).toBe(false);
        expect(answerStartsSession({ ...lost, archivedAt: 1 }, 'online_only', true)).toBe(false);
        expect(answerStartsSession({ ...lost, metadata: { ...lost.metadata!, sessionExplicitStopV1: {
            v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 2 } } }, 'online_only', true)).toBe(false);
    });
});
