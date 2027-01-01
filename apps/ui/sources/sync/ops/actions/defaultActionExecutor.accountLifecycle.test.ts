import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { presentActionApproval } from '@/components/approvals/actionApprovalPresentation';
import { t } from '@/text';
import { createUiAccountErasureReviewReader } from './accountLifecycleActionDeps';

// The review asks the real engine to pass keys on; signed out here, it has none to pass.
await loadSyncSingletonForTests();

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
            return { ok: true as const, result: { status: 'deleted' as const, unconfirmedExternalSteps: [] } };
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
            ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] },
        });
    });

    it('keeps the new acknowledgment off deletion when an older Home review has no store links', async () => {
        const accountLifecycleAction: NonNullable<ActionExecutorDeps['accountLifecycleAction']> = async ({ context }) => {
            expect(context.presentUserConfirmation?.accountErasureStoreCancellationReviewed).toBeUndefined();
            return { ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } };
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
            ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] },
        });
    });

    it('can confirm and delete the Account when the shared Environment list is unavailable', async () => {
        const actionId = 'account.delete';
        const actionArgs = { serverId: 'home-a', accountId: 'alice' };
        const steps: string[] = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readAccountErasureReview: createUiAccountErasureReviewReader({
                ...actionArgs,
                assertCurrent: () => {},
                request: async () => new Response(null, { status: 503 }),
                readArtifactHeaders: async () => [],
            }),
            presentUserActionConfirmation: async ({ preview }) => {
                const shown = presentActionApproval({ kind: 'confirmation', actionId, actionArgs, preview });
                expect(shown.summary).toContain(t('homeGovernance.erasureSharedDetailsUnavailable'));
                steps.push('confirmed');
                return true;
            },
            accountLifecycleAction: async () => {
                steps.push('deleted');
                return { ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } };
            },
        }));
        await expect(executor.execute(actionId, actionArgs, { surface: 'ui', authority: 'present_user',
            actionCaller: { kind: 'host' }, serverId: actionArgs.serverId, expectedAccountId: actionArgs.accountId }))
            .resolves.toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
        expect(steps).toEqual(['confirmed', 'deleted']);
    });

    it('reviews each Team Environment losing this computer or deployment content before confirming deletion', async () => {
        const actionId = 'account.delete';
        const actionArgs = { serverId: 'home-a', accountId: 'alice' };
        const ref = (contentArtifactId: string) => ({ contentArtifactId, contentHeaderVersion: 3, contentBodyVersion: 2 });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readAccountErasureReview: createUiAccountErasureReviewReader({
                ...actionArgs,
                assertCurrent: () => {},
                request: async path => {
                    const query = new URL(path, 'https://home.example.test').searchParams;
                    return Response.json({
                        sharedEnvironments: [],
                        sharedEnvironmentsUnavailable: false,
                        ...(query.get('detail') === 'shared-environments-v1' && query.get('teamComputerLoss') === 'v1' ? {
                            teamEnvironmentsLosingOwnComputer: [
                                { environmentId: 'docs-live', projectName: 'Docs', environmentContent: ref('open-content') },
                                { environmentId: 'store-live', projectName: 'Store', environmentContent: ref('stale-content') },
                                { environmentId: 'private-environment', projectName: '', environmentContent: null },
                            ],
                        } : {}),
                        ...(query.get('teamContentLoss') === 'v1' ? { teamEnvironmentsLosingContent: [
                            { environmentId: 'docs-live', projectName: 'Docs', environmentContent: ref('open-content') },
                            { environmentId: 'store-live', projectName: 'Store', environmentContent: ref('stale-content'), environmentRemoved: true },
                            ...(query.get('teamContentItems') === 'v1' ? [{ artifactId: 'runbook-id', teamName: 'On-call' }] : []),
                        ] } : {}),
                    });
                },
                readArtifactHeaders: async ids => ids.map(id => {
                    const title = id === 'open-content' ? 'Production' : id === 'runbook-id' ? 'Runbook' : 'Stale title';
                    return { status: 'fulfilled', value: { id, rawHeader: { kind: 'deployment-environment.v1', title }, title,
                        isDecrypted: true, headerVersion: id === 'open-content' ? 3 : 2, bodyVersion: 2, seq: 1, createdAt: 0, updatedAt: 0 } };
                }),
            }),
            presentUserActionConfirmation: async ({ preview }) => {
                const shown = presentActionApproval({ kind: 'confirmation', actionId, actionArgs, preview });
                expect(shown.summary).toContain('Docs · Production will lose its connection to your computer.');
                expect(shown.summary).toContain('Docs · Production will lose some deployment content when you delete your account.');
                expect(shown.summary).toContain('Store will be removed from the Team, because nobody else can open its settings. What it runs stays on its computer or platform.');
                expect(shown.summary).not.toContain('Store will lose some deployment content');
                expect(shown.summary).toContain('go back and share access with a member who can manage the Project Source');
                expect(shown.summary).toContain('After this, nobody can open On-call · Runbook. It stays in the Team, locked.');
                expect(shown.summary).toContain('To keep an item, go back and share it with someone in the Team.');
                expect(shown.summary).toContain('Store will lose its connection to your computer.');
                expect(shown.summary).toContain('A Team Environment will lose its connection to your computer.');
                expect(shown.summary).not.toContain('Stale title');
                expect(shown.summary).not.toContain('private-environment');
                return true;
            },
            accountLifecycleAction: async ({ context }) => {
                expect(context.accountErasureConsent?.reviewedTeamArtifactIds).toEqual(['runbook-id']);
                return { ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } };
            },
        }));
        await expect(executor.execute(actionId, actionArgs, { surface: 'ui', authority: 'present_user',
            actionCaller: { kind: 'host' }, serverId: actionArgs.serverId, expectedAccountId: actionArgs.accountId }))
            .resolves.toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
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
