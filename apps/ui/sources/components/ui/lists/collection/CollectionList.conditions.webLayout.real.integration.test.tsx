// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import type {
  CollectionConditionField,
  CollectionConditionModel,
} from '@happier-dev/plugin-ui/components';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';
import { CoreCollectionScope } from './CoreCollectionScope';
import { CollectionList } from './CollectionList';
import {
  ScopedFilterMenu,
  ScopedFilterTokens,
  type CollectionFilterBuilder,
} from './useCollectionConditionHeader';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installWebLayoutBridge();

// A Settings column with one condition on (Settings › Agents, delta 29): the Machine it runs on, a long host name.
const longHost = 'NLDW3-5-36-33-very-long-host';
const machine: CollectionConditionField = {
  id: 'machine',
  label: 'Machine',
  kind: 'set',
  operators: ['is', 'is_not'],
  valueOptions: [
    { value: 'nl3', label: longHost },
    { value: 'nl1', label: 'nl1' },
  ],
};
// A short second condition: its × stands at the size every × takes when nothing presses on it.
const kind: CollectionConditionField = {
  id: 'kind',
  label: 'Kind',
  kind: 'set',
  operators: ['is', 'is_not'],
  valueOptions: [{ value: 'builtIn', label: 'Built in' }],
};
const model: CollectionConditionModel = {
  rows: [
    {
      id: 'kind-is',
      fieldId: 'kind',
      field: kind,
      operator: 'is',
      values: ['builtIn'],
      available: true,
    },
    {
      id: 'machine-is',
      fieldId: 'machine',
      field: machine,
      operator: 'is',
      values: ['nl3'],
      available: true,
    },
  ],
  availableFields: [kind, machine],
};
const build: CollectionFilterBuilder = (labels) => ({
  model,
  labels,
  onChange: () => {},
});
const prefix = 'agents-filter';

function AgentsShapedColumn() {
  return (
    <CoreCollectionScope>
      <CollectionList
        testID="agents-list"
        title="Agents"
        count={12}
        search={{
          value: '',
          onChangeText: () => {},
          placeholder: 'Search agents',
          testID: 'agents-search',
          trailing: (
            <ScopedFilterMenu
              build={build}
              trigger="funnel"
              activeCount={1}
              testID={`${prefix}-open`}
            />
          ),
        }}
        conditions={<ScopedFilterTokens build={build} testIDPrefix={prefix} />}
      >
        <View style={{ height: 40 }} />
      </CollectionList>
    </CoreCollectionScope>
  );
}

it.each([256, 390])(
  'draws the condition tokens whole on their own line under the search field at %i px',
  async (width) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <View style={{ width, height: 600 }}>
            <AgentsShapedColumn />
          </View>,
        ),
      );
      // A long name keeps its end when it shortens (44918332229), so it is drawn in more than one piece.
      const words = [...host.querySelectorAll(`[data-testid="${prefix}-token:machine:value"] *`)]
        .filter((node) => node.childElementCount === 0 && node.textContent)
        .map((node) => node.textContent!);
      expect(words.join('')).toBe(longHost);
      const layout = await measureWebLayout(host, {
        viewport: { width: 1440, height: 900 },
        texts: words,
        settle: (replay) => act(replay),
      });
      const list = layout.rect('agents-list');
      const search = layout.rect('agents-search');
      const token = layout.rect(`${prefix}-token:machine`);
      const value = layout.rect(`${prefix}-token:machine:value`);
      const remove = layout.rect(`${prefix}-token:machine:remove`);
      const restingRemove = layout.rect(`${prefix}-token:kind:remove`);
      const detail = JSON.stringify({ list, search, token, value, remove, restingRemove });
      // Under the toolbar: the token line starts below the search field.
      expect.soft(token.top, detail).toBeGreaterThanOrEqual(search.bottom);
      // Every token whole: its × at full size, inside the token and inside the list.
      // (The harness draws the glyph without its icon font, so the full size is the resting ×'s, not a fixed 24 px.)
      expect.soft(remove.width, detail).toBeCloseTo(restingRemove.width, 0);
      expect.soft(remove.right, detail).toBeLessThanOrEqual(token.right + 0.5);
      expect.soft(token.right, detail).toBeLessThanOrEqual(list.right + 0.5);
      expect.soft(remove.clipped ?? false, detail).toBe(false);
      // The value's words give way, not the ×.
      expect.soft(value.right, detail).toBeLessThanOrEqual(remove.left + 0.5);
      for (const word of words)
        expect.soft(layout.textRects(word)[0]?.right ?? Infinity, detail).toBeLessThanOrEqual(remove.left + 0.5);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);
