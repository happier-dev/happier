import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import * as eligibilityMod from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useCurrentUiContextLocalCommands } from './CurrentUiContextCommands';

afterEach(standardCleanup);

describe('useCurrentUiContextLocalCommands effect stability (R6c)', () => {
    it('does not re-attach followSignal on parent re-renders with equal inline command arrays and always invokes the latest unbound handler', async () => {
        const followSpy = vi.spyOn(eligibilityMod, 'followSignal');
        const firstHandler = vi.fn(() => true);
        const secondHandler = vi.fn(() => true);
        const thirdHandler = vi.fn(() => true);
        let controls: ReturnType<typeof useCurrentUiContextLocalCommands> | null = null;

        function Harness(props: Readonly<{ count: number; handler: () => boolean }>) {
            controls = useCurrentUiContextLocalCommands([
                { key: 'refresh', title: 'Refresh view', invoke: () => props.handler() },
            ], { unbound: 'local' });
            return null;
        }

        try {
            const tree = (active: boolean, count: number, handler: () => boolean) => (
                <eligibilityMod.PluginSurfaceFocusEligibilityProvider active={active} currentUiContextActive={active}>
                    <Harness count={count} handler={handler} />
                </eligibilityMod.PluginSurfaceFocusEligibilityProvider>
            );

            const screen = await renderScreen(tree(true, 1, firstHandler));
            const callsOnMount = followSpy.mock.calls.length;
            // Register effect + local invoker binding effect each attach once on mount.
            expect(callsOnMount).toBe(2);

            await screen.update(tree(true, 2, secondHandler));
            await screen.update(tree(true, 3, thirdHandler));

            // Fresh inline command arrays with identical descriptors cause 0 extra followSignal re-attachments.
            expect(followSpy).toHaveBeenCalledTimes(callsOnMount);

            // Invoking unbound local command uses the latest handler ref.
            await act(async () => {
                expect(await controls!.invoke('refresh')).toBe(true);
            });
            expect(firstHandler).not.toHaveBeenCalled();
            expect(secondHandler).not.toHaveBeenCalled();
            expect(thirdHandler).toHaveBeenCalledTimes(1);

            // Eligibility withdrawal still detaches and rejects invoke.
            await screen.update(tree(false, 3, thirdHandler));
            await act(async () => {
                expect(await controls!.invoke('refresh')).toBe(false);
            });
            expect(thirdHandler).toHaveBeenCalledTimes(1);
            await screen.unmount();
        } finally {
            followSpy.mockRestore();
        }
    });
});
