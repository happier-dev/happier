import { describe, expect, it, vi } from 'vitest';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import { openDesktopPetOverlayTrayItem } from './desktopPetOverlayActions';

const externalItem: PetCompanionTrayItem = {
    id: 'external:codex:native-1',
    dismissKey: 'external:codex:native-1',
    sessionId: 'native-1',
    status: 'review',
    priority: 2,
    title: 'External task',
    subtitle: null,
    activityAtMs: 100,
    expiresAtMs: null,
    actions: { open: true, dismiss: true, quickReply: false },
    origin: 'external',
    sourceId: 'codex',
    nativeSessionId: 'native-1',
    runId: 'run-1',
};

describe('desktopPetOverlayActions', () => {
    it('never opens external sessions through managed session.open and forwards them to the external opener', async () => {
        const execute = vi.fn();
        const showMainWindow = vi.fn();
        const openExternal = vi.fn(async () => ({ ok: true as const, result: { opened: 'session' } }));

        const result = await openDesktopPetOverlayTrayItem({
            item: externalItem,
            executor: { execute },
            showMainWindow,
            openExternal,
        });

        expect(result).toEqual({ ok: true, result: { opened: 'session' } });
        expect(execute).not.toHaveBeenCalled();
        expect(showMainWindow).not.toHaveBeenCalled();
        expect(openExternal).toHaveBeenCalledWith(externalItem);
    });

    it('returns a failure without opening the managed session when no external opener is available', async () => {
        const execute = vi.fn();
        const result = await openDesktopPetOverlayTrayItem({
            item: externalItem,
            executor: { execute },
            showMainWindow: vi.fn(),
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'external_open_unavailable' });
        expect(execute).not.toHaveBeenCalled();
    });

    it('keeps managed sessions on the existing session.open plus main-window path', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: null }));
        const showMainWindow = vi.fn(async () => {});
        const result = await openDesktopPetOverlayTrayItem({
            item: { ...externalItem, origin: 'managed', sourceId: undefined },
            executor: { execute },
            showMainWindow,
            openExternal: vi.fn(),
        });
        expect(result).toEqual({ ok: true, result: null });
        expect(execute).toHaveBeenCalledWith('session.open', { sessionId: 'native-1' }, { defaultSessionId: 'native-1' });
        expect(showMainWindow).toHaveBeenCalledWith({ reason: 'tray-action', targetSessionId: 'native-1' });
    });
});
