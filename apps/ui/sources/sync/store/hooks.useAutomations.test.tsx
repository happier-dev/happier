import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';

import { useAutomations, useAutomationDefinitionsById } from '@/sync/domains/state/storage';
import { storage } from '@/sync/domains/state/storageStore';
import type { AutomationDefinition } from '@/sync/domains/automations/automationTypes';

afterEach(() => {
    standardCleanup();
});

/**
 * `updatedAt` is only read while ordering the Automation list. Counting reads
 * distinguishes "derive once per Automation change" from "re-derive on every
 * unrelated store mutation" — the returned array is reference-stable either
 * way, so identity alone cannot tell the two apart.
 */
function buildCountingAutomations(count: number): Readonly<{
    automations: Record<string, AutomationDefinition>;
    readUpdatedAtCount: () => number;
}> {
    let reads = 0;
    const automations: Record<string, AutomationDefinition> = {};
    for (let index = 0; index < count; index += 1) {
        const id = `automation-${index}`;
        automations[id] = Object.defineProperty(
            {
                id,
                name: id,
                enabled: true,
                templateVersion: 1,
                detail: { kind: 'unloaded' },
            } as unknown as AutomationDefinition,
            'updatedAt',
            {
                enumerable: true,
                get() {
                    reads += 1;
                    return count - index;
                },
            },
        );
    }
    return { automations, readUpdatedAtCount: () => reads };
}

describe('useAutomations', () => {
    it('does not revisit requested definition ids for another catalog row, and follows a requested update and removal', async () => {
        const previousState = storage.getState();
        const { automations } = buildCountingAutomations(2);
        let idReads = 0;
        const ids = ['automation-0'];
        Object.defineProperty(ids, '0', { get: () => { idReads++; return 'automation-0'; } });
        try {
            storage.setState({ automations });
            const rendered = await renderHook(() => useAutomationDefinitionsById(ids));
            expect(rendered.getCurrent()['automation-0']).toBe(automations['automation-0']);
            const selected = rendered.getCurrent();
            idReads = 0;
            await act(async () => storage.setState({ automations: { ...automations,
                'automation-1': { ...automations['automation-1']!, name: 'Unrelated update' },
            } }));
            expect(rendered.getCurrent()).toBe(selected);
            expect(idReads).toBe(0);
            const updated = { ...automations['automation-0']!, name: 'Requested update' };
            await act(async () => storage.setState(state => ({ automations: { ...state.automations, [updated.id]: updated } })));
            expect(rendered.getCurrent()['automation-0']).toBe(updated);
            expect(idReads).toBeGreaterThan(0);
            await act(async () => storage.setState({ automations: {} }));
            expect(rendered.getCurrent()).toEqual({});
            await rendered.unmount();
        } finally {
            await act(async () => storage.setState(previousState, true));
        }
    });

    it('does not re-derive the ordered Automation list for an unrelated store mutation', async () => {
        const previousState = storage.getState();
        try {
            const { automations, readUpdatedAtCount } = buildCountingAutomations(64);
            await act(async () => {
                storage.setState({ isDataReady: true, automations });
            });

            const rendered = await renderHook(() => useAutomations());
            expect(rendered.getCurrent()[0]?.id).toBe('automation-0');
            const readsAfterFirstDerivation = readUpdatedAtCount();
            expect(readsAfterFirstDerivation).toBeGreaterThan(0);

            await act(async () => {
                // An unrelated slice moves; the Automation record is untouched.
                storage.setState({ todosLoaded: true });
            });
            await rendered.rerender();

            expect(rendered.getCurrent()[0]?.id).toBe('automation-0');
            expect(readUpdatedAtCount()).toBe(readsAfterFirstDerivation);
            await rendered.unmount();
        } finally {
            await act(async () => {
                storage.setState(previousState, true);
            });
        }
    });
});
