import * as React from 'react';
import { SetSessionFollowRequestSchema } from '@happier-dev/protocol/sessions/follow/api';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { act, createSessionListRenderableSessionFixture, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

installSettingsViewCommonModuleMocks({ storage: 'real' });

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { setServerReachabilityNetworkAllowed } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { AccountSessionFollowControl } = await import('./AccountSessionFollowControl');
const initialState = storage.getState();

afterEach(async () => {
    await standardCleanup();
    storage.setState(initialState, true);
    network.resetRequests();
});
afterAll(() => network.dispose());

it('makes the open Follow editor read-only when its Home archives the Session, then restores editing', async () => {
    const home = await network.addHome('https://follow-editor-archive.test', 'follow-account');
    const sessionId = 'followed-session';
    const address = { serverId: home.id, sessionId };
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready',
        features: createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } }) } });
    publishAppliedActiveServerRuntimeAvailability(false);
    setActiveServerId(home.id);
    storage.getState().activateProfileScope({ serverId: home.id, accountId: home.accountId });
    publishAppliedActiveServerSnapshot({ serverId: home.id, serverUrl: home.serverUrl, generation: 1 });
    setServerReachabilityNetworkAllowed(true);

    const row = createSessionListRenderableSessionFixture({ id: sessionId });
    const publishRow = (archivedAt: number | null) => storage.setState({
        sessionListRowsByServerId: { [home.id]: { [sessionId]: { ...row, archivedAt } } },
    });
    let policy: FollowPolicyV1 = { preset: 'important' };
    const follow = () => ({ sessionId, following: true, notificationLevel: 'important', includeInVoice: false, policy });
    network.setHttpResponder(async (url, init) => {
        if (new URL(String(url)).pathname !== `/v2/sessions/${sessionId}/follow`) return null;
        if (init?.method === 'PUT') {
            const edit = SetSessionFollowRequestSchema.parse(JSON.parse(String(init.body)));
            policy = edit.policy ?? policy;
            return Response.json({ changed: true, follow: follow(), voiceInitialSnapshotPending: false });
        }
        return Response.json({ follow: follow(), isSessionOwner: true, capabilities: { manageFollow: true },
            voiceInitialSnapshotPending: false });
    });
    publishRow(null);
    const screen = await renderSettingsView(<AccountSessionFollowControl address={address} archived={false} />);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('session-follow-voice')?.props.disabled).toBe(false));
        await act(async () => { publishRow(123); });
        expect(screen.findByTestId('session-follow-archived')).not.toBeNull();
        expect(screen.findByTestId('session-follow-voice')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-follow-unfollow')?.props.disabled).toBe(false);

        await act(async () => { publishRow(null); });
        expect(screen.findByTestId('session-follow-archived')).toBeNull();
        expect(screen.findByTestId('session-follow-voice')?.props.disabled).toBe(false);
        await act(async () => { screen.findByTestId('session-follow-voice')?.props.onValueChange(true); });
        await vi.waitFor(() => expect(policy).toEqual({ preset: 'important', voice: true }));
    } finally {
        await screen.unmount();
    }
});
