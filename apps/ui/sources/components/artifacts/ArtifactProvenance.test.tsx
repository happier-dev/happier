import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';

import { t } from '@/text';

const hydrateSessionListRows = vi.hoisted(() => vi.fn(async (_addresses: readonly { serverId: string; sessionId: string }[]) => undefined));
vi.mock('@/sync/sync', () => ({ sync: { hydrateSessionListRows } }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { ArtifactProvenanceLabel } from './ArtifactProvenance';

afterEach(() => {
    hydrateSessionListRows.mockClear();
    resetSessionSurfaceVisibilityForTests();
    storage.setState(storage.getInitialState(), true);
});

describe('ArtifactProvenanceLabel', () => {
    it.each(['session', 'execution_run'] as const)('leaves a cold %s source openable and makes only its own Home’s deleted source inert', async kind => {
        storage.getState().activateProfileScope({ serverId: 'home-b', accountId: 'account-b' });
        const wrongHomeWorker = { id: 'worker', metadata: { name: 'Wrong Home’s worker', path: '/wrong', host: 'wrong' } };
        storage.setState({ sessions: { worker: createSessionFixture({ ...wrongHomeWorker, serverId: 'home-b' }) },
            sessionListRowsByServerId: { 'home-b': { worker: createSessionListRenderableSessionFixture(wrongHomeWorker) } } });
        const screen = await renderScreen(<ArtifactProvenanceLabel presentation="chip" fallback="" serverId="home-a" testID="maker"
            provenance={{ ...(kind === 'session' ? { sessionId: 'worker' } : { rootPath: '/repo' }),
                machineId: 'machine', path: 'report.md', sha: 'a'.repeat(64) }}
            returned={{ v: 1, at: 1, by: kind === 'session' ? { kind, id: 'worker' } : { kind, id: 'report-run', sessionId: 'worker' },
                forSessionId: 'lead' }} />);
        expect(screen.findByTestId('maker:open')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Wrong Home’s worker');
        expect(screen.getTextContent()).not.toContain(t('message.sessionReferenceUnavailable'));

        await act(async () => {
            storage.getState().deleteSession('lead', 'home-a');
        });
        expect(screen.findByTestId('maker:open')).not.toBeNull();

        await act(async () => { storage.getState().deleteSession('worker', 'home-a'); });
        expect(screen.findByTestId('maker:open')).toBeNull();
        expect(screen.getTextContent()).toContain(t('message.sessionReferenceUnavailable'));
        expect(storage.getState().sessions.worker?.serverId).toBe('home-b');
        await act(async () => { storage.getState().deleteSession('worker', 'home-b'); });
        expect(screen.findByTestId('maker:open')).toBeNull();
        await screen.unmount();
    });

    it('retires an unloaded source while an offline or archived source still opens', async () => {
        storage.getState().activateProfileScope({ serverId: 'home-a', accountId: 'account-a' });
        storage.setState({ sessionListRowsByServerId: { 'home-a': {
            offline: createSessionListRenderableSessionFixture({ id: 'offline', active: false }),
            archived: createSessionListRenderableSessionFixture({ id: 'archived', active: false, archivedAt: 1 }),
        } } });
        const screen = await renderScreen(<>{['unloaded', 'offline', 'archived'].map(sessionId =>
            <ArtifactProvenanceLabel key={sessionId} presentation="chip" fallback="" serverId="home-a" testID={sessionId}
                provenance={{ sessionId, machineId: 'machine', path: 'report.md', sha: 'a'.repeat(64) }} />
        )}</>);
        expect(screen.findByTestId('unloaded:open')).not.toBeNull();
        await act(async () => { storage.getState().deleteSession('unloaded', 'home-a'); });
        expect(screen.findByTestId('unloaded:open')).toBeNull();
        expect(screen.findByTestId('offline:open')).not.toBeNull();
        expect(screen.findByTestId('archived:open')).not.toBeNull();
        await screen.unmount();
    });

    it('asks for the name of the Session it shows, so a result opened first is not from an "Untitled session"', async () => {
        storage.getState().activateProfileScope({ serverId: 'home-a', accountId: 'account-a' });
        storage.setState({ sessionListRowsByServerId: { 'home-a': {
            source: createSessionListRenderableSessionFixture({ id: 'source', encryptionMode: 'e2ee', encryptedContentAvailability: undefined }),
        } } });
        const screen = await renderScreen(<ArtifactProvenanceLabel presentation="chip" fallback="" serverId="home-a"
            provenance={{ sessionId: 'source', machineId: 'machine', path: 'plan.html', sha: 'a'.repeat(64) }} />);
        expect(hydrateSessionListRows.mock.calls.flatMap(([addresses]) => addresses)).toEqual([
            expect.objectContaining({ sessionId: 'source', serverId: 'home-a' })]);
        await screen.unmount();
    });
});
