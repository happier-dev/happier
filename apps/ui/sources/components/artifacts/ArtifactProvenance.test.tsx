import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';

const hydrateSessionListRows = vi.hoisted(() => vi.fn(async (_addresses: readonly { serverId: string; sessionId: string }[]) => undefined));
vi.mock('@/sync/sync', () => ({ sync: { hydrateSessionListRows } }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { ArtifactProvenanceLabel } from './ArtifactProvenance';

afterEach(() => {
    resetSessionSurfaceVisibilityForTests();
    storage.setState(storage.getInitialState(), true);
});

describe('ArtifactProvenanceLabel', () => {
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
