/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { ModalBoundaryProvider } from '@/modal/context/ModalBoundaryContext';
import { t } from '@/text';

vi.mock('react-native', () => vi.importActual('react-native-web'));

const { EnvironmentVariablesPreviewPanel } = await import('./EnvironmentVariablesPreviewPanel');

it.each([
    { insideModal: false, ancestorReceivesWheel: true },
    { insideModal: true, ancestorReceivesWheel: false },
])('lets the browser scroll the real preview (inside modal: $insideModal)', async ({ insideModal, ancestorReceivesWheel }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const ancestorWheel = vi.fn();

    try {
        await act(async () => root.render(
            <ModalBoundaryProvider inside={insideModal}>
                <div onWheel={ancestorWheel}>
                    <EnvironmentVariablesPreviewPanel
                        environmentVariables={{ SAMPLE_WORD: 'sample value' }}
                        machineId={null}
                        onClose={() => {}}
                    />
                </div>
            </ModalBoundaryProvider>,
        ));
        const heading = Array.from(container.querySelectorAll<HTMLElement>('[aria-level="1"]'))
            .find(node => node.textContent === t('profiles.environmentVariables.title'));
        const body = Array.from(container.querySelectorAll<HTMLElement>('div'))
            .find(node => getComputedStyle(node).overflowY === 'auto' && node.textContent?.includes('SAMPLE_WORD'));
        const row = Array.from(body?.querySelectorAll('div') ?? []).find(node => node.textContent === 'SAMPLE_WORD');
        if (!heading || !body || !row) throw new Error('Expected the preview heading and a row inside its scrollable body');

        // jsdom provides the event path. Chromium verifies native scrolling separately.
        const scroll = vi.fn();
        Object.defineProperty(body, 'scroll', { value: scroll });
        for (const target of [heading, row]) {
            for (const deltaY of [60, -60]) {
                ancestorWheel.mockClear();
                const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
                await act(async () => { target.dispatchEvent(wheel); });
                expect(ancestorWheel).toHaveBeenCalledTimes(ancestorReceivesWheel ? 1 : 0);
                expect(wheel.defaultPrevented).toBe(false);
                expect(scroll).not.toHaveBeenCalled();
            }
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    }
});
