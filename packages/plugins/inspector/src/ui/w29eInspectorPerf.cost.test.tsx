// @vitest-environment jsdom

import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkitExecuteActionInput,
} from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';

import { renderSurface } from './renderSurface.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createPluginList(count: number): JsonValue {
  return {
    plugins: Array.from({ length: count }, (_, index) => ({
      pluginId: `happier.plugin-${index}`,
      version: `1.0.${index}`,
      title: `Plugin ${index}`,
      enabled: true,
      diagnostics: index % 2 === 0
        ? [{ data: { code: `diag-${index}`, message: `Notice for plugin ${index}` } }]
        : [],
    })),
  };
}

describe('w29e inspector UI render cost contracts', () => {
  it('does not re-run JSON.stringify on the full plugin inventory during search keystrokes', async () => {
    const executeAction = vi.fn(async ({ action }: PluginUiTestkitExecuteActionInput): Promise<JsonValue> => (
      action === 'plugins.list' ? createPluginList(12) : { ok: true }
    ));
    const surfaceContext = createSurfaceContextFixture({
      mount: {
        kind: 'destination',
        destination: { pluginId: 'happier.inspector', localId: 'inspector-page' },
        container: 'appPage',
      },
      target: { kind: 'app' },
    });
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'w29e-inspector-perf', mountNonce: 'w29e-mount' },
      authorPlugin: { id: 'happier.inspector', version: '0.0.0' },
      surface: renderSurface,
      surfaceContext,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { executeAction },
    });

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      await expect(fixture.getByText('Plugin 0')).resolves.toBeDefined();
      stringifySpy.mockClear();

      await fixture.getByRole('textbox', { name: 'Search installed plugins' });
      const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="Search installed plugins"]');
      expect(searchInput).not.toBeNull();
      const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      for (const query of ['P', 'Pl', 'Plu', 'Plug', 'Plugin 1', 'Plugin 11']) {
        await act(async () => {
          setInputValue.call(searchInput!, query);
          searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }

      await expect(fixture.getByText('Plugin 11')).resolves.toBeDefined();
      const inventorySerializations = stringifySpy.mock.calls.filter(
        ([value]) => Array.isArray(value) && value.length === 12,
      );
      expect(inventorySerializations).toHaveLength(0);
    } finally {
      stringifySpy.mockRestore();
      await fixture.dispose();
    }
  });
});
