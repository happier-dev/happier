import { describe, expect, it } from 'vitest';
import {
    ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1,
    decodeAccountAvatarSourceV1,
} from '@happier-dev/protocol/account/profile';
import { createAccountAvatarSource } from './accountAvatarSource';

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

describe('createAccountAvatarSource', () => {
    it('encodes valid PNG, JPEG, and WebP selections and normalizes MIME parameters', () => {
        for (const [rawMime, expectedMime] of [
            ['image/png', 'image/png'],
            ['IMAGE/JPEG; charset=binary', 'image/jpeg'],
            ['image/webp', 'image/webp'],
        ] as const) {
            const result = createAccountAvatarSource({ bytes: PNG_BYTES, mimeType: rawMime });
            expect(result.status).toBe('ok');
            if (result.status !== 'ok') continue;
            expect(result.source.mimeType).toBe(expectedMime);
            const decoded = decodeAccountAvatarSourceV1(result.source);
            expect(decoded).toEqual({ status: 'ok', mimeType: expectedMime, bytes: PNG_BYTES });
        }
    });

    it('rejects unsupported MIME types, empty files, and oversized files before encoding', () => {
        expect(createAccountAvatarSource({ bytes: PNG_BYTES, mimeType: 'image/svg+xml' }))
            .toEqual({ status: 'invalid', reason: 'unsupported_format' });
        expect(createAccountAvatarSource({ bytes: PNG_BYTES, mimeType: null }))
            .toEqual({ status: 'invalid', reason: 'unsupported_format' });
        expect(createAccountAvatarSource({ bytes: new Uint8Array(0), mimeType: 'image/png' }))
            .toEqual({ status: 'invalid', reason: 'unsupported_format' });

        const oversized = new Uint8Array(ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1 + 1);
        expect(createAccountAvatarSource({ bytes: oversized, mimeType: 'image/png' }))
            .toEqual({ status: 'invalid', reason: 'too_large' });
    });
});
