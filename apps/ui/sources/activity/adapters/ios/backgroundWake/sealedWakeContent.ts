import { openLiveActivityContentStateV1 } from '@happier-dev/protocol/activity/live/liveActivityEncryptedContent';
import { LiveActivityRemoteUpdateActivityKeySchema } from '@happier-dev/protocol/activity/live/remoteUpdates';

/** The Account's `account-notice` purpose key for one Home, derived from its stored credentials. */
async function readStoredAccountNoticeKey(serverId: string): Promise<Uint8Array | null> {
    const [{ getServerProfileById }, { TokenStorage }, { resolveAccountScopedCryptoMaterialFromCredentials }, { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveDataKeySelfWrappingKeyV1 }] = await Promise.all([
        import('@/sync/domains/server/serverProfiles'),
        import('@/auth/storage/tokenStorage'),
        import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials'),
        import('@happier-dev/protocol/crypto/keyDerivation'),
    ]);
    const profile = getServerProfileById(serverId);
    const credentials = profile ? await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id }) : null;
    if (!credentials) return null;
    const material = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true);
    try {
        return material.contentRoot ? deriveDataKeySelfWrappingKeyV1(material.contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE) : null;
    } finally {
        material.contentRoot?.fill(0);
        if (material.type === 'legacy') material.secret.fill(0);
        else material.machineKey.fill(0);
    }
}

/**
 * With "Only send encrypted notification content" the wake carries a status-only
 * state plus the full state sealed to the Account. Opens it when possible; on any
 * failure the status-only state is shown.
 */
export async function openSealedLiveActivityWakeContent(
    payload: unknown,
    readAccountNoticeKey: (serverId: string) => Promise<Uint8Array | null> = readStoredAccountNoticeKey,
): Promise<unknown> {
    if (!payload || typeof payload !== 'object' || !('encryptedContentStateV1' in payload)) return payload;
    const { encryptedContentStateV1, ...statusOnly } = payload as Readonly<Record<string, unknown>>;
    const activityKey = LiveActivityRemoteUpdateActivityKeySchema.safeParse(statusOnly.activityKey);
    if (!activityKey.success || typeof statusOnly.requestId !== 'string') return statusOnly;
    let selfWrappingKey: Uint8Array | null = null;
    try {
        selfWrappingKey = await readAccountNoticeKey(activityKey.data.serverId);
        if (!selfWrappingKey) return statusOnly;
        const contentState = await openLiveActivityContentStateV1({
            requestId: statusOnly.requestId, activityKey: activityKey.data, encryptedContentStateV1, selfWrappingKey,
        });
        return contentState ? { ...statusOnly, contentState } : statusOnly;
    } catch {
        return statusOnly;
    } finally {
        selfWrappingKey?.fill(0);
    }
}
