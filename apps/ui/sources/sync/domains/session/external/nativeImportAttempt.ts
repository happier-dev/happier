import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';

import { randomUUID } from '@/platform/randomUUID';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';

const NativeImportAttemptSchema = z.strictObject({
    idempotencyKey: z.uuid(),
    needsReconciliation: z.boolean(),
});

export function openNativeImportAttempt(scope: ServerAccountScope, source: string, target: string) {
    // Persist only the pending attempt. Hash the selector to keep native source IDs out of storage keys.
    const fingerprint = bytesToHex(sha256(utf8ToBytes(serverAccountScopedResourceKey(scope, source, target))));
    const key = `external-native-import-attempt-v1:${fingerprint}`;
    const storage = getPersistenceStorage();
    const previous = storage.getString(key);
    const attempt = previous === undefined ? null : NativeImportAttemptSchema.parse(JSON.parse(previous));

    return {
        requiresConfirmation: attempt?.needsReconciliation === true,
        start() {
            // Another view of this source may have progressed the attempt while confirmation was open.
            if (storage.getString(key) !== previous) return null;
            if (attempt && !attempt.needsReconciliation) return attempt.idempotencyKey;
            const idempotencyKey = randomUUID();
            storage.set(key, JSON.stringify({ idempotencyKey, needsReconciliation: false }));
            return idempotencyKey;
        },
        receive(idempotencyKey: string, outcome: 'finished' | 'reconciliation_required') {
            try {
                const stored = storage.getString(key);
                if (stored === undefined || NativeImportAttemptSchema.parse(JSON.parse(stored)).idempotencyKey !== idempotencyKey) return;
                if (outcome === 'finished') {
                    storage.delete(key);
                } else {
                    storage.set(key, JSON.stringify({ idempotencyKey, needsReconciliation: true }));
                }
            } catch {
                // Storage failure leaves the old key available for conservative replay.
                captureExceptionIfEnabled(new Error('Could not update the native Import attempt'), {
                    tags: { operation: 'external_native_import_attempt_update' },
                });
            }
        },
    };
}
