import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const mocks = vi.hoisted(() => ({
    captureLazyActionAccountContext: vi.fn(),
    fetchAccountEncryptionCurrentness: vi.fn(),
    readBorrowedAccountEncryptionCurrentness: vi.fn(),
    listAutomationDefinitionDetails: vi.fn(),
    updateAutomationDefinition: vi.fn(),
}));

vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
    captureLazyActionAccountContext: (...args: unknown[]) => mocks.captureLazyActionAccountContext(...args),
}));

vi.mock('@/sync/api/account/apiAccountEncryptionMode', () => ({
    fetchAccountEncryptionCurrentness: (...args: unknown[]) => mocks.fetchAccountEncryptionCurrentness(...args),
}));

vi.mock('@/sync/api/automations/apiAutomations', () => ({
    listAutomationDefinitionDetails: (...args: unknown[]) => mocks.listAutomationDefinitionDetails(...args),
    updateAutomationDefinition: (...args: unknown[]) => mocks.updateAutomationDefinition(...args),
}));

const { backfillAutomationManagedTargetsForAccount } = await import('./backfillAutomationManagedTargets');

function createLifetime(serverId: string, accountId: string): ServerAccountScopeLifetime {
    return {
        scope: { serverId, accountId, scopeKey: `${serverId}:${accountId}` } as ServerAccountScopeLifetime['scope'],
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    } as unknown as ServerAccountScopeLifetime;
}

describe('backfillAutomationManagedTargetsForAccount (W7-12)', () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it('uses borrowed account encryption currentness for discovery with 0 fresh currentness GETs when no patch is written', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        const currentness = createPlainAccountEncryptionCurrentnessFixture();
        mocks.readBorrowedAccountEncryptionCurrentness.mockResolvedValue(currentness);
        mocks.fetchAccountEncryptionCurrentness.mockResolvedValue(currentness);
        mocks.captureLazyActionAccountContext.mockResolvedValue({
            serverId: 'home-1',
            accountId: 'acc-1',
            accountLifetime: lifetime,
            credentials: { token: 'tok', encryption: { type: 'legacy', secret: 'c2VjcmV0' } },
            request: vi.fn(),
            assertCurrent: () => {},
            dispose: () => {},
            readBorrowedAccountEncryptionCurrentness: mocks.readBorrowedAccountEncryptionCurrentness,
        });
        mocks.listAutomationDefinitionDetails.mockImplementation(async (_creds: unknown, input: { legacySessionLifecycleSelections?: boolean; managedTargetUnindexed?: boolean; retainedPreviewEnrollments?: boolean }) => {
            if (input.legacySessionLifecycleSelections) {
                return { automations: [], legacySessionLifecycleSelections: [], nextCursor: null };
            }
            if (input.retainedPreviewEnrollments) return { automations: [], nextCursor: null };
            return {
                automations: [
                    {
                        id: 'auto-1',
                        templateVersion: 1,
                        managedTarget: undefined,
                        executionRecipe: {
                            v: 2,
                            // Invalid/unopenable workflow envelope so discovery runs resolveEncryption() and fails before patch().
                            workflow: 'not-a-valid-envelope',
                        },
                    },
                ],
                nextCursor: null,
            };
        });

        const result = await backfillAutomationManagedTargetsForAccount(lifetime);

        expect(result).toEqual({ updated: 0, unresolved: 1 });
        expect(mocks.readBorrowedAccountEncryptionCurrentness).toHaveBeenCalledTimes(1);
        expect(mocks.fetchAccountEncryptionCurrentness).toHaveBeenCalledTimes(0);
        expect(mocks.updateAutomationDefinition).toHaveBeenCalledTimes(0);
    });
});
