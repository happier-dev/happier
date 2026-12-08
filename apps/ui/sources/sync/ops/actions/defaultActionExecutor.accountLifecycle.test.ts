import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';

describe('Account leaving Action admission', () => {
    it('sends recovery rotation to the approving client and preserves its typed outcome', async () => {
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            presentUserActionConfirmation: async () => true,
            clientActionExecute: async ({ input }) => {
                expect(input).toEqual({ serverId: 'home-a', accountId: 'alice' });
                return { ok: true, result: { status: 'rotated' } };
            },
        }));
        await expect(executor.execute(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1,
            { serverId: 'home-a', accountId: 'alice' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: 'home-a', expectedAccountId: 'alice' })).resolves.toEqual({
            ok: true, result: { status: 'rotated' },
        });
    });

    it('delivers focused Home sign-out after the user confirms', async () => {
        let delivered = false;
        // Client delivery is a process boundary; admission and policy remain real.
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            presentUserActionConfirmation: async () => true,
            clientActionExecute: async () => {
                delivered = true;
                return { ok: true, result: { status: 'signed_out' } };
            },
        }));
        const result = await executor.execute('account.signOut' as ActionId,
            { serverId: 'home-a', accountId: 'alice' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: 'home-a', expectedAccountId: 'alice' });
        expect(result).toEqual({ ok: true, result: { status: 'signed_out' } });
        expect(delivered).toBe(true);
    });

    it('carries reviewed store cancellation disclosure into confirmed Account deletion', async () => {
        const accountLifecycleAction: NonNullable<ActionExecutorDeps['accountLifecycleAction']> = async ({ context }) => {
            expect(context.presentUserConfirmation?.accountErasureStoreCancellationReviewed).toBe(true);
            return { ok: true as const, result: { status: 'deleted' as const } };
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            presentUserActionConfirmation: async () => true,
            readAccountErasureReview: async () => ({ sharedEnvironments: [], storeCancellations: [
                { store: 'app_store', url: 'https://apps.apple.com/account/subscriptions' },
            ] }),
            accountLifecycleAction,
        }));
        await expect(executor.execute('account.delete' as ActionId,
            { serverId: 'home-a', accountId: 'alice' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: 'home-a', expectedAccountId: 'alice' })).resolves.toEqual({
            ok: true, result: { status: 'deleted' },
        });
    });

    it('keeps manual provider-revoke guidance in the Account deletion result', async () => {
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            presentUserActionConfirmation: async () => true,
            readAccountErasureReview: async () => ({ sharedEnvironments: [] }),
            accountLifecycleAction: async () => ({ ok: true, result: { status: 'deleted',
                manualRevokeNotice: 'Revoke Happier in your provider settings.' } }),
        }));
        await expect(executor.execute('account.delete' as ActionId,
            { serverId: 'home-a', accountId: 'alice' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: 'home-a', expectedAccountId: 'alice' })).resolves.toEqual({
            ok: true, result: { status: 'deleted', manualRevokeNotice: 'Revoke Happier in your provider settings.' },
        });
    });

    it('keeps the new acknowledgment off deletion when an older Home review has no store links', async () => {
        const accountLifecycleAction: NonNullable<ActionExecutorDeps['accountLifecycleAction']> = async ({ context }) => {
            expect(context.presentUserConfirmation?.accountErasureStoreCancellationReviewed).toBeUndefined();
            return { ok: true, result: { status: 'deleted' } };
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            presentUserActionConfirmation: async () => true,
            readAccountErasureReview: async () => ({ sharedEnvironments: [] }),
            accountLifecycleAction,
        }));
        await expect(executor.execute('account.delete' as ActionId,
            { serverId: 'home-a', accountId: 'alice' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: 'home-a', expectedAccountId: 'alice' })).resolves.toEqual({
            ok: true, result: { status: 'deleted' },
        });
    });

    it.each(['account.credentials.forgetAll', 'account.delete', ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1])(
        'refuses %s before client effects when automation cannot obtain human approval', async id => {
            let delivered = false;
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                clientActionExecute: async () => {
                    delivered = true;
                    return { ok: true, result: { status: 'completed' } };
                },
            }));
            const result = await executor.execute(id as ActionId,
                { serverId: 'home-a', accountId: 'alice',
                    ...(id === 'account.credentials.forgetAll' ? { scope: 'all-credentials' } : {}) },
                { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
                    serverId: 'home-a', expectedAccountId: 'alice', actionRequestId: 'leaving-intent' });
            expect(result).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(delivered).toBe(false);
        },
    );
});
