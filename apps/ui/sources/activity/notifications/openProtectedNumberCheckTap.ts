import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, openEncryptedPushContentV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import { NumberCheckPushCrossingV1Schema } from '@happier-dev/protocol/push/pushTapRouteDataV1';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';
import { deriveAccountNoticeSelfWrappingKeyFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';

import type { ProtectedNumberCheckTap } from './notificationRouting';

export async function openProtectedNumberCheckTap(
    { check, data }: ProtectedNumberCheckTap,
    serverId: string,
    credentials: AuthCredentials,
): Promise<ReturnType<typeof buildNumberCheckHref> | null> {
    let selfWrappingKey: Uint8Array | null = null;
    try {
        selfWrappingKey = deriveAccountNoticeSelfWrappingKeyFromCredentials(credentials, true);
        if (!selfWrappingKey) return null;
        const content = await openEncryptedPushContentV1({
            sealed: data[ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1], routing: data,
            key: { kind: 'account_notice', selfWrappingKey },
        });
        const crossing = NumberCheckPushCrossingV1Schema.safeParse(content?.data?.crossing).data;
        return crossing === undefined ? null : buildNumberCheckHref({ ...check, serverId, crossing });
    } catch {
        return null;
    } finally {
        selfWrappingKey?.fill(0);
    }
}
