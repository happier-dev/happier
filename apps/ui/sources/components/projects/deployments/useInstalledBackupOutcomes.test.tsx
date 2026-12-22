import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    installedBackupOutcomesKvKeyV1,
    type InstalledBackupOutcomesRecordV1,
} from '@happier-dev/protocol/deployments/installedBackupOutcomesV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { InstalledBackupOutcomesPageRead, InstalledBackupOutcomeTarget } from './installedBackupOutcomes';

const mocks = vi.hoisted(() => ({
    captureLazyActionAccountContext: vi.fn(),
    kvBulkGet: vi.fn(),
    openAccountKvJsonRow: vi.fn(),
    subscribeKvPrefixChanges: vi.fn(),
}));

vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
    captureLazyActionAccountContext: (...args: unknown[]) => mocks.captureLazyActionAccountContext(...args),
    withActionAccountRequestSignal: async (_account: unknown, signal: AbortSignal | undefined, fn: (s?: AbortSignal) => Promise<unknown>) =>
        await fn(signal),
}));

vi.mock('@/sync/api/account/apiKv', () => ({
    kvBulkGet: (...args: unknown[]) => mocks.kvBulkGet(...args),
}));

vi.mock('@happier-dev/protocol/crypto/accountKvCipher', () => ({
    openAccountKvJsonRow: (...args: unknown[]) => mocks.openAccountKvJsonRow(...args),
}));

vi.mock('@/sync/ops/account/accountKvJsonTransport', () => ({
    createUiAccountKvCipherForStorageContext: () => ({}),
}));

vi.mock('@/sync/engine/socket/kvUpdateDispatcher', () => ({
    subscribeKvPrefixChanges: (...args: unknown[]) => mocks.subscribeKvPrefixChanges(...args),
}));

import { useInstalledBackupOutcomes } from './useInstalledBackupOutcomes';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function createMockAccount(scope: ServerAccountScope) {
    let current = true;
    const retireListeners = new Set<() => void>();
    return {
        credentials: { token: `token-${scope.accountId}` },
        request: vi.fn(),
        assertCurrent() { if (!current) throw new Error('scope retired'); },
        resolveAccountEncryption: vi.fn(async () => ({ accountMode: 'plain', encryption: null })),
        dispose: vi.fn(),
        accountLifetime: {
            scope,
            isCurrent: () => current,
            onRetire(listener: () => void) {
                retireListeners.add(listener);
                return { dispose: () => { retireListeners.delete(listener); } };
            },
        },
        retire() {
            current = false;
            for (const listener of [...retireListeners]) listener();
        },
    };
}

describe('useInstalledBackupOutcomes scope qualification & retirement', () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it('never returns Account A facts after rerendering with Account B for the same environmentId, and clears on scope retirement', async () => {
        const scopeA: ServerAccountScope = { serverId: 'home-1', accountId: 'account-a' };
        const scopeB: ServerAccountScope = { serverId: 'home-1', accountId: 'account-b' };
        const sharedEnvId = 'env-same';
        const kvKey = installedBackupOutcomesKvKeyV1('home-1', sharedEnvId);

        const accountA = createMockAccount(scopeA);
        const accountB = createMockAccount(scopeB);
        const deferredCaptureB = createDeferred<ReturnType<typeof createMockAccount>>();

        const recordA: InstalledBackupOutcomesRecordV1 = {
            v: 1, serverId: 'home-1', environmentId: sharedEnvId,
            slots: { run: { operationId: 'op-a', completedAt: 100, status: 'succeeded', configRevision: 1 } },
        };
        const recordB: InstalledBackupOutcomesRecordV1 = {
            v: 1, serverId: 'home-1', environmentId: sharedEnvId,
            slots: { run: { operationId: 'op-b', completedAt: 200, status: 'failed', configRevision: 2, code: 'b_failed' } },
        };

        mocks.captureLazyActionAccountContext.mockImplementation(async (_serverId: string, _signal: AbortSignal, _auth: unknown, expectedScope: ServerAccountScope) => {
            if (expectedScope.accountId === 'account-a') return accountA;
            return await deferredCaptureB.promise;
        });
        mocks.kvBulkGet.mockImplementation(async (credentials: { token: string }, keys: readonly string[]) => ({
            values: keys.map(key => ({ key, version: 1, value: credentials.token })),
        }));
        mocks.openAccountKvJsonRow.mockImplementation(async ({ row }: { row: { value: string } }) => ({
            value: row.value === 'token-account-a' ? recordA : recordB,
            version: 1,
        }));
        mocks.subscribeKvPrefixChanges.mockImplementation(() => () => {});

        const renderedPages: InstalledBackupOutcomesPageRead[] = [];
        function Harness(props: Readonly<{ scope: ServerAccountScope; targets: readonly InstalledBackupOutcomeTarget[] }>) {
            const { page } = useInstalledBackupOutcomes(props.scope, true, props.targets);
            renderedPages.push(page);
            return null;
        }

        const targetsA: InstalledBackupOutcomeTarget[] = [
            { serverId: 'home-1', environmentId: sharedEnvId, owner: { kind: 'account', accountId: 'account-a' } },
        ];
        const targetsB: InstalledBackupOutcomeTarget[] = [
            { serverId: 'home-1', environmentId: sharedEnvId, owner: { kind: 'account', accountId: 'account-b' } },
        ];

        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(React.createElement(Harness, { scope: scopeA, targets: targetsA }));
        });
        await vi.waitFor(() => {
            expect(renderedPages.at(-1)?.byEnvironmentId.get(sharedEnvId)).toEqual({ status: 'ready', slots: recordA.slots });
        });

        // Rerender with Account B while B's capture is still pending: MUST NOT leak Account A's facts!
        const beforeSwitchIndex = renderedPages.length;
        await act(async () => {
            tree.update(React.createElement(Harness, { scope: scopeB, targets: targetsB }));
        });
        const pagesAfterSwitch = renderedPages.slice(beforeSwitchIndex);
        expect(pagesAfterSwitch.length).toBeGreaterThan(0);
        for (const page of pagesAfterSwitch) {
            expect(page.byEnvironmentId.get(sharedEnvId)).toEqual({ status: 'loading' });
        }
        expect(JSON.stringify(pagesAfterSwitch.map(p => [...p.byEnvironmentId.entries()]))).not.toContain('op-a');

        // Resolve Account B capture -> settles to Account B's facts.
        await act(async () => {
            deferredCaptureB.resolve(accountB);
        });
        await vi.waitFor(() => {
            expect(renderedPages.at(-1)?.byEnvironmentId.get(sharedEnvId)).toEqual({ status: 'ready', slots: recordB.slots });
        });
        expect(mocks.kvBulkGet).toHaveBeenLastCalledWith(accountB.credentials, [kvKey], expect.anything());

        // Retire Account B scope -> stale Account B facts MUST be cleared immediately.
        await act(async () => {
            accountB.retire();
        });
        expect(renderedPages.at(-1)?.byEnvironmentId.get(sharedEnvId)).not.toEqual({ status: 'ready', slots: recordB.slots });
        expect(renderedPages.at(-1)?.byEnvironmentId.get(sharedEnvId)).toEqual({ status: 'loading' });

        await act(async () => {
            tree.unmount();
        });
    });
});
