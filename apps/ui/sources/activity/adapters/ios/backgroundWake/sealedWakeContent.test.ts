import { afterEach, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealLiveActivityContentStateV1 } from '@happier-dev/protocol/activity/live/liveActivityEncryptedContent';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';

import { openSealedLiveActivityWakeContent } from './sealedWakeContent';

const serverUrl = 'http://127.0.0.1:3005';
const homes = ['server-a', 'server-b'].map((id, index) => ({
    profile: { id, name: id, serverUrl, canonicalServerUrl: serverUrl, serverIdentityId: `srv_${id.replace('-', '_')}`, createdAt: 1, updatedAt: 1, lastUsedAt: 0 },
    credentials: { token: `token-${id}`, secret: encodeBase64(new Uint8Array(32).fill(index + 1), 'base64url') },
}));

afterEach(async () => {
    for (const { profile } of homes) await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId: profile.id });
});

it('opens a sealed notice with the sign-in of its own Home when two Homes share an address', async () => {
    await seedPersistedHomeProfilesForTests({ profiles: homes.map(({ profile }) => profile), activeServerId: 'server-a' });
    for (const { profile, credentials } of homes) {
        await expect(TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profile.id }, credentials)).resolves.toBe(true);
    }
    for (const { profile, credentials } of homes) {
        const activityKey = { serverId: profile.id, sessionId: 'session-1', activityName: 'HappierFocusLiveActivity' } as const;
        const contentRoot = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true).contentRoot!;
        const encryptedContentStateV1 = await sealLiveActivityContentStateV1({
            request: { requestId: 'wake-1', activityKey }, contentRoot, randomBytes: (length: number) => new Uint8Array(length).fill(7),
            contentState: {
                version: 1, generatedAt: 1, staleAt: 2, sessionId: 'session-1', title: `Notice for ${profile.id}`, subtitle: null,
                previewText: null, statusText: null, attentionState: 'thinking', defaultTarget: 'open-session:session-1',
                sessionTarget: 'open-session:session-1', overflowCount: 0, totalAttentionCount: 1, allowActionButtons: true,
            },
        });
        await expect(openSealedLiveActivityWakeContent({ requestId: 'wake-1', activityKey, encryptedContentStateV1 }))
            .resolves.toMatchObject({ contentState: { title: `Notice for ${profile.id}` } });
    }
});
