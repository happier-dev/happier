import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';

import { useSessionTerminalAvailability } from './useSessionTerminalAvailability';

const storage = getStorage();
const initialStorageState = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
    resetServerFeaturesClientForTests();
    storage.setState(initialStorageState, true);
});

describe('useSessionTerminalAvailability', () => {
    it.each([
        { localEnabled: true, serverEnabled: true, reason: null },
        { localEnabled: false, serverEnabled: true, reason: 'terminal_disabled_local' },
        { localEnabled: true, serverEnabled: false, reason: 'terminal_disabled_server' },
        { localEnabled: true, serverEnabled: null, reason: 'terminal_disabled_server' },
        { localEnabled: true, serverEnabled: 'unsupported', reason: 'terminal_disabled_unavailable' },
    ] as const)('reports $reason with local setting $localEnabled and server flag $serverEnabled', async ({
        localEnabled,
        serverEnabled,
        reason,
    }) => {
        const server = upsertServerProfile({
            serverUrl: 'https://terminal-session.example',
            name: 'Session server',
            source: 'manual',
        });
        storage.setState({
            sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: server.id }) },
        });
        storage.getState().applyLocalSettings({ embeddedTerminalDockLocation: 'sidebar' });
        storage.getState().applySettingsLocal({ featureToggles: { 'terminal.embeddedPty': localEnabled } });
        const payload = createRootLayoutFeaturesResponse({
            features: { terminal: { embeddedPty: { enabled: serverEnabled === true } } },
        });
        // A successful legacy response can omit the whole terminal feature.
        const reportedPayload = serverEnabled === null
            ? { ...payload, features: { ...payload.features, terminal: undefined } }
            : payload;
        vi.stubGlobal('fetch', vi.fn(async () => serverEnabled === 'unsupported'
            ? new Response(null, { status: 404 })
            : Response.json(reportedPayload)));
        await getServerFeaturesSnapshot({ serverId: server.id, force: true });

        const hook = await renderHook(() => useSessionTerminalAvailability({ sessionId: 'session-1' }));

        expect(hook.getCurrent()).toMatchObject({
            terminalEnabled: reason === null,
            terminalDisabledReason: reason,
            sidebarTabAvailable: reason === null,
        });
    });
});
