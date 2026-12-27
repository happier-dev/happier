/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const native = await vi.importActual<typeof import('react-native')>('react-native-web');
        const dimensions = () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 });
        return { ...native, useWindowDimensions: dimensions, Dimensions: { get: dimensions, addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) } };
    },
});

const { GlassSurface } = await import('@/components/ui/glass/GlassSurface');
const { PopoverPortalTargetProvider } = await import('@/components/ui/popover/PopoverPortalTargetProvider');
const { AgentInputPopoverColumnContext, AgentInputDocumentPanelContext } = await import('../selection/useAgentInputPopoverLayout');
const { AgentInputContentPopover } = await import('./AgentInputContentPopover');

describe('a content picker inside a floating document composer', () => {
    it('opens the full-width picker below the form when there is more room below', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        // jsdom has no layout engine. These are the relations in the desktop Run now form:
        // the picker is wider than its chip, and the Start hit area extends below the chip.
        const form = new DOMRect(832, 425, 528, 110);
        const chip = new DOMRect(844, 485, 96, 26);
        const start = new DOMRect(1282, 486, 70, 38);
        const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            switch (this.getAttribute('data-testid')) {
                case 'composer': return form;
                case 'roles': return chip;
                case 'start': return start;
                default: return new DOMRect(0, 0, 1440, 0);
            }
        });
        function RunNow() {
            const column = React.useRef<HTMLDivElement>(null);
            const anchorRef = React.useRef<HTMLButtonElement>(null);
            const [open, setOpen] = React.useState(false);
            return <PopoverPortalTargetProvider>
                <GlassSurface surfaceGroup="floating" floatingRole="panel">
                    <AgentInputDocumentPanelContext.Provider value>
                        <AgentInputPopoverColumnContext.Provider value={column}>
                            <div ref={column} data-testid="composer">
                                <textarea aria-label="Request" />
                                <button ref={anchorRef} data-testid="roles" onClick={() => setOpen(true)}>Your roles</button>
                                <button data-testid="start">Start</button>
                                <AgentInputContentPopover open={open} anchorRef={anchorRef} maxHeightCap={560}
                                    testID="picker" scrollEnabled={false} content={<div>Planner</div>} onRequestClose={() => setOpen(false)} />
                            </div>
                        </AgentInputPopoverColumnContext.Provider>
                    </AgentInputDocumentPanelContext.Provider>
                </GlassSurface>
            </PopoverPortalTargetProvider>;
        }

        try {
            await act(async () => root.render(<RunNow />));
            await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="roles"]')!.click());
            await vi.waitFor(() => {
                const picker = document.querySelector<HTMLElement>('[data-testid="picker"]');
                const positioned = picker?.closest<HTMLElement>('[id^="popover-"]');
                expect(positioned).toBeTruthy();
                expect(Number.parseFloat(positioned!.style.top)).toBeGreaterThanOrEqual(start.bottom);
            });
        } finally {
            await act(async () => root.unmount());
            measure.mockRestore();
            container.remove();
        }
    });
});
