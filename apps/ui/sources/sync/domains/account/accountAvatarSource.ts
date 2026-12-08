import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
    ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1,
    ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1,
    AccountAvatarMimeTypeV1Schema,
    type AccountAvatarMimeTypeV1,
    type AccountAvatarSourceV1,
} from '@happier-dev/protocol/account/profile';

export type AccountAvatarSourceResult =
    | Readonly<{ status: 'ok'; source: AccountAvatarSourceV1 }>
    | Readonly<{ status: 'invalid'; reason: 'unsupported_format' | 'too_large' }>;

function normalizeMimeType(raw: string | null | undefined): AccountAvatarMimeTypeV1 | null {
    if (typeof raw !== 'string') return null;
    const candidate = raw.split(';')[0]?.trim().toLowerCase() ?? '';
    const parsed = AccountAvatarMimeTypeV1Schema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
}

/**
 * Turns a picked image into the Account-avatar upload payload, enforcing the
 * protocol's accepted formats and byte ceiling before base64 allocation.
 */
export function createAccountAvatarSource(params: Readonly<{
    bytes: Uint8Array;
    mimeType: string | null | undefined;
}>): AccountAvatarSourceResult {
    const mimeType = normalizeMimeType(params.mimeType);
    if (!mimeType) return { status: 'invalid', reason: 'unsupported_format' };
    if (params.bytes.length === 0) return { status: 'invalid', reason: 'unsupported_format' };
    if (params.bytes.length > ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1) return { status: 'invalid', reason: 'too_large' };

    return {
        status: 'ok',
        source: { mimeType, dataBase64: encodeBase64(params.bytes, 'base64') },
    };
}

export const ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES = ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1;
