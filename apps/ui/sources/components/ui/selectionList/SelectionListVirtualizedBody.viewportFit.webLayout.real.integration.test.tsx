// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

import type { SelectionListStep } from './_types';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
// The virtualizer is a third-party boundary (the testkit mock renders every item); what is measured is the
// virtualized body's own host frame around those rows, which decides the popover's height.
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({
    renderItems: true,
  }),
);

installWebLayoutBridge();
const { SelectionList } = await import('./SelectionList');

// The composer picker's declared cap (`SELECTION_LIST_LARGE_POPOVER_SIZE`) and the popover widths it opens at
// (1440: the 560 cap; 390: the phone panel's 366).
const CAP = 560;

function step(optionsPerSection: number): SelectionListStep {
  const section = (id: string, title: string) => ({
    kind: 'static' as const,
    id,
    // A machine roster: virtualized whatever its size (`useMachineSelectionListModel`).
    virtualization: 'force' as const,
    title,
    options: Array.from({ length: optionsPerSection }, (_, index) => ({
      id: `${id}-${index}`,
      label: `${title} option ${index + 1}`,
      subtitle: 'One line that says what it does',
    })),
  });
  return {
    id: 'root',
    sections: [
      section('cloud', 'Create in the cloud'),
      section('own', 'Use one you have'),
    ],
  };
}

async function measureList(width: number, rootStep: SelectionListStep) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <View style={{ width, flexDirection: 'column' }}>
        <SelectionList
          testID="picker"
          rootStep={rootStep}
          onSelect={() => {}}
          onRequestClose={() => {}}
          optionPresentation="menu"
          maxHeight={CAP}
          heightBehavior="heldContentHeight"
          keyboardHintsEnabled={false}
          disableTransitions
        />
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width: width + 40, height: 900 },
    texts: ['Use one you have option 1'],
    settle: (replay) => act(replay),
  });
  return {
    layout,
    cleanup: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

it.each([560, 366])(
  'a short virtualized picker fits its rows instead of filling its cap (%i px wide)',
  async (width) => {
    const { layout, cleanup } = await measureList(width, step(1));
    try {
      const list = layout.rect('picker');
      const lastRow = layout.textRects('Use one you have option 1')[0]!;
      // The list ends just below its last row (the row's own bottom inset), not at the cap.
      expect(list.height).toBeLessThan(CAP / 2);
      expect(list.bottom - lastRow.bottom).toBeLessThan(40);
    } finally {
      cleanup();
    }
  },
);

it.each([560, 366])(
  'a long virtualized picker still stops at its cap and scrolls (%i px wide)',
  async (width) => {
    const { layout, cleanup } = await measureList(width, step(60));
    try {
      expect(layout.rect('picker').height).toBe(CAP);
    } finally {
      cleanup();
    }
  },
);
