import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, OTHER_COMPUTER_SIGN_IN_METHOD_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import {
    ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1,
    ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1,
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';

import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, createRootLayoutFeaturesResponse } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { t } from '@/text';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('@/sync/ops/actions/defaultActionExecutor');
const { resetAccountSecurityProjectionStoreForTests } = await import('./accountSecurityProjectionStore');
const { useAccountSignIns } = await import('./useAccountSignIns');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');

async function discoverSignInChangeFeed(serverId: string, enabled: unknown): Promise<void> {
    const snapshot = createRootLayoutFeaturesResponse();
    const body = { ...snapshot, features: { ...snapshot.features, account: { signInsChangeFeed: { enabled } } } };
    harness.answer(serverId, '/v1/features', { body });
    harness.answer(serverId, '/v1/features/authenticated', { body });
    expect((await getServerFeaturesSnapshot({ serverId, force: true })).status).toBe('ready');
}

const ACCOUNT_ID = 'account-sign-ins-owner';
const LIST_PATH = `${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}?includeUpgradeBlockers=1`;

describe('useAccountSignIns Home account-change filtering', () => {
    beforeEach(async () => {
        resetAccountSecurityProjectionStoreForTests();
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
        await discoverSignInChangeFeed(serverId, true);
        let blockerIds: string[] = ['machine-1'];
        let recordedSignInIds = ['sign-in-1'];
        let lastSeenAt = 2_000;
        harness.answer(serverId, `POST ${LIST_PATH}`, {
            select: () => ({
                body: {
                    signIns: recordedSignInIds.map((id) => ({
                        id,
                        kind: 'account',
                        method: 'key_challenge',
                        label: 'Browser',
                        createdAt: 1_000,
                        lastSeenAt,
                        machineId: null,
                        current: id === 'sign-in-1',
                    })),
                    legacySignIns: 'none',
                    upgradeBlockingMachineIds: blockerIds,
                },
            }),
        });

        const scope = { serverId, accountId: ACCOUNT_ID };
        let hook = await renderHook(() => useAccountSignIns(scope));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().signIns).toHaveLength(1);
                expect(hook.getCurrent().upgradeBlockingMachineIds).toEqual(['machine-1']);
            });
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(1);

            // "Last seen" moves without a change the Home publishes, so opening Devices again reads it once.
            await hook.unmount();
            lastSeenAt = 5_000;
            hook = await renderHook(() => useAccountSignIns(scope));
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().signIns?.map(row => [row.id, row.lastSeenAt])).toEqual([['sign-in-1', 5_000]]);
            });
            await flushHookEffects();
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);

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
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);

            // Real machine change refreshes upgrade blockers.
            blockerIds = [];
            await act(async () => {
                publishHomeAccountChange(serverId, ['machine-1'], {
                    feedPageConsumed: true,
                    changeKinds: ['machine'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(LIST_PATH)).toHaveLength(3);
                expect(hook.getCurrent().upgradeBlockingMachineIds).toEqual([]);
            });

            // Real account currentness / governance / team / coarse recovery wakes still refresh.
            recordedSignInIds = ['sign-in-1', 'new-sign-in'];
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
                    expect(harness.requestsFor(LIST_PATH)).toHaveLength(4 + index);
                    expect(hook.getCurrent().signIns?.map(row => row.id)).toEqual(['sign-in-1', 'new-sign-in']);
                });
            }
        } finally {
            await hook.unmount();
        }
    });

    it('updates held Devices rows on committed sign-in changes without reading while closed', async () => {
        const serverId = await harness.addHome({
            name: 'Devices Home', serverUrl: 'https://account-sign-ins-feed.example',
            accountId: ACCOUNT_ID, currentAccount: true,
        });
        await discoverSignInChangeFeed(serverId, true);
        let recordedSignInIds = ['current'];
        harness.answer(serverId, `POST ${LIST_PATH}`, {
            select: () => ({ body: {
                signIns: recordedSignInIds.map(id => ({
                    id, kind: 'account', method: 'key_challenge', label: 'Browser',
                    createdAt: 1_000, lastSeenAt: null, machineId: null, current: id === 'current',
                })),
                legacySignIns: 'none', upgradeBlockingMachineIds: [],
            } }),
        });
        const scope = { serverId, accountId: ACCOUNT_ID };
        let hook = await renderHook(() => useAccountSignIns(scope));
        const ids = () => hook.getCurrent().signIns?.map(row => row.id);
        const deliverSignInsChange = () => publishHomeAccountChange(serverId, [ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1], {
            feedPageConsumed: true, changeKinds: ['account'],
        });
        try {
            await waitForHomeGovernance(() => expect(ids()).toEqual(['current']));
            await hook.unmount();
            hook = await renderHook(() => useAccountSignIns(scope));
            await flushHookEffects();
            expect(ids()).toEqual(['current']);
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);
            await hook.unmount();

            recordedSignInIds = ['current', 'other-browser'];
            await act(async () => { deliverSignInsChange(); });
            await flushHookEffects();
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);

            hook = await renderHook(() => useAccountSignIns(scope));
            await waitForHomeGovernance(() => expect(ids()).toEqual(['current', 'other-browser']));
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(3);

            recordedSignInIds = ['current'];
            await act(async () => { deliverSignInsChange(); });
            await waitForHomeGovernance(() => expect(ids()).toEqual(['current']));
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(4);
        } finally {
            await hook.unmount();
        }
    });

    it('loads upgrade blockers on Devices after Inbox has hydrated membership alone', async () => {
        const serverId = await harness.addHome({
            name: 'Devices Home', serverUrl: 'https://sign-ins-projection-demand.example',
            accountId: ACCOUNT_ID, currentAccount: true,
        });
        await discoverSignInChangeFeed(serverId, true);
        const signIns = [{
            id: 'current', kind: 'account', method: 'key_challenge', label: 'Browser',
            createdAt: 1_000, lastSeenAt: null, machineId: null, current: true,
        }];
        harness.answer(serverId, `POST ${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}`, { body: { signIns, legacySignIns: 'none' } });
        harness.answer(serverId, `POST ${LIST_PATH}`, {
            body: { signIns, legacySignIns: 'none', upgradeBlockingMachineIds: ['legacy-machine'] },
        });

        const scope = { serverId, accountId: ACCOUNT_ID };
        const noticeIds = ['current'];
        const inbox = await renderHook(() => useAccountSignIns(scope, noticeIds, false));
        try {
            await waitForHomeGovernance(() => expect(inbox.getCurrent().signIns?.[0]?.id).toBe('current'));
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
            const devices = await renderHook(() => useAccountSignIns(scope));
            try {
                await waitForHomeGovernance(() => expect(devices.getCurrent().upgradeBlockingMachineIds).toEqual(['legacy-machine']));
                expect(devices.getCurrent().signIns).toBe(inbox.getCurrent().signIns);
                expect(harness.requestsFor(LIST_PATH)).toHaveLength(1);
            } finally {
                await devices.unmount();
            }
        } finally {
            await inbox.unmount();
        }
    });

    it.each([undefined, 'true'])('reads on reopen without a valid sign-in delivery declaration (%s)', async (enabled) => {
        const serverId = await harness.addHome({
            name: 'Older Devices Home', serverUrl: 'https://older-sign-ins.example',
            accountId: ACCOUNT_ID, currentAccount: true,
        });
        if (enabled !== undefined) await discoverSignInChangeFeed(serverId, enabled);
        let ids = ['current'];
        harness.answer(serverId, `POST ${LIST_PATH}`, { select: () => ({ body: {
            signIns: ids.map(id => ({
                id, kind: 'account', method: 'key_challenge', label: 'Browser',
                createdAt: 1_000, lastSeenAt: null, machineId: null, current: id === 'current',
            })),
            legacySignIns: 'none', upgradeBlockingMachineIds: [],
        } }) });
        const scope = { serverId, accountId: ACCOUNT_ID };
        const first = await renderHook(() => useAccountSignIns(scope));
        await waitForHomeGovernance(() => expect(first.getCurrent().signIns?.map(row => row.id)).toEqual(['current']));
        await first.unmount();

        ids = ['current', 'remote'];
        const reopened = await renderHook(() => useAccountSignIns(scope));
        try {
            await waitForHomeGovernance(() => expect(reopened.getCurrent().signIns?.map(row => row.id)).toEqual(['current', 'remote']));
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);
        } finally {
            await reopened.unmount();
        }
    });

    it('keeps a local sign-out when an older list response arrives afterward', async () => {
        const serverId = await harness.addHome({
            name: 'Devices Home', serverUrl: 'https://sign-ins-receipt.example',
            accountId: ACCOUNT_ID, currentAccount: true,
        });
        const lateResponse = createDeferred<void>();
        let holdResponse = false;
        let ids = ['current', 'target'];
        harness.answer(serverId, `POST ${LIST_PATH}`, { select: () => ({
            body: {
                signIns: ids.map(id => ({
                    id, kind: 'account', method: 'key_challenge', label: 'Browser',
                    createdAt: 1_000, lastSeenAt: null, machineId: null, current: id === 'current',
                })),
                legacySignIns: 'none', upgradeBlockingMachineIds: [],
            },
            ...(holdResponse ? { respondAfter: lateResponse.promise } : {}),
        }) });
        harness.answer(serverId, `POST ${ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1}`, { select: () => {
            ids = ['current'];
            return { body: { status: 'signed_out' } };
        } });
        const scope = { serverId, accountId: ACCOUNT_ID };
        const hook = await renderHook(() => useAccountSignIns(scope));
        const rows = () => hook.getCurrent().signIns?.map(row => row.id);
        try {
            await waitForHomeGovernance(() => expect(rows()).toEqual(['current', 'target']));
            holdResponse = true;
            let refresh: Promise<void> | undefined;
            await act(async () => { refresh = hook.getCurrent().refresh(); });
            await waitForHomeGovernance(() => expect(harness.requestsFor(LIST_PATH)).toHaveLength(2));
            await act(async () => { await hook.getCurrent().signOut('target', 'Browser'); });
            expect(rows()).toEqual(['current']);

            await act(async () => { lateResponse.resolve(); await refresh; });
            expect(rows()).toEqual(['current']);
        } finally {
            lateResponse.resolve();
            await hook.unmount();
        }
    });

    it('settles a committed wake whose list response follows the local revoke acknowledgement', async () => {
        const serverId = await harness.addHome({
            name: 'Devices Home', serverUrl: 'https://sign-ins-feed-before-receipt.example',
            accountId: ACCOUNT_ID, currentAccount: true,
        });
        await discoverSignInChangeFeed(serverId, true);
        const listResponse = createDeferred<void>();
        const revokeResponse = createDeferred<void>();
        let listReads = 0;
        let ids = ['current', 'target'];
        harness.answer(serverId, `POST ${LIST_PATH}`, { select: () => ({
            body: {
                signIns: ids.map(id => ({
                    id, kind: 'account', method: 'key_challenge', label: 'Browser',
                    createdAt: 1_000, lastSeenAt: null, machineId: null, current: id === 'current',
                })),
                legacySignIns: 'none', upgradeBlockingMachineIds: [],
            },
            ...(++listReads === 2 ? { respondAfter: listResponse.promise } : {}),
        }) });
        harness.answer(serverId, `POST ${ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1}`, { select: () => {
            ids = ['current', 'added'];
            return { body: { status: 'signed_out' }, respondAfter: revokeResponse.promise };
        } });
        const scope = { serverId, accountId: ACCOUNT_ID };
        const hook = await renderHook(() => useAccountSignIns(scope));
        const rows = () => hook.getCurrent().signIns?.map(row => row.id);
        try {
            await waitForHomeGovernance(() => expect(rows()).toEqual(['current', 'target']));
            let revoke: Promise<void> | undefined;
            await act(async () => { revoke = hook.getCurrent().signOut('target', 'Browser'); });
            await waitForHomeGovernance(() => expect(harness.requestsFor(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1)).toHaveLength(1));
            await act(async () => {
                publishHomeAccountChange(serverId, [ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                    feedPageConsumed: true, changeKinds: ['account'],
                });
            });
            await waitForHomeGovernance(() => expect(harness.requestsFor(LIST_PATH)).toHaveLength(2));

            await act(async () => { revokeResponse.resolve(); await revoke; });
            expect(rows()).not.toContain('target');
            await act(async () => { listResponse.resolve(); });
            await waitForHomeGovernance(() => expect(rows()).toEqual(['current', 'added']));
        } finally {
            listResponse.resolve();
            revokeResponse.resolve();
            await hook.unmount();
        }
    });

    it('says what ends when the sign-in on another person’s computer is signed out', async () => {
        const serverId = await harness.addHome({ name: 'Devices Home', serverUrl: 'https://account-sign-ins-other.example',
            accountId: ACCOUNT_ID, currentAccount: true });
        await discoverSignInChangeFeed(serverId, true);
        const row = { kind: 'terminal', label: null, createdAt: 1_000, lastSeenAt: null, current: false };
        harness.answer(serverId, `POST ${LIST_PATH}`, { body: { legacySignIns: 'none', upgradeBlockingMachineIds: [], signIns: [
            { ...row, id: 'own', method: 'terminal_pairing', machineId: null },
            { ...row, id: 'other', method: OTHER_COMPUTER_SIGN_IN_METHOD_V1, machineId: 'studio' },
        ] } });
        harness.answer(serverId, `POST ${ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1}`, { body: { status: 'signed_out' } });
        const hook = await renderHook(() => useAccountSignIns({ serverId, accountId: ACCOUNT_ID }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().signIns).toHaveLength(2));
            const { Modal } = await import('@/modal');
            const confirm = vi.mocked(Modal.confirm);
            confirm.mockClear();
            await act(async () => { await hook.getCurrent().signOut('other', 'Studio'); });
            await act(async () => { await hook.getCurrent().signOut('own', 'Laptop'); });
            expect(confirm.mock.calls.map(call => call[1])).toEqual([
                t('settingsAccount.deviceSignIns.otherComputerConsequence'), t('settingsAccount.deviceSignIns.consequence')]);
        } finally { await hook.unmount(); }
    });
});
