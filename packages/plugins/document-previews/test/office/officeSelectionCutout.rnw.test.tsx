// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { PLUGIN_MANIFEST } from '../../src/manifest.js';
import type { OfficeSelectionAttachmentValue } from '../../src/office/composer/officeSelectionAttachment.js';
import { renderSurface } from '../../src/ui/office/OfficeSelectionCutout.js';

let mounted: PluginUiTestkit | undefined;
afterEach(async () => {
    await act(async () => { await mounted?.dispose(); });
    mounted = undefined;
    vi.unstubAllGlobals();
});

it('keeps every value under its own column when a row has an empty cell', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const value: OfficeSelectionAttachmentValue = {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'B4:C5' }, label: 'Prices, B4 to C5' },
        outline: ['Prices'],
        cells: [
            { ref: 'B4', value: 24, text: '€24.00', name: 'Small bowl' }, { ref: 'C4', value: 30, text: '€30.00', name: 'Small bowl' },
            { ref: 'C5', value: 36, text: '€36.00', name: 'Large bowl' },
        ],
    };
    const view = PLUGIN_MANIFEST.contributes.ui!.views[0]!;
    await act(async () => {
        mounted = await createPluginUiTestkit({
            identity: { instanceId: view.id, mountNonce: 'office-selection-cutout' },
            surface: renderSurface,
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            surfaceContext: createSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: PLUGIN_MANIFEST.id, localId: view.id }, container: view.container },
                target: { kind: 'project', projectKey: 'cutout' },
            }),
            launchInput: { instance: { value } },
        });
    });
    const at = (text: string) => [...document.querySelectorAll('[dir]')].find(element => element.textContent === text)!;
    const column = at('€36.00').parentElement!.parentElement!;
    expect(column.contains(at('€30.00'))).toBe(true);
    expect(column.contains(at('€24.00'))).toBe(false);
});
