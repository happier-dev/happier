import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import type { SessionWorkStateSnapshot } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { useSessionWorkStateGoalController } from './useSessionWorkStateGoalController';

afterEach(standardCleanup);

describe('useSessionWorkStateGoalController cost contract', () => {
    it('does zero snapshot item traversals and builds null content while closed across parent re-renders', async () => {
        let itemPropertyReads = 0;
        const rawItems = [
            { id: 'goal:1', kind: 'goal' as const, origin: 'vendor' as const, status: 'active' as const, title: 'Ship perf', updatedAt: 100 },
            ...Array.from({ length: 50 }, (_, index) => ({
                id: `task:${index}`,
                kind: 'task' as const,
                origin: 'vendor' as const,
                status: index % 2 === 0 ? 'pending' as const : 'complete' as const,
                title: `Task ${index}`,
                updatedAt: 50 + index,
            })),
        ];
        const snapshot: SessionWorkStateSnapshot = {
            v: 1,
            backendId: 'codex',
            updatedAt: 100,
            primaryItemId: 'goal:1',
            get items() {
                itemPropertyReads += 1;
                return rawItems;
            },
        };
        const onRequestClose = vi.fn();

        const hook = await renderHook(
            (props: { open: boolean; tick: number }) =>
                useSessionWorkStateGoalController({
                    open: props.open,
                    snapshot,
                    editableGoal: true,
                    onRequestClose,
                }),
            { initialProps: { open: false, tick: 0 } },
        );

        expect(hook.getCurrent().content).toBeNull();
        expect(hook.getCurrent().dirty).toBe(false);

        for (let tick = 1; tick <= 10; tick += 1) {
            await hook.rerender({ open: false, tick });
        }

        // While closed, 11 renders must perform 0 item scans/sorts/omissions
        expect(itemPropertyReads).toBe(0);
        expect(hook.getCurrent().content).toBeNull();

        // Positive control: opening renders full goal + task content
        await hook.rerender({ open: true, tick: 11 });
        expect(hook.getCurrent().content).not.toBeNull();
        expect(itemPropertyReads).toBeGreaterThan(0);

        await hook.unmount();
    });
});
