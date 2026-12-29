import { afterEach, expect, it } from 'vitest';
import type { SessionOrganizationSnapshot } from '@happier-dev/protocol/sessions/organization/snapshot';

import { createDeferred } from '@/dev/testkit';
import { buildSessionOrganizationOrderScopeKey } from '@/sync/domains/session/organization/keys';
import { getStorage } from '@/sync/domains/state/storageStore';

import { reorderSessionOrganization } from './reorderSessionOrganization';

const serverId = 'reorder-home';
const store = getStorage();

afterEach(() => store.getState().clearSessionOrganizationForServer(serverId));

it('clears only the requested Section order before and after the acknowledgement', async () => {
    const orderEntries = ['emptying', 'second', 'third'].flatMap(scopeKey =>
        ['bottom', 'top'].map((itemKey, index) => ({
            scopeKind: 'folder' as const, scopeKey, itemKind: 'session' as const,
            itemKey, sortKey: String(index),
        })));
    const snapshot: SessionOrganizationSnapshot = {
        schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [],
        tagAssignments: [], orderEntries, labels: [],
    };
    store.getState().applySessionOrganizationSnapshot(serverId, snapshot);
    const readOrder = (scopeKey: string) => store.getState().sessionOrganizationOrderEntriesByScopeKey[
        buildSessionOrganizationOrderScopeKey({ serverId, scopeKind: 'folder', scopeKey })
    ]?.map(entry => entry.itemKey);

    const response = createDeferred<Response>();
    const pending = reorderSessionOrganization({
        credentials: { token: 'test-token', secret: 'test-secret' }, serverId,
        request: { scopeKind: 'folder', scopeKey: 'emptying', entries: [] },
        requestAtEndpoint: () => response.promise,
    });
    try {
        expect(readOrder('emptying') ?? []).toEqual([]);
        expect(readOrder('second')).toEqual(['bottom', 'top']);
        expect(readOrder('third')).toEqual(['bottom', 'top']);
    } finally {
        response.resolve(new Response(JSON.stringify({ orderEntries: [] })));
        await pending;
    }
    expect(readOrder('emptying') ?? []).toEqual([]);
    expect(readOrder('second')).toEqual(['bottom', 'top']);
    expect(readOrder('third')).toEqual(['bottom', 'top']);
    store.getState().applySessionOrganizationSnapshot(serverId,
        { ...snapshot, version: 2, orderEntries: [] },
        { orderScopes: [{ scopeKind: 'folder', scopeKey: 'emptying' }] });
    expect(readOrder('second')).toEqual(['bottom', 'top']);
    expect(readOrder('third')).toEqual(['bottom', 'top']);
});
