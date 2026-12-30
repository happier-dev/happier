import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { SessionBlockedSurfaceCard } from './SessionBlockedSurfaceCard';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);

const home = { id: 'home-a', name: 'home-a', serverUrl: 'https://home-a.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 };
const accountId = 'account-a';

afterEach(async () => {
    await standardCleanup();
    await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
    storage.setState(storage.getInitialState(), true);
    push.mockClear();
});

async function renderLockedSession(contentRoot: boolean) {
    const credentials: AuthCredentials = { token: createAccountTokenForTests(accountId), encryption: {
        publicKey: Buffer.alloc(32, 4).toString('base64'), machineKey: Buffer.alloc(32, 5).toString('base64'),
        ...(contentRoot ? { contentRoot: Buffer.alloc(32, 7).toString('base64') } : {}),
    } };
    await seedPersistedHomeProfilesForTests({ activeServerId: home.id, profiles: [home] });
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials)).toBe(true);
    const onAction = vi.fn();
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
        <SessionBlockedSurfaceCard state={{ kind: 'content_blocked', availability: 'encrypted_access_needs_repair' }}
            collaborationAvailable serverId={home.id} accountScope={{ serverId: home.id, accountId }} onAction={onAction} />
    </InjectedAuthProvider>);
    return { screen, onAction };
}

it('leads from the locked Session to linking this App again for its Home and Account', async () => {
    const { screen, onAction } = await renderLockedSession(false);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.access.repairRelinkBody')));
    expect(screen.getTextContent()).not.toContain(t('session.access.repairBody'));
    expect(screen.getTextContent()).not.toContain(t('session.access.openAccessAction'));

    await screen.pressByTestIdAsync('session-content-unavailable-action');
    expect(push).toHaveBeenCalledExactlyOnceWith({ pathname: '/restore/show-qr', params: { serverId: home.id, repairAccountId: accountId } });
    expect(onAction).not.toHaveBeenCalled();
});

it('keeps the retry for a Session that a fully linked App cannot open', async () => {
    const { screen, onAction } = await renderLockedSession(true);
    expect(screen.getTextContent()).toContain(t('session.access.repairBody'));
    await screen.pressByTestIdAsync('session-content-unavailable-action');
    expect(onAction).toHaveBeenCalledExactlyOnceWith('retry_session_hydration');
    expect(push).not.toHaveBeenCalled();
});
