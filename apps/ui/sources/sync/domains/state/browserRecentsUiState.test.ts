import { describe, expect, it, vi } from 'vitest';
import { browserRecentsState, rememberOpenedBrowserTarget } from './browserRecentsUiState';
import { createPersistentUiState } from './persistentUiState';
import { getPersistenceStorage, getPersistenceStorageWebKey } from './persistenceStorage';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';

describe('device-local Browser recents', () => {
    it('keeps sibling-tab recents when the first tab opens another target', async () => {
        const tab = Object.assign(new EventTarget(), { localStorage: {} });
        vi.stubGlobal('window', tab);
        vi.stubGlobal('document', {});
        const scope = { serverId: 'recents-tabs-home', accountId: 'alice' };
        const scopeKey = serverAccountScopeKeySuffix(scope);
        const key = `ui-state:browser-recents-v1:${scopeKey}`;
        const first = { kind: 'externalUrl', targetId: 'first', url: 'https://example.com/first' } as const;
        const second = { kind: 'externalUrl', targetId: 'second', url: 'https://example.com/second' } as const;
        const third = { kind: 'externalUrl', targetId: 'third', url: 'https://example.com/third' } as const;
        try {
            rememberOpenedBrowserTarget(scope, first);
            // Give the sibling its own module-local cache over the same backing storage.
            vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: tab.localStorage }));
            vi.resetModules();
            const sibling = await import('./browserRecentsUiState');
            sibling.rememberOpenedBrowserTarget(scope, second);

            vi.stubGlobal('window', tab);
            tab.dispatchEvent(Object.assign(new Event('storage'), {
                key: getPersistenceStorageWebKey(key), storageArea: tab.localStorage,
            }));
            rememberOpenedBrowserTarget(scope, third);

            expect(JSON.parse(getPersistenceStorage().getString(key)!)).toMatchObject([
                { target: third }, { target: second }, { target: first },
            ]);
        } finally {
            browserRecentsState.remove(scopeKey);
        }
    });

    it('restores all targets after reload, deduplicates reopening, and isolates Home/Account history', () => {
        const scope = { serverId: 'recents-persistence-home', accountId: 'alice' };
        const key = serverAccountScopeKeySuffix(scope);
        browserRecentsState.remove(key);
        try {
            for (let i = 0; i < 13; i++) rememberOpenedBrowserTarget(scope,
                { kind: 'externalUrl', targetId: `docs-${i}`, url: `https://example.com/${i}` });
            const updated = { kind: 'externalUrl', targetId: 'docs-0', url: 'https://example.com/updated' } as const;
            rememberOpenedBrowserTarget(scope, updated);
            // A fresh reader consumes persisted bytes, rather than the first owner's memory.
            const restored = createPersistentUiState('browser-recents-v1', value => value);
            expect(restored.read(key)).toEqual(browserRecentsState.read(key));
            expect(browserRecentsState.read(key)).toHaveLength(13);
            expect(browserRecentsState.read(key)?.[0].target).toEqual(updated);
            expect(restored.read(serverAccountScopeKeySuffix({ ...scope, accountId: 'bob' }))).toBeUndefined();
            expect(restored.read(serverAccountScopeKeySuffix({ ...scope, serverId: 'another-home' }))).toBeUndefined();
        } finally { browserRecentsState.remove(key); }
    });
});
