import '@/dev/testkit/harness/syncSingletonLoader';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { HostedVoiceBalanceEntry } from './hostedVoiceBalanceResource';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { invalidateHostedVoiceBalance, refreshHostedVoiceBalance, useHostedVoiceBalance, useHostedVoiceBalanceDemand } =
    await import('./hostedVoiceBalanceResource');

const path = '/v1/voice/balance';
const selectEntry = (entry: HostedVoiceBalanceEntry) => entry;

function balance(remainingSeconds: number): HostedVoiceBalance {
    return {
        remainingSeconds, monthlyIncludedSeconds: 100, packRemainingSeconds: 0,
        resetsAt: '2027-01-01T00:00:00Z', planId: 'plus', canPurchaseTopUp: true, status: 'ready',
    };
}

describe('hosted Voice balance demand', () => {
    const initialStorage = getStorage().getState();
    const initialApplied = getAppliedActiveServerSnapshot();
    const initialAvailable = isAppliedActiveServerRuntimeAvailable();
    let serverId: string;
    const reads = () => homes.requestsFor(path).length;

    async function signInToHome(hostedVoiceEnabled: boolean) {
        serverId = await homes.addHome({
            name: 'Voice Home', serverUrl: 'https://voice.example.test', serverIdentityId: 'srv_voice',
            accountId: 'account-a', credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
            accountEncryptionMode: 'plain', currentAccount: true, hostedVoiceEnabled,
        });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId, accountId: 'account-a' } });
    }

    beforeEach(() => homes.reset());

    afterEach(async () => {
        standardCleanup();
        getStorage().setState(initialStorage, true);
        await homes.reset();
        publishAppliedActiveServerSnapshot(initialApplied, initialAvailable);
    });

    it('does not request balance on disabled Homes across visible consumers, refresh and reopen', async () => {
        await signInToHome(false);
        homes.answer(serverId, path, { status: 404, body: { error: 'not_found' } });
        const first = await renderHook(() => useHostedVoiceBalance(selectEntry));
        const second = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await act(async () => { await refreshHostedVoiceBalance(); });
        expect(first.getCurrent()).toEqual({ status: 'unavailable', data: null });
        expect(second.getCurrent()).toBe(first.getCurrent());
        await first.unmount();
        await second.unmount();
        const reopened = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await act(async () => { await refreshHostedVoiceBalance(); });
        expect(reopened.getCurrent()).toEqual({ status: 'unavailable', data: null });
        expect(reads()).toBe(0);
    });

    it.each(['complete', 'release'] as const)('refreshes a visible balance after hosted %s', async (action) => {
        await signInToHome(true);
        const { settings } = getStorage().getState();
        getStorage().setState({
            settingsScope: { serverId, accountId: 'account-a' },
            settings: { ...settings, voice: acceptHostedVoiceProcessing(settings.voice) },
        });
        homes.answer(serverId, path, { body: balance(50) });
        homes.answer(serverId, 'POST /v1/voice/token', { body: {
            allowed: true, token: 'provider-token', leaseId: 'lease-1', bindingNonce: 'nonce-1',
            expiresAtMs: Date.now() + 12_000, endpointUrl: 'wss://bridge.example.test/v1/realtime', reservedSeconds: 12,
        } });
        homes.answer(serverId, `POST /v1/voice/session/${action}`, { body: { ok: true } });
        const { createBundledHostedConversationService } = await import('@/voice/registry/bundledConversationRuntimeHost');
        const service = createBundledHostedConversationService({ signal: new AbortController().signal, isCurrent: () => true });
        const visible = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await vi.waitFor(() => expect(visible.getCurrent().data?.remainingSeconds).toBe(50));
        expect(reads()).toBe(1);
        await expect(service.start({ sessionId: null })).resolves.toMatchObject({ allowed: true });
        homes.answer(serverId, path, { body: balance(58) });
        await act(async () => {
            if (action === 'complete') await service.complete({ providerConversationId: 'provider-session' });
            else await service.abort();
        });
        await vi.waitFor(() => expect(visible.getCurrent().data?.remainingSeconds).toBe(58));
        expect(reads()).toBe(2);
    });

    it('keeps the last completed call through reopening without waiting on the balance or fetching while hidden', async () => {
        await signInToHome(true);
        const { settings } = getStorage().getState();
        getStorage().setState({
            settingsScope: { serverId, accountId: 'account-a' },
            settings: { ...settings, voice: acceptHostedVoiceProcessing(settings.voice) },
        });
        homes.answer(serverId, 'POST /v1/voice/token', { body: {
            allowed: true, token: 'provider-token', leaseId: 'lease-1', bindingNonce: 'nonce-1',
            expiresAtMs: Date.now() + 12_000, endpointUrl: 'wss://bridge.example.test/v1/realtime', reservedSeconds: 12,
        } });
        const completionPath = 'POST /v1/voice/session/complete';
        const fundingSplit = { monthlySeconds: 4, packSeconds: 3 };
        homes.answer(serverId, completionPath, { body: { ok: true, durationSeconds: 5, fundingSplit } });

        const { createBundledHostedConversationService } = await import('@/voice/registry/bundledConversationRuntimeHost');
        const { useHappierVoiceMinutes } = await import('@/voice/minutes/happierVoiceMinutes');
        const start = () => createBundledHostedConversationService({ signal: new AbortController().signal, isCurrent: () => true });
        const call = start();
        await expect(call.start({ sessionId: null })).resolves.toMatchObject({ allowed: true });
        await call.complete({ providerConversationId: 'provider-session' });
        expect(reads()).toBe(0);

        homes.answer(serverId, path, { body: balance(58) });
        const visible = await renderHook(() => useHappierVoiceMinutes(true));
        await vi.waitFor(() => expect(visible.getCurrent()).not.toBeNull());
        expect(visible.getCurrent()).toMatchObject({ lastCallFundingSplit: fundingSplit });
        expect(reads()).toBe(1);

        const pendingBalance = createDeferred<{ body: HostedVoiceBalance }>();
        homes.answer(serverId, path, { select: () => pendingBalance.promise });
        homes.answer(serverId, completionPath, { body: { ok: true, durationSeconds: 2 } });
        const olderHomeCall = start();
        await expect(olderHomeCall.start({ sessionId: null })).resolves.toMatchObject({ allowed: true });
        await act(async () => { await olderHomeCall.complete({ providerConversationId: 'older-home-session' }); });
        try {
            expect(visible.getCurrent()?.lastCallFundingSplit).toBeUndefined();
        } finally {
            await act(async () => { pendingBalance.resolve({ body: balance(56) }); await pendingBalance.promise; });
        }
        await vi.waitFor(() => expect(visible.getCurrent()).toMatchObject({ remainingSeconds: 56 }));
        expect(reads()).toBe(2);

        await visible.unmount();
        const reopened = await renderHook(() => useHappierVoiceMinutes(true));
        await vi.waitFor(() => expect(reopened.getCurrent()).toMatchObject({ remainingSeconds: 56 }));
        expect(reopened.getCurrent()?.lastCallFundingSplit).toBeUndefined();
    });

    it('does no work while hidden, shares one visible read on an enabled Home, and refreshes only while visible', async () => {
        await signInToHome(true);
        const reply = createDeferred<{ body: HostedVoiceBalance }>();
        homes.answer(serverId, path, { select: () => reply.promise });
        const first = await renderHook((visible: boolean) => useHostedVoiceBalance(selectEntry, visible), { initialProps: false });
        invalidateHostedVoiceBalance();
        await refreshHostedVoiceBalance();
        expect(reads()).toBe(0);

        await first.rerender(true);
        const second = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await vi.waitFor(() => expect(reads()).toBe(1));
        reply.resolve({ body: balance(100) });
        await vi.waitFor(() => expect(second.getCurrent()).toMatchObject({ status: 'ready', data: balance(100) }));
        expect(first.getCurrent()).toBe(second.getCurrent());
        expect(reads()).toBe(1);

        homes.answer(serverId, path, { body: balance(80) });
        await act(async () => { invalidateHostedVoiceBalance(); });
        await vi.waitFor(() => expect(first.getCurrent().data).toEqual(balance(80)));
        homes.answer(serverId, path, { body: balance(95) });
        await act(async () => { await refreshHostedVoiceBalance(); });
        expect(second.getCurrent().data).toEqual(balance(95));
        expect(reads()).toBe(3);

        await first.unmount();
        await second.unmount();
        invalidateHostedVoiceBalance();
        await refreshHostedVoiceBalance();
        expect(reads()).toBe(3);
    });

    it('rereads after a settlement that overlaps an older response', async () => {
        await signInToHome(true);
        const staleReply = createDeferred<{ body: HostedVoiceBalance }>();
        homes.answer(serverId, path, { select: () => staleReply.promise });
        const surface = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await vi.waitFor(() => expect(reads()).toBe(1));
        homes.answer(serverId, path, { body: balance(70) });
        invalidateHostedVoiceBalance();
        const read = refreshHostedVoiceBalance();
        await act(async () => {
            staleReply.resolve({ body: balance(100) });
            await read;
        });
        expect(reads()).toBe(2);
        expect(surface.getCurrent().data).toEqual(balance(70));
    });

    it('shares one balance while the Settings parent remains presented, and reads again after leaving', async () => {
        await signInToHome(true);
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            homes.answer(serverId, path, { body: balance(100) });
            const settings = await renderHook(() => useHostedVoiceBalanceDemand(true));
            const hub = await renderHook(() => useHostedVoiceBalance(selectEntry));
            await vi.waitFor(() => expect(hub.getCurrent().data).toEqual(balance(100)));
            await hub.unmount();

            clock.mockReturnValue(now + 10_000);
            homes.answer(serverId, path, { body: balance(80) });
            const dictation = await renderHook(() => useHostedVoiceBalance(selectEntry));
            await act(async () => {});
            expect(reads()).toBe(1);
            expect(dictation.getCurrent().data).toEqual(balance(100));
            await act(async () => { await refreshHostedVoiceBalance(); });
            expect(dictation.getCurrent().data).toEqual(balance(80));
            expect(reads()).toBe(2);
            await dictation.unmount();
            await settings.unmount();

            homes.answer(serverId, path, { body: balance(60) });
            const reopened = await renderHook(() => useHostedVoiceBalance(selectEntry));
            await vi.waitFor(() => expect(reopened.getCurrent().data).toEqual(balance(60)));
            expect(reads()).toBe(3);
        } finally {
            clock.mockRestore();
        }
    });

    it('defers a hidden settlement read and refreshes when a new surface opens', async () => {
        await signInToHome(true);
        homes.answer(serverId, path, { body: balance(100) });
        const hub = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await vi.waitFor(() => expect(hub.getCurrent().data).toEqual(balance(100)));
        await hub.unmount();

        homes.answer(serverId, path, { body: balance(70) });
        await act(async () => { invalidateHostedVoiceBalance(); });
        expect(reads()).toBe(1);

        const dictation = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await vi.waitFor(() => expect(dictation.getCurrent().data).toEqual(balance(70)));
        expect(reads()).toBe(2);
    });

    it('does not render again for identical balances with pack offers', async () => {
        await signInToHome(true);
        const reply = (remainingSeconds: number) => ({
            ...balance(remainingSeconds),
            packOffers: [{ minutes: 75, amountMinor: 875, currency: 'EUR' }],
        });
        homes.answer(serverId, path, { select: () => ({ body: reply(100) }) });
        let renders = 0;
        const surface = await renderHook(() => {
            renders++;
            return useHostedVoiceBalance(selectEntry);
        });
        await vi.waitFor(() => expect(surface.getCurrent().data).toEqual(reply(100)));
        const offers = surface.getCurrent().data?.packOffers;
        const initialRenders = renders;

        for (let attempt = 0; attempt < 3; attempt++) {
            await act(async () => { await refreshHostedVoiceBalance(); });
        }
        expect(reads()).toBe(4);
        expect.soft(renders - initialRenders).toBe(0);

        const beforeChange = renders;
        homes.answer(serverId, path, { body: reply(80) });
        await act(async () => { await refreshHostedVoiceBalance(); });
        expect(reads()).toBe(5);
        expect(renders - beforeChange).toBe(1);
        expect(surface.getCurrent().data).toEqual(reply(80));
        expect(surface.getCurrent().data?.packOffers).toBe(offers);
    });

    it('loads once for a same-Home Account change and drops the previous Account response', async () => {
        await signInToHome(true);
        const oldReply = createDeferred<{ body: HostedVoiceBalance }>();
        homes.answer(serverId, path, { select: () => oldReply.promise });
        const surface = await renderHook(() => useHostedVoiceBalance(selectEntry));
        await vi.waitFor(() => expect(reads()).toBe(1));
        homes.answer(serverId, path, { body: balance(20) });
        await act(async () => { getStorage().setState({ profileScope: { serverId, accountId: 'account-b' } }); });
        await vi.waitFor(() => expect(surface.getCurrent().data).toEqual(balance(20)));
        await act(async () => { oldReply.resolve({ body: balance(100) }); await oldReply.promise; });
        expect(surface.getCurrent().data).toEqual(balance(20));
        expect(reads()).toBe(2);
    });

    it('fails closed without an Account, on 404, and after going offline', async () => {
        await signInToHome(true);
        getStorage().setState({ profileScope: null });
        homes.answer(serverId, path, { status: 404, body: { error: 'not_found' } });
        const surface = await renderHook(() => useHostedVoiceBalance(selectEntry));
        expect(surface.getCurrent()).toMatchObject({ status: 'unavailable', data: null });
        expect(reads()).toBe(0);
        await act(async () => { getStorage().setState({ profileScope: { serverId, accountId: 'account-a' } }); });
        await vi.waitFor(() => expect(reads()).toBe(1));
        await vi.waitFor(() => expect(surface.getCurrent()).toMatchObject({ status: 'unavailable', data: null }));

        homes.answer(serverId, path, { body: balance(60) });
        await act(async () => { await refreshHostedVoiceBalance(); });
        homes.answer(serverId, path, { dispatchThenFail: true });
        await act(async () => { await refreshHostedVoiceBalance(); });
        expect(surface.getCurrent()).toMatchObject({ status: 'error', data: balance(60) });
        expect(reads()).toBe(3);
    });
});
