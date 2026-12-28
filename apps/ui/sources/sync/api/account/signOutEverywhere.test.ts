import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { signOutEverywhere } from './signOutEverywhere';

installApprovalCommonModuleMocks();
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

const path = '/v1/auth/sessions/sign-out-everywhere';
const urlA = 'https://sign-out-a.test';
const urlB = 'https://sign-out-b.test';
const tokenA = createAccountTokenForTests('account-a', { currentAccount: true });
const tokenB = createAccountTokenForTests('account-b', { currentAccount: true });

let homes: ReturnType<typeof createHomeGovernanceHarness>;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let accountContext: LazyActionAccountContext | undefined;

beforeEach(() => {
    homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
});

afterEach(async () => {
    accountContext?.dispose();
    accountContext = undefined;
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

async function addHome(serverUrl: string, accountId: string, token: string, active: boolean) {
    const serverId = await homes.addHome({ name: accountId, serverUrl, accountId, credentials: { token }, active });
    homes.answer(serverId, path, { body: { status: 'signed_out' } });
    return serverId;
}

async function connectToHome(serverUrl: string, accountId: string, token: string, additionalRequestOrigins?: readonly string[]) {
    connection = await restoreServerAccountForTest({
        serverUrl, accountId, credentials: { token }, additionalRequestOrigins, request: homes.request,
    });
    storage.getState().activateProfileScope({
        serverId: resolveServerProfileScopeIdForIdentifier(connection.serverId), accountId,
    });
}

async function captureHomeA() {
    const home = await addHome(urlA, 'account-a', tokenA, true);
    await connectToHome(urlA, 'account-a', tokenA);
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    accountContext = await captureLazyActionAccountContext(home);
    return { home, accountContext };
}

describe('signOutEverywhere', () => {
    it('sends a confirmed Action to its Home while another Home is active', async () => {
        const homeA = await addHome(urlA, 'account-a', tokenA, false);
        const homeB = await addHome(urlB, 'account-b', tokenB, true);
        await connectToHome(urlB, 'account-b', tokenB, [urlA]);
        expect(getActiveServerSnapshot().serverId).toBe(homeB);

        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const result = await createDefaultActionExecutor().executeConfirmed('account.sessions.signOutEverywhere', {}, {
            surface: 'ui', actionCaller: { kind: 'host' }, serverId: homeA, expectedAccountId: 'account-a',
        });

        expect(homes.requestsFor(path).map(request => ({
            serverId: request.serverId,
            method: request.method,
            account: request.token === tokenA ? 'account-a' : request.token === tokenB ? 'account-b' : null,
        }))).toEqual([{ serverId: homeA, method: 'POST', account: 'account-a' }]);
        expect(result).toEqual({ ok: true, result: { status: 'signed_out' } });
        await expect(TokenStorage.getCredentialsForServerUrl(urlB, { serverId: homeB })).resolves.toEqual({ token: tokenB });
    });

    it('does not send a request after the captured Account changes', async () => {
        const { home, accountContext } = await captureHomeA();
        await homes.switchAccount(home, 'replacement-account', { currentAccount: true });

        await expect(signOutEverywhere({}, { accountContext })).rejects.toThrow('account_sessions_sign_out_unavailable');
        expect(homes.requestsFor(path)).toHaveLength(0);
    });

    it('drops the reply if the captured Account changes while the request is in flight', async () => {
        const { home, accountContext } = await captureHomeA();
        let requestSignal: AbortSignal | null | undefined;
        homes.answer(home, path, {
            select: async (_input, request) => {
                requestSignal = request.signal;
                await homes.switchAccount(home, 'replacement-account', { currentAccount: true });
                return { body: { status: 'signed_out' } };
            },
        });

        await expect(signOutEverywhere({}, { accountContext })).rejects.toThrow('outcome_unknown');
        expect(homes.requestsFor(path)).toHaveLength(1);
        expect(requestSignal?.aborted).toBe(true);
    });

    it('does not send a request after host cancellation', async () => {
        const { accountContext } = await captureHomeA();
        const controller = new AbortController();
        controller.abort();

        await expect(signOutEverywhere({}, { accountContext, signal: controller.signal }))
            .rejects.toThrow('account_sessions_sign_out_unavailable');
        expect(homes.requestsFor(path)).toHaveLength(0);
    });

    it('keeps the unavailable result when the Home declines the request', async () => {
        const { home, accountContext } = await captureHomeA();
        homes.answer(home, path, { status: 401 });

        await expect(signOutEverywhere({}, { accountContext })).rejects.toMatchObject({
            code: 'account_sessions_sign_out_unavailable',
        });
        expect(homes.requestsFor(path)).toHaveLength(1);
    });

    it('reports an unknown outcome to the Action caller when the reply is lost', async () => {
        const { home } = await captureHomeA();
        homes.answer(home, path, { dispatchThenFail: true });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');

        const result = await createDefaultActionExecutor().executeConfirmed('account.sessions.signOutEverywhere', {}, {
            surface: 'ui', actionCaller: { kind: 'host' }, serverId: home, expectedAccountId: 'account-a',
        });

        expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        expect(homes.requestsFor(path)).toHaveLength(1);
    });
});
