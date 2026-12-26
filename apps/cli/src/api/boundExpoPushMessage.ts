import { PUSH_NOTIFICATION_CATEGORY_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import type { ExpoPushMessage } from 'expo-server-sdk';

// Expo documents a 4096-byte native payload ceiling. This preflight bounds the
// complete outbound Expo JSON, including routing data; Expo's subsequent native
// conversion is service-owned and can still return MessageTooBig.
export const MAX_EXPO_MESSAGE_BYTES = 4096;

/** Exact UTF-8 byte length added when `JSON.stringify` encodes one Unicode code point inside a string. */
function jsonStringCodePointUtf8Bytes(codePoint: number): number {
    if (codePoint === 0x22 || codePoint === 0x5c || codePoint === 0x08 || codePoint === 0x0c || codePoint === 0x0a || codePoint === 0x0d || codePoint === 0x09) {
        return 2;
    }
    if (codePoint < 0x20) return 6;
    if (codePoint < 0x80) return 1;
    if (codePoint < 0x800) return 2;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return 6;
    if (codePoint < 0x10000) return 3;
    return 4;
}

export function boundExpoPushMessage(message: ExpoPushMessage): ExpoPushMessage {
    const byteLength = (value: ExpoPushMessage) => Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (byteLength(message) <= MAX_EXPO_MESSAGE_BYTES) return message;

    const bounded = { ...message };
    // A native choice button requires its complete question mapping. Once the
    // whole message exceeds Expo's ceiling, retain ordinary request review.
    if (bounded.data?.questionAnswerV1 !== undefined) {
        const { questionAnswerV1: _question, ...data } = bounded.data;
        bounded.data = data;
        bounded.categoryId = PUSH_NOTIFICATION_CATEGORY_IDS.userActionRequestV1;
        if (byteLength(bounded) <= MAX_EXPO_MESSAGE_BYTES) return bounded;
    }
    // Preserve identifiers and actions exactly. Shorten only presentation text,
    // retaining the beginning of the body where request formatters put the action.
    for (const field of ['body', 'subtitle', 'title'] as const) {
        const original = bounded[field];
        if (!original) continue;
        bounded[field] = '…';
        const ellipsisBytes = byteLength(bounded);
        if (ellipsisBytes > MAX_EXPO_MESSAGE_BYTES) continue;

        const remainingBytes = MAX_EXPO_MESSAGE_BYTES - ellipsisBytes;
        let usedBytes = 0;
        let fitEnd = 0;
        let offset = 0;
        while (offset < original.length) {
            const codePoint = original.codePointAt(offset)!;
            const charBytes = jsonStringCodePointUtf8Bytes(codePoint);
            if (usedBytes + charBytes > remainingBytes) break;
            usedBytes += charBytes;
            offset += codePoint > 0xffff ? 2 : 1;
            fitEnd = offset;
        }
        bounded[field] = original.slice(0, fitEnd) + '…';
        return bounded;
    }

    throw new Error('Expo notification routing metadata exceeds the 4096-byte outbound payload budget');
}
