import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import {
    ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1,
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';

import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('@/sync/ops/actions/defaultActionExecutor');
const { useAccountSignIns } = await import('./useAccountSignIns');

const ACCOUNT_ID = 'account-sign-ins-owner';
const LIST_PATH = `${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}?includeUpgradeBlockers=1`;

describe('useAccountSignIns Home account-change filtering', () => {
    beforeEach(async () => {
        standardCleanup();
        await harness.reset();
    });

    afterEach(() => standardCleanup());

    it('issues 0 RPCs on ephemeral usage ticks, composer draft saves, and settings-only wakes while refreshing on real machine/account changes', async () => {
        const serverId = await harness.addHome({
            name: 'Devices Home',
            serverUrl: 'https://account-sign-ins.example',
            accountId: ACCOUNT_ID,
            currentAccount: true,
        });
        let blockerIds: string[] = ['machine-1'];
        harness.answer(serverId, `POST ${LIST_PATH}`, {
            select: () => ({
                body: {
                    signIns: [{
                        id: 'sign-in-1',
                        kind: 'account',
                        method: 'key_challenge',
                        label: 'Browser',
                        createdAt: 1_000,
                        lastSeenAt: 2_000,
                        machineId: null,
                        current: true,
                    }],
                    legacySignIns: 'none',
                    upgradeBlockingMachineIds: blockerIds,
                },
            }),
        });

        const scope = { serverId, accountId: ACCOUNT_ID };
        const hook = await renderHook(() => useAccountSignIns(scope, undefined, true));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().signIns).toHaveLength(1);
                expect(hook.getCurrent().upgradeBlockingMachineIds).toEqual(['machine-1']);
            });
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(1);

            // Ephemeral usage ticks, composer draft saves, settings-only wakes, and non-machine/account domains
            // must NOT trigger account.signIns.list HTTP RPCs.
            await act(async () => {
                applyUsageSocketUpdate({
                    type: 'usage',
                    id: 'session-1',
                    key: 'tokens',
                    tokens: { total: 10 },
                    cost: { total: 0.01 },
                    timestamp: Date.now(),
                }, serverId, ACCOUNT_ID);
                publishHomeAccountChange(serverId, ['session-draft:session-1'], {
                    feedPageConsumed: true,
                    changeKinds: ['account'],
                });
                publishHomeAccountChangeWake(serverId, {
                    t: 'account-settings-changed',
                    settingsVersion: 2,
                }, 'socket');
                publishHomeAccountChange(serverId, ['session-1'], {
                    feedPageConsumed: true,
                    changeKinds: ['session'],
                });
                publishHomeAccountChange(serverId, ['artifact-1'], {
                    feedPageConsumed: true,
                    changeKinds: ['artifact'],
                });
            });
            await flushHookEffects();
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(1);

            // Real machine change refreshes upgrade blockers.
            blockerIds = [];
            await act(async () => {
                publishHomeAccountChange(serverId, ['machine-1'], {
                    feedPageConsumed: true,
                    changeKinds: ['machine'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);
                expect(hook.getCurrent().upgradeBlockingMachineIds).toEqual([]);
            });

            // Real account currentness / governance / team / coarse recovery wakes still refresh.
            const realAccountWakes = [
                () => publishHomeAccountChange(serverId, ['self'], { feedPageConsumed: true, changeKinds: ['account'] }),
                () => publishHomeAccountChange(serverId, [ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1], { feedPageConsumed: true, changeKinds: ['account'] }),
                () => publishHomeAccountChange(serverId, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1], { feedPageConsumed: true, changeKinds: ['account'] }),
                () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { feedPageConsumed: true, changeKinds: ['account'] }),
                () => publishHomeAccountChange(serverId, undefined, { source: 'snapshot' }),
            ];
            for (const [index, trigger] of realAccountWakes.entries()) {
                await act(async () => trigger());
                await waitForHomeGovernance(() => {
                    expect(harness.requestsFor(LIST_PATH)).toHaveLength(3 + index);
                });
            }
        } finally {
            await hook.unmount();
        }
    });
});
