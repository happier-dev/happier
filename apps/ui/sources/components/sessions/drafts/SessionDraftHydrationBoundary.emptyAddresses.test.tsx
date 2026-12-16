import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const prepareSessionDraftSurfaceMock = vi.hoisted(() => vi.fn());
const prepareLocalSessionDraftScopeMock = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/sync/sync', () => ({
    sync: {
        prepareSessionDraftSurface: prepareSessionDraftSurfaceMock,
    },
}));
vi.mock('@/sync/ops/sessionDrafts/sessionDraftRepository', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/ops/sessionDrafts/sessionDraftRepository')>()),
    prepareLocalSessionDraftScope: prepareLocalSessionDraftScopeMock,
}));

const { storage } = await import('@/sync/domains/state/storage');
const { SessionDraftHydrationBoundary } = await import('./SessionDraftHydrationBoundary');
const initialStorage = storage.getState();

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
}

function createLifetime(scope: ServerAccountScope, initialCurrent = true) {
    let current = initialCurrent;
    const lifetime: ServerAccountScopeLifetime = {
        scope,
        isCurrent: () => current,
        onRetire: () => ({ dispose: () => {} }),
    };
    return { lifetime, retire: () => { current = false; } };
}

describe('SessionDraftHydrationBoundary optimistic empty-address admission (S4)', () => {
    beforeEach(() => {
        storage.setState({ ...initialStorage, isSessionDraftsReady: false }, true);
        prepareSessionDraftSurfaceMock.mockReset();
        prepareLocalSessionDraftScopeMock.mockReset();
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(initialStorage, true);
    });

    it('mounts a fresh New Session composer shell on first tick when addresses is empty while warming draft runtime in background', async () => {
        const scope: ServerAccountScope = { serverId: 'srv-1', accountId: 'acct-1' };
        const { lifetime } = createLifetime(scope, true);
        const pendingWarmup = createDeferred<boolean>();
        prepareSessionDraftSurfaceMock.mockReturnValue(pendingWarmup.promise);

        const screen = await renderScreen(
            <SessionDraftHydrationBoundary
                addresses={[]}
                lifetime={lifetime}
                fallback={React.createElement('LoadingShell', { testID: 'new-session-draft-loading' })}
            >
                {React.createElement('NewSessionComposerShell', { testID: 'new-session-composer-shell' })}
            </SessionDraftHydrationBoundary>,
        );

        // Composer shell is mounted immediately before prepareSessionDraftSurface resolves (0 loading flash).
        expect(screen.findByTestId('new-session-composer-shell')).not.toBeNull();
        expect(screen.findByTestId('new-session-draft-loading')).toBeNull();

        // Background repository warmup still fires non-blockingly.
        await vi.waitFor(() => {
            expect(prepareSessionDraftSurfaceMock).toHaveBeenCalledWith(lifetime, []);
        });

        await act(async () => {
            pendingWarmup.resolve(true);
            await pendingWarmup.promise;
        });
        expect(screen.findByTestId('new-session-composer-shell')).not.toBeNull();
        expect(screen.findByTestId('new-session-draft-loading')).toBeNull();
    });

    it('still blocks behind fallback when hydrating an explicit existing draft address so stored text is restored first', async () => {
        const scope: ServerAccountScope = { serverId: 'srv-1', accountId: 'acct-1' };
        const { lifetime } = createLifetime(scope, true);
        const pendingRead = createDeferred<boolean>();
        prepareSessionDraftSurfaceMock.mockReturnValue(pendingRead.promise);

        const address = { kind: 'newSession' as const, draftId: '00000000-0000-4000-8000-000000000101' };
        const screen = await renderScreen(
            <SessionDraftHydrationBoundary
                addresses={[address]}
                lifetime={lifetime}
                fallback={React.createElement('LoadingShell', { testID: 'new-session-draft-loading' })}
            >
                {React.createElement('NewSessionComposerShell', { testID: 'new-session-composer-shell' })}
            </SessionDraftHydrationBoundary>,
        );

        await vi.waitFor(() => {
            expect(prepareSessionDraftSurfaceMock).toHaveBeenCalledWith(lifetime, [address]);
        });
        expect(screen.findByTestId('new-session-composer-shell')).toBeNull();
        expect(screen.findByTestId('new-session-draft-loading')).not.toBeNull();

        await act(async () => {
            pendingRead.resolve(true);
            await pendingRead.promise;
        });
        await vi.waitFor(() => {
            expect(screen.findByTestId('new-session-composer-shell')).not.toBeNull();
        });
        expect(screen.findByTestId('new-session-draft-loading')).toBeNull();
    });

    it('refuses admission when addresses is empty but Account lifetime is retired, and when addresses is omitted before collection ready', async () => {
        const scope: ServerAccountScope = { serverId: 'srv-1', accountId: 'acct-1' };
        const { lifetime: retiredLifetime } = createLifetime(scope, false);
        prepareSessionDraftSurfaceMock.mockResolvedValue(true);

        const retiredScreen = await renderScreen(
            <SessionDraftHydrationBoundary
                addresses={[]}
                lifetime={retiredLifetime}
                fallback={React.createElement('LoadingShell', { testID: 'new-session-draft-loading' })}
            >
                {React.createElement('NewSessionComposerShell', { testID: 'new-session-composer-shell' })}
            </SessionDraftHydrationBoundary>,
        );
        expect(retiredScreen.findByTestId('new-session-composer-shell')).toBeNull();
        expect(retiredScreen.findByTestId('new-session-draft-loading')).not.toBeNull();
        standardCleanup();

        const { lifetime: activeLifetime } = createLifetime(scope, true);
        const collectionScreen = await renderScreen(
            <SessionDraftHydrationBoundary
                lifetime={activeLifetime}
                fallback={React.createElement('LoadingShell', { testID: 'new-session-draft-loading' })}
            >
                {React.createElement('NewSessionComposerShell', { testID: 'new-session-composer-shell' })}
            </SessionDraftHydrationBoundary>,
        );
        expect(collectionScreen.findByTestId('new-session-composer-shell')).toBeNull();
        expect(collectionScreen.findByTestId('new-session-draft-loading')).not.toBeNull();
    });

    it('admits localScope with empty addresses on first tick while warming local storage in background', async () => {
        const scope: ServerAccountScope = { serverId: 'srv-local', accountId: 'acct-local' };
        const pendingLocal = createDeferred<void>();
        prepareLocalSessionDraftScopeMock.mockReturnValue(pendingLocal.promise);

        const screen = await renderScreen(
            <SessionDraftHydrationBoundary
                addresses={[]}
                lifetime={null}
                localScope={scope}
                fallback={React.createElement('LoadingShell', { testID: 'new-session-draft-loading' })}
            >
                {React.createElement('NewSessionComposerShell', { testID: 'new-session-composer-shell' })}
            </SessionDraftHydrationBoundary>,
        );

        expect(screen.findByTestId('new-session-composer-shell')).not.toBeNull();
        expect(screen.findByTestId('new-session-draft-loading')).toBeNull();
        await vi.waitFor(() => {
            expect(prepareLocalSessionDraftScopeMock).toHaveBeenCalledWith(scope);
        });
        await act(async () => {
            pendingLocal.resolve(undefined);
            await pendingLocal.promise;
        });
        expect(screen.findByTestId('new-session-composer-shell')).not.toBeNull();
    });
});
