import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LazyActionAccountContext } from './actionAccountContext';

const readPromptLibraryCatalogProjectionInContextMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/api/account/apiPromptLibraryCatalog', () => ({
    readPromptLibraryCatalogProjectionInContext: (...args: unknown[]) => readPromptLibraryCatalogProjectionInContextMock(...args),
}));

import { readUiWorkflowRoleSelection } from './workflowActionDeps';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('readUiWorkflowRoleSelection', () => {
    beforeEach(() => {
        readPromptLibraryCatalogProjectionInContextMock.mockReset();
    });

    it('reads role sources and prompt library catalog projection concurrently', async () => {
        const roleSourcesDeferred = createDeferred<{ roles: [] }>();
        const catalogProjectionDeferred = createDeferred<{
            catalog: {
                status: 'ready';
                rows: Array<{ record: { key: 'role-overrides'; value: { v: 1; overrides: [] } }; revision: number }>;
                tombstones: [];
                diagnostics: [];
            };
            rawSettings: Record<string, unknown>;
        }>();

        const started: string[] = [];
        const readRoleSources = vi.fn(() => {
            started.push('roleSources');
            return roleSourcesDeferred.promise;
        });
        readPromptLibraryCatalogProjectionInContextMock.mockImplementation(() => {
            started.push('catalogProjection');
            return catalogProjectionDeferred.promise;
        });

        const assertCurrent = vi.fn();
        const account = { assertCurrent } as unknown as LazyActionAccountContext;
        const controller = new AbortController();

        const pending = readUiWorkflowRoleSelection(
            account,
            ['role-1'],
            controller.signal,
            readRoleSources as never,
        );

        await vi.waitFor(() => {
            expect(started).toEqual(['roleSources', 'catalogProjection']);
        }, { timeout: 250 });

        catalogProjectionDeferred.resolve({
            catalog: {
                status: 'ready',
                rows: [{ record: { key: 'role-overrides', value: { v: 1, overrides: [] } }, revision: 1 }],
                tombstones: [],
                diagnostics: [],
            },
            rawSettings: {},
        });
        roleSourcesDeferred.resolve({ roles: [] });

        await expect(pending).resolves.toEqual({
            roleSourceInventory: { roles: [] },
            settingsOverrides: [],
        });
        expect(assertCurrent).toHaveBeenCalledTimes(1);
    });
});
