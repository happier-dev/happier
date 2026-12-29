import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);

import { ArtifactBodyReadFailure } from './ArtifactBodyReadFailure';
import { ArtifactView } from './ArtifactView';

const home = { id: 'home-a', name: 'home-a', serverUrl: 'https://home-a.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 };
const accountId = 'account-a';
const lifetime: ServerAccountScopeLifetime = { scope: { serverId: home.id, accountId }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
/** The row a changed-items read keeps for a key this App can't open. */
const locked: DecryptedArtifact = { id: 'needs-relink', title: null, header: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    kind: 'other', kindHint: 'markdown', access: 'view', isDecrypted: false, storageMode: 'e2ee', availability: { kind: 'locked', reason: 'decryption_failed' } };

afterEach(async () => {
    await standardCleanup();
    await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
    storage.setState(storage.getInitialState(), true);
    push.mockClear();
});

async function renderLocked(contentRoot: boolean) {
    const credentials: AuthCredentials = { token: createAccountTokenForTests(accountId), encryption: {
        publicKey: Buffer.alloc(32, 4).toString('base64'), machineKey: Buffer.alloc(32, 5).toString('base64'),
        ...(contentRoot ? { contentRoot: Buffer.alloc(32, 7).toString('base64') } : {}),
    } };
    await seedPersistedHomeProfilesForTests({ activeServerId: home.id, profiles: [home] });
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials)).toBe(true);
    return renderScreen(<InjectedAuthProvider credentials={credentials}>
        <ArtifactView artifactId={locked.id} artifact={locked} presentation="page" lifetime={lifetime} />
    </InjectedAuthProvider>);
}

it('leads from the locked Artifact to linking this App again for its Home and Account', async () => {
    const screen = await renderLocked(false);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('status.encryptedRepairNeeded')));
    expect(screen.getTextContent()).not.toContain(t('artifacts.browser.locked.unreadableTitle'));
    await screen.pressByTestIdAsync('artifact:locked-action');
    expect(push).toHaveBeenCalledExactlyOnceWith({ pathname: '/restore/show-qr', params: { serverId: home.id, repairAccountId: accountId } });
});

it('keeps the plain locked state for an Artifact that a fully linked App cannot open', async () => {
    const screen = await renderLocked(true);
    expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.unreadableTitle'));
    expect(screen.findByTestId('artifact:locked-action')).toBeNull();
});

it('offers linking again instead of a retry when the opened Artifact is refused', async () => {
    const onRelink = vi.fn();
    const onRetry = vi.fn();
    const screen = await renderScreen(<ArtifactBodyReadFailure failure={new PairingContentRelinkRequiredError()} onRetry={onRetry} onRelink={onRelink} />);
    expect(screen.getTextContent()).toContain(t('status.encryptedRepairNeeded'));
    await screen.pressByTestIdAsync('artifact:bodyFailed-action');
    expect(onRelink).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
});
