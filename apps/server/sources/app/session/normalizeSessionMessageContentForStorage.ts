import {
    HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY,
    HOME_PICTURE_UPLOAD_IDS_META_KEY,
} from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { normalizeSessionStoredMessageContentForStorage } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { warn } from "@/utils/logging/log";

/** PostgreSQL JSONB cannot represent NUL. Normalize before persistence AND idempotency checks. */
export function normalizeSessionMessageContentForStorage(
    content: PrismaJson.SessionMessageContent,
): PrismaJson.SessionMessageContent | null {
    const normalized = normalizeSessionStoredMessageContentForStorage(content);
    if (normalized && normalized !== content) {
        warn({ module: "session-message-content", event: "nul-removed" }, "Removed NUL characters from plaintext message content");
    }
    return normalized;
}

/** Strip picture custody from raw message writes. Only Home input admission can bind an upload. */
export function stripUnboundHomePictureCustody(content: PrismaJson.SessionMessageContent): PrismaJson.SessionMessageContent {
    if (content.t !== 'plain') return content;
    const body = content.v;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('meta' in body)) return content;
    const meta = body.meta;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)
        || !(HOME_PICTURE_UPLOAD_IDS_META_KEY in meta || HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY in meta)) return content;
    const clean = { ...meta } as Record<string, unknown>;
    delete clean[HOME_PICTURE_UPLOAD_IDS_META_KEY];
    delete clean[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY];
    return { t: 'plain', v: { ...body, meta: clean } };
}
