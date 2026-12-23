import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import * as homeComposerSuggestions from './homeComposerSuggestions';
import { useHomeComposerSuggestions } from './useHomeComposerSuggestions';

const SERVER_ID = 'srv-composer-cost';
const NOW_MS = 1_700_000_000_000;

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: SERVER_ID, serverUrl: 'https://composer.test', generation: 1 }),
}));

vi.mock('@/hooks/server/useAutomationsSupport', () => ({
    useAutomationsSupport: () => ({ enabled: false }),
}));

const initialState = storage.getState();

describe('useHomeComposerSuggestions cost contract', () => {
    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState, true);
        vi.restoreAllMocks();
    });

    it('skips full-inventory derivation on streaming row writes that keep createdAt and metadata unchanged, and recomputes on structural changes', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(NOW_MS);
        const sharedMetadata = {
            ...createSessionFixture().metadata!,
            path: '/work/proj-alpha',
            machineId: 'machine-1',
        };
        const seeded = Array.from({ length: 40 }, (_, index) =>
            createSessionFixture({
                id: `s-${index}`,
                serverId: SERVER_ID,
                createdAt: NOW_MS - 3_600_000,
                updatedAt: NOW_MS - 1_000,
                active: true,
                activeAt: NOW_MS - 1_000,
                seq: 1,
                thinking: false,
                metadata: sharedMetadata,
            }),
        );

        storage.setState({ isDataReady: true, sessionListRowsByServerId: {} });
        storage.getState().applyServerScopedSessionListRows(
            SERVER_ID,
            seeded.map((session) => buildSessionListRenderableFromSession(session)),
            { source: 'ordinary', mode: 'replace' },
        );

        const deriveSpy = vi.spyOn(homeComposerSuggestions, 'deriveHomeComposerSuggestions');
        const hook = await renderHook(() => useHomeComposerSuggestions());
        await flushHookEffects();

        expect(hook.getCurrent().some((item) => item.source === 'sessionHistory')).toBe(true);
        const callsAfterMount = deriveSpy.mock.calls.length;
        expect(callsAfterMount).toBeGreaterThanOrEqual(1);

        // Five streaming updates (thinking, seq, updatedAt, activeAt) with identical createdAt and metadata.
        for (let step = 1; step <= 5; step += 1) {
            const streamingRow = buildSessionListRenderableFromSession({
                ...seeded[0]!,
                seq: 1 + step,
                thinking: step % 2 === 1,
                thinkingAt: NOW_MS + step * 1_000,
                activeAt: NOW_MS + step * 1_000,
                updatedAt: NOW_MS + step * 1_000,
            });
            await act(async () => {
                storage.getState().applyServerScopedSessionListRows(
                    SERVER_ID,
                    [streamingRow],
                    { source: 'ordinary', mode: 'append' },
                );
            });
        }
        expect(deriveSpy.mock.calls.length).toBe(callsAfterMount);

        // Positive control: adding a new session triggers re-derivation and updates sessionCount.
        const added = buildSessionListRenderableFromSession(createSessionFixture({
            id: 's-new',
            serverId: SERVER_ID,
            createdAt: NOW_MS,
            updatedAt: NOW_MS,
            active: true,
            activeAt: NOW_MS,
            seq: 1,
            metadata: sharedMetadata,
        }));
        await act(async () => {
            storage.getState().applyServerScopedSessionListRows(
                SERVER_ID,
                [added],
                { source: 'ordinary', mode: 'append' },
            );
        });
        expect(deriveSpy.mock.calls.length).toBe(callsAfterMount + 1);
        const historySuggestion = hook.getCurrent().find((item) => item.source === 'sessionHistory');
        expect(historySuggestion?.source === 'sessionHistory' ? historySuggestion.sessionCount : 0).toBe(41);
    });
});
