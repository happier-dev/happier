import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listenSpy = vi.hoisted(() => vi.fn());
const invokeSpy = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/event', () => ({
    listen: (...args: unknown[]) => listenSpy(...args),
}));
vi.mock('@tauri-apps/api/core', () => ({
    invoke: (...args: unknown[]) => invokeSpy(...args),
}));

const resolveBootCredentialsSpy = vi.hoisted(() => vi.fn());
vi.mock('@/boot/resolveBootCredentials', () => ({
    resolveBootCredentials: (...args: unknown[]) => resolveBootCredentialsSpy(...args),
}));
import { listenDesktopHostEvent, resetDesktopHostCacheForTests } from '@/utils/platform/desktopHost';
import { consumeDesktopAppWindowBootRecord, resolveDesktopAppWindowBootCredentials } from '@/desktop/window/appWindowBoot';
import { createWorkspaceLayoutStore } from '@/components/appShell/workspace/workspaceLayoutStore';
import {
    getPersistenceStorage,
    clearPersistenceStorage,
} from '@/sync/domains/state/persistenceStorage';

function makeValidLayout(tabCount: number, prefix: string) {
    const tabs: Record<string, unknown> = {};
    const tabIds: string[] = [];
    for (let i = 0; i < tabCount; i += 1) {
        const id = `${prefix}_tab_${i}`;
        tabIds.push(id);
        tabs[id] = { id, kind: 'session', params: { id: `sess_${i}` } };
    }
    return {
        v: 1,
        tabs,
        groups: {
            g1: { id: 'g1', tabIds, activeTabId: tabIds[0] ?? null, mru: tabIds },
        },
        root: { kind: 'group', groupId: 'g1' },
        focusedGroupId: 'g1',
        maximizedGroupId: null,
        fallbackTitlesByTabId: {},
        tabPairs: {},
    };
}

describe('W84 Tauri Desktop Bridge Pass #2 cost contracts', () => {
    const originalInternals = (globalThis as any).__TAURI_INTERNALS__;

    beforeEach(() => {
        listenSpy.mockReset();
        invokeSpy.mockReset();
        resolveBootCredentialsSpy.mockReset();
        consumeDesktopAppWindowBootRecord();
        resetDesktopHostCacheForTests();
        clearPersistenceStorage();
        (globalThis as any).__TAURI_INTERNALS__ = {
            invoke: (...args: unknown[]) => invokeSpy(...args),
            metadata: { currentWindow: { label: 'main' } },
        };
    });

    afterEach(() => {
        if (originalInternals === undefined) {
            delete (globalThis as any).__TAURI_INTERNALS__;
        } else {
            (globalThis as any).__TAURI_INTERNALS__ = originalInternals;
        }
        resetDesktopHostCacheForTests();
        clearPersistenceStorage();
    });

    it('multiplexes concurrent listenDesktopHostEvent callers per (windowLabel, event)', async () => {
        const hostCallbacks = new Map<string, Array<(ev: { payload: unknown }) => void>>();
        const unlistenSpies: ReturnType<typeof vi.fn>[] = [];
        listenSpy.mockImplementation(async (event: string, cb: (ev: { payload: unknown }) => void, opts?: { target?: string }) => {
            const key = `${opts?.target ?? ''}\0${event}`;
            const list = hostCallbacks.get(key) ?? [];
            list.push(cb);
            hostCallbacks.set(key, list);
            const stop = vi.fn(() => {
                const current = hostCallbacks.get(key);
                if (!current) return;
                const idx = current.indexOf(cb);
                if (idx >= 0) current.splice(idx, 1);
            });
            unlistenSpies.push(stop);
            return stop;
        });

        const events = [
            'desktopWindow://action',
            'desktopWindow://action-result',
            'activityOverlay://state',
            'desktop-hosted-artifact-event',
        ];
        const received = new Map<string, number>();
        const unsubs: Array<() => void> = [];

        const pending: Promise<() => void>[] = [];
        for (const ev of events) {
            for (let i = 0; i < 10; i += 1) {
                const subId = `${ev}:${i}`;
                received.set(subId, 0);
                pending.push(listenDesktopHostEvent<{ seq: number }>(ev, () => {
                    received.set(subId, (received.get(subId) ?? 0) + 1);
                }));
            }
        }
        unsubs.push(...(await Promise.all(pending)));

        expect(listenSpy).toHaveBeenCalledTimes(4);

        let nativeDeliveries = 0;
        for (const ev of events) {
            const cbs = hostCallbacks.get(`main\0${ev}`) ?? [];
            for (let seq = 0; seq < 50; seq += 1) {
                for (const cb of [...cbs]) {
                    nativeDeliveries += 1;
                    cb({ payload: { seq } });
                }
            }
        }
        expect(nativeDeliveries).toBe(200);
        for (const count of received.values()) {
            expect(count).toBe(50);
        }

        (globalThis as any).__TAURI_INTERNALS__ = {
            invoke: (...args: unknown[]) => invokeSpy(...args),
            metadata: { currentWindow: { label: 'destination_win_2' } },
        };
        const otherUnsub = await listenDesktopHostEvent('desktopWindow://action', () => {});
        expect(listenSpy).toHaveBeenCalledTimes(5);
        otherUnsub();

        for (const stop of unsubs) stop();
        expect(unlistenSpies).toHaveLength(5);
        for (const spy of unlistenSpies) {
            expect(spy).toHaveBeenCalledTimes(1);
        }
    });

    it('scans persistenceStorage keys at most once across workspaceLayoutStore readAll + readStrict and zero times after set', () => {
        const storage = getPersistenceStorage();
        const seedStore = createWorkspaceLayoutStore();
        const keys: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            const key = JSON.stringify([`srv_${i}`, `acc_${i}`, `win_${i}`]);
            keys.push(key);
            seedStore.set(key, makeValidLayout(20, `l${i}`));
        }
        for (let n = 0; n < 150; n += 1) {
            storage.set(`unrelated:key:${n}`, `value_${n}`);
        }

        const freshStore = createWorkspaceLayoutStore();
        const getAllKeysSpy = vi.spyOn(storage, 'getAllKeys');

        const all = freshStore.readAll();
        expect(Object.keys(all)).toHaveLength(15);
        for (const key of keys) {
            const strict = freshStore.readStrict(key, (v) => v);
            expect(strict).toBeDefined();
        }
        expect(getAllKeysSpy).toHaveBeenCalledTimes(1);

        getAllKeysSpy.mockClear();
        const updated = makeValidLayout(21, 'l0');
        freshStore.set(keys[0]!, updated);
        const afterSet = freshStore.readStrict(keys[0]!, (v) => v) as { tabs: Record<string, unknown> };
        expect(Object.keys(afterSet.tabs)).toHaveLength(21);
        expect(getAllKeysSpy).toHaveBeenCalledTimes(0);

        const externalWriter = createWorkspaceLayoutStore();
        externalWriter.set(keys[0]!, makeValidLayout(22, 'l0'));
        const afterExternal = freshStore.readStrict(keys[0]!, (v) => v) as { tabs: Record<string, unknown> };
        expect(Object.keys(afterExternal.tabs)).toHaveLength(22);
        getAllKeysSpy.mockRestore();
    });

    it('hands off secondary-window boot record once so mount skips a redundant desktop_app_window_read IPC', async () => {
        const record = {
            windowId: 'win-2',
            accountId: 'acc-1',
            homeId: 'srv-1',
            layoutId: 'layout-2',
            selectedAddress: { kind: 'home' as const },
        };
        invokeSpy.mockResolvedValue(record);
        resolveBootCredentialsSpy.mockResolvedValue({ token: 'tok', secret: 'sec' });

        const creds = await resolveDesktopAppWindowBootCredentials('web');
        expect(creds).toEqual({ token: 'tok', secret: 'sec' });
        expect(invokeSpy).toHaveBeenCalledTimes(1);
        expect(invokeSpy).toHaveBeenCalledWith('desktop_app_window_read', undefined);

        const handedOff = consumeDesktopAppWindowBootRecord();
        expect(handedOff).toEqual(record);
        // One-shot consumption: a later remount falls back to reading from native.
        expect(consumeDesktopAppWindowBootRecord()).toBeNull();
    });
});
