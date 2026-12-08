import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionSearchInventory } from './useSessionSearchInventory';

const ensureMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope', () => ({
    ensureSessionMetadataInventoryForServerAccountScope: (...args: unknown[]) => ensureMock(...args),
}));

vi.mock('@/sync/domains/session/useSessionContentDemand', () => ({
    useSessionContentDemand: () => {},
}));

function createBinding(serverId: string, accountId: string): ServerCredentialAccountScopeBinding {
    return {
        serverId,
        accountId,
        scope: { serverId, accountId },
        revision: 1,
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    } as unknown as ServerCredentialAccountScopeBinding;
}

describe('useSessionSearchInventory', () => {
    beforeEach(() => {
        ensureMock.mockReset();
        storage.setState({ sessionListRowsByServerId: {} });
    });

    afterEach(() => {
        storage.setState({ sessionListRowsByServerId: {} });
    });

    it('reuses already-hydrated session rows without refetching full inventory when discoverHydrated is false, then fetches on false -> true transition', async () => {
        ensureMock.mockResolvedValue(undefined);
        const bindingA = createBinding('home-a', 'account-a');
        storage.setState({
            sessionListRowsByServerId: {
                'home-a': {
                    'session-1': createSessionListRenderableSessionFixture({
                        id: 'session-1',
                        serverId: 'home-a',
                        metadata: { name: 'Hydrated Session', path: '/repo/a' },
                    }),
                },
            },
        });

        const hook = await renderHook(
            (props: { bindings: readonly ServerCredentialAccountScopeBinding[]; discover: boolean; discoverHydrated: boolean }) =>
                useSessionSearchInventory({
                    bindings: props.bindings,
                    discover: props.discover,
                    discoverHydrated: props.discoverHydrated,
                    sourceScoped: false,
                    sessionId: null,
                }),
            { initialProps: { bindings: [], discover: false, discoverHydrated: false } },
        );

        // null/empty -> hydrated bindings with discover=true, discoverHydrated=false: 0 inventory fetches
        await hook.rerender({ bindings: [bindingA], discover: true, discoverHydrated: false });
        await flushHookEffects();
        expect(ensureMock).toHaveBeenCalledTimes(0);
        expect(hook.getCurrent().status).toBe('ready');
        expect(hook.getCurrent().rows['home-a']?.['session-1']?.metadata?.name).toBe('Hydrated Session');

        // Transition discoverHydrated false -> true (e.g. archived/unloaded search): triggers exactly 1 fetch
        await hook.rerender({ bindings: [bindingA], discover: true, discoverHydrated: true });
        await vi.waitFor(() => expect(ensureMock).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));

        await hook.unmount();
    });

    it('fetches immediately for unhydrated Homes even when discoverHydrated is false and does not abort mid-flight when page 1 publishes rows', async () => {
        const held = createDeferred<void>();
        const signals: AbortSignal[] = [];
        ensureMock.mockImplementation(async (params: { signal: AbortSignal }) => {
            signals.push(params.signal);
            await held.promise;
        });
        const bindingB = createBinding('home-b', 'account-b');

        const hook = await renderHook(
            (props: { bindings: readonly ServerCredentialAccountScopeBinding[]; discover: boolean; discoverHydrated: boolean }) =>
                useSessionSearchInventory({
                    bindings: props.bindings,
                    discover: props.discover,
                    discoverHydrated: props.discoverHydrated,
                    sourceScoped: false,
                    sessionId: null,
                }),
            { initialProps: { bindings: [bindingB], discover: true, discoverHydrated: false } },
        );

        await vi.waitFor(() => expect(ensureMock).toHaveBeenCalledTimes(1));
        expect(signals[0]?.aborted).toBe(false);

        // Simulate page 1 publishing rows into the store while page 2/archived is still in flight
        await act(async () => {
            storage.getState().applyServerScopedSessionListRows('home-b', [
                createSessionListRenderableSessionFixture({
                    id: 'page-1-session',
                    serverId: 'home-b',
                    metadata: { name: 'Page 1 Session', path: '/repo/b' },
                }),
            ], { source: 'rowOnly', mode: 'append' });
        });
        await flushHookEffects();
        expect(signals[0]?.aborted).toBe(false);
        expect(ensureMock).toHaveBeenCalledTimes(1);

        held.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        await hook.unmount();
    });
});
