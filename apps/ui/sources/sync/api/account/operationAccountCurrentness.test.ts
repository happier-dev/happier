import { expect, it } from 'vitest';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { invalidateAccountEncryptionModeCacheForChanges } from './apiAccountEncryptionMode';
import { createOperationAccountIdentitySource } from './operationAccountCurrentness';

it.each([false, true])('settles an admitted write after an Account replay (identity changed: %s)', async changed => {
    const initial = createPlainAccountEncryptionCurrentnessFixture();
    const replayed = changed ? { ...initial, signingKeyFingerprint: 'changed-anchor' } : initial;
    const reads: string[] = [];
    const source = createOperationAccountIdentitySource({
        credentials: { token: 'test-token' }, initial,
        revalidateOnAccountChanges: true,
        request: async path => {
            reads.push(path);
            return Response.json(replayed);
        },
    });
    try {
        invalidateAccountEncryptionModeCacheForChanges([
            { kind: 'account', entityId: 'self', hint: { accountChanged: true, settingsVersion: 1 } },
        ]);
        if (changed) {
            await expect(source.ensureCurrent()).rejects.toMatchObject({ code: 'account_encryption_currentness_changed' });
            expect(source.isCurrent()).toBe(false);
        } else {
            await Promise.all([source.ensureCurrent(), source.ensureCurrent()]);
            expect(source.isCurrent()).toBe(true);
        }
        expect(reads).toEqual(['/v1/account/encryption/currentness']);
    } finally {
        source.dispose();
    }
});
