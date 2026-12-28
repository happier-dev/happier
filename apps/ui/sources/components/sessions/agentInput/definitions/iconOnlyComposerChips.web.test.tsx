/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';

installAgentInputCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

const { iconOnlyComposerChipCases } = await import('./iconOnlyComposerChipCases.fixture');

it('exposes an accessible name for each pinned icon-only composer button on the web', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        const cases = iconOnlyComposerChipCases();
        await act(async () => root.render(cases.map(([name, , chip]) => <div data-chip={name} key={name}>{chip}</div>)));
        for (const [name, label] of cases) {
            const button = container.querySelector(`[data-chip="${name}"] [role="button"]`);
            expect.soft(button?.getAttribute('aria-label'), name).toBe(label);
            expect.soft(button?.textContent, name).toBe('');
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
