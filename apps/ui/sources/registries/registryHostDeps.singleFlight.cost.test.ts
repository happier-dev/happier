import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    REGISTRY_FORMAT_ADAPTERS_V1,
    type RegistryActionIdV1,
} from '@happier-dev/protocol/registries';
import type { PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';

import { createDeferred } from '@/dev/testkit';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    createUiRegistryActionExecuteV1,
    invalidateUiRegistrySourcesMemoV1,
} from './registryHostDeps';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

function createAccountStub(serverId: string, accountId: string): LazyActionAccountContext {
    return {
        serverId,
        accountId,
        endpointUrl: `https://${serverId}.test`,
        credentials: { token: `token-${accountId}`, secret: `secret-${accountId}` },
        assertCurrent: () => {},
        assertAccountCurrent: () => {},
        accountLifetime: {
            scope: { serverId, accountId },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        },
    } as unknown as LazyActionAccountContext;
}

const TEST_CATALOG_URL = 'https://catalog.singleflight.test/catalog.json';
const TEST_SOURCE = {
    id: 'custom-singleflight-catalog',
    title: 'Single Flight Catalog',
    format: 'happier-catalog' as const,
    kinds: ['theme' as const],
    url: TEST_CATALOG_URL,
    enabled: true,
    addedAt: 1,
};

function createCatalogPort(onReadCatalog: (signal?: AbortSignal) => Promise<void>): PromptLibraryStackActionPortV1 {
    return {
        serverId: 'srv-singleflight',
        matchesServerId: () => true,
        assertCurrent: () => {},
        readCatalog: async (signal) => {
            signal?.throwIfAborted();
            await onReadCatalog(signal);
            signal?.throwIfAborted();
            return {
                catalog: {
                    status: 'ready',
                    rows: [{
                        revision: 1,
                        record: {
                            key: 'registry-sources',
                            value: { v: 2, sources: [TEST_SOURCE], disabledSourceIds: [] },
                        },
                    }],
                    tombstones: [],
                    diagnostics: [],
                },
                rawSettings: {},
                sourceSettingsVersion: 1,
            };
        },
        writeRecord: async () => {
            throw new Error('unexpected write');
        },
    };
}

describe('registryHostDeps concurrent read single-flight cost contract', () => {
    afterEach(() => {
        resetRuntimeFetch();
        vi.restoreAllMocks();
    });

    it('coalesces concurrent cold registries.sources.list reads and isolates per-caller cancellation', async () => {
        const account = createAccountStub('srv-sources-sf', 'acct-sources-sf');
        const gate = createDeferred<void>();
        let readCatalogCount = 0;
        const port = createCatalogPort(async () => {
            readCatalogCount += 1;
            await gate.promise;
        });

        const execute = createUiRegistryActionExecuteV1(account, port);
        const context = {
            surface: 'ui' as const,
            authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const },
        };
        const abortFirst = new AbortController();

        const p1 = execute({
            actionId: 'registries.sources.list' as RegistryActionIdV1,
            input: {},
            context: { ...context, signal: abortFirst.signal },
        });
        const p2 = execute({
            actionId: 'registries.sources.list' as RegistryActionIdV1,
            input: {},
            context,
        });
        const p3 = execute({
            actionId: 'registries.sources.list' as RegistryActionIdV1,
            input: {},
            context,
        });

        // Allow microtasks to enter the shared flight, then cancel only caller 1.
        await Promise.resolve();
        await Promise.resolve();
        abortFirst.abort();
        await expect(p1).rejects.toThrow();

        gate.resolve();
        const [r2, r3] = await Promise.all([p2, p3]);
        expect(r2).toEqual(r3);
        expect(readCatalogCount).toBe(1);

        invalidateUiRegistrySourcesMemoV1(account, {});
    });

    it('coalesces concurrent cold registries.items.list executions per source while keeping explicit refresh fresh', async () => {
        const account = createAccountStub('srv-items-sf', 'acct-items-sf');
        let readCatalogCount = 0;
        const port = createCatalogPort(async () => {
            readCatalogCount += 1;
        });

        const fetchGate = createDeferred<void>();
        let fetchCount = 0;
        setRuntimeFetch(async (input) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url === TEST_CATALOG_URL) {
                fetchCount += 1;
                await fetchGate.promise;
                return Response.json({
                    v: 1,
                    id: 'singleflight-catalog',
                    title: 'Single Flight Catalog',
                    items: [{
                        kind: 'theme',
                        id: 'solar',
                        title: 'Solar',
                        version: '1.0.0',
                        url: 'https://catalog.singleflight.test/solar.json',
                    }],
                });
            }
            return new Response('', { status: 404 });
        });

        // Observe real adapter list execution without replacing internal behavior.
        const adapterListSpy = vi.spyOn(REGISTRY_FORMAT_ADAPTERS_V1['happier-catalog'], 'list');
        const execute = createUiRegistryActionExecuteV1(account, port);
        const context = {
            surface: 'ui' as const,
            authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const },
        };
        const listInput = { kind: 'theme' as const, sourceIds: [TEST_SOURCE.id] };

        const [p1, p2, p3] = [
            execute({ actionId: 'registries.items.list', input: listInput, context }),
            execute({ actionId: 'registries.items.list', input: listInput, context }),
            execute({ actionId: 'registries.items.list', input: listInput, context }),
        ];

        await Promise.resolve();
        await Promise.resolve();
        fetchGate.resolve();
        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1).toEqual(r2);
        expect(r2).toEqual(r3);
        expect(readCatalogCount).toBe(1);
        expect(fetchCount).toBe(1);
        expect(adapterListSpy).toHaveBeenCalledTimes(1);

        // Explicit refresh must bypass memo/in-flight reuse and fetch fresh data.
        const refreshed = await execute({
            actionId: 'registries.items.list',
            input: { ...listInput, refresh: true },
            context,
        });
        expect(refreshed).toEqual(r1);
        expect(fetchCount).toBe(2);
        expect(adapterListSpy).toHaveBeenCalledTimes(2);
    });
});
