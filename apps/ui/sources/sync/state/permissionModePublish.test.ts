import { describe, expect, it } from 'vitest';

import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createOperationAccountIdentitySource } from '@/sync/api/account/operationAccountCurrentness';
import type { Metadata } from '@happier-dev/session-core/state';
import { publishPermissionModeToMetadata } from './permissionModePublish';

function buildMetadata(overrides: Partial<Metadata> = {}): Metadata {
    return {
        path: '/tmp',
        host: 'h',
        ...overrides,
    };
}

describe('publishPermissionModeToMetadata', () => {
    it('publishes permission mode through the UI session-state engine', async () => {
        const updates: Metadata[] = [];

        await publishPermissionModeToMetadata({
            sessionId: 's1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 11,
            updateSessionMetadataWithRetry: async (_sessionId, updater) => {
                updates.push(updater(buildMetadata({ permissionModeUpdatedAt: 10 })));
            },
        });

        expect(updates).toEqual([
            expect.objectContaining({
                permissionMode: 'safe-yolo',
                permissionModeUpdatedAt: 11,
            }),
        ]);
    });

    it('keeps stale permission candidates behind the shared session-state policy', async () => {
        const updates: Metadata[] = [];

        await publishPermissionModeToMetadata({
            sessionId: 's1',
            permissionMode: 'read-only',
            permissionModeUpdatedAt: 10,
            updateSessionMetadataWithRetry: async (_sessionId, updater) => {
                const base = buildMetadata({ permissionMode: 'yolo', permissionModeUpdatedAt: 10 });
                updates.push(updater(base));
            },
        });

        expect(updates).toEqual([
            expect.objectContaining({
                permissionMode: 'yolo',
                permissionModeUpdatedAt: 10,
            }),
        ]);
    });

    it('preserves Account currentness refusal when publishing permission mode', async () => {
        const source = createOperationAccountIdentitySource({ credentials: { token: 'test-token' },
            request: async () => Response.error() });
        source.dispose();
        const publish = publishPermissionModeToMetadata({
            sessionId: 's1', permissionMode: 'safe-yolo', permissionModeUpdatedAt: 11,
            updateSessionMetadataWithRetry: async () => { source.assertCurrent(); },
        });
        const failure = await publish.then(() => undefined, parseActionExecuteFailure);
        expect(failure).toMatchObject({ ok: false, errorCode: 'account_encryption_currentness_changed',
            failureCause: { errorCode: 'account_encryption_currentness_changed' } });
    });

    it('maps UI metadata port failures to session-state publish errors', async () => {
        const cause = Object.assign(new Error('private metadata write detail'), { code: 'conflict' });
        await expect(publishPermissionModeToMetadata({
            sessionId: 's1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 11,
            updateSessionMetadataWithRetry: async () => {
                throw cause;
            },
        })).rejects.toMatchObject({ cause });
    });
});
