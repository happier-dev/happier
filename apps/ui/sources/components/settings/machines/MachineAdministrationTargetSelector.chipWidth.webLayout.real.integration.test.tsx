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
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { MachineAdministrationCandidateV1 } from '@/sync/domains/machines/administration/targetSelection';
import type { MachineAdministrationTargetSelectionV1 } from '@/sync/domains/machines/administration/useTargetSelection';

const desktop = vi.hoisted(() => ({ width: 1440, height: 900 }));
// The window is a platform boundary: a desktop browser, where the chip's chooser opens as an anchored popover.
vi.mock('react-native', async () => ({
  ...(await vi.importActual<typeof import('react-native-web')>(
    'react-native-web',
  )),
  useWindowDimensions: () => ({ ...desktop, scale: 1, fontScale: 1 }),
  Dimensions: {
    get: () => ({ ...desktop, scale: 1, fontScale: 1 }),
    addEventListener: () => ({ remove() {} }),
  },
}));
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const native = await import('react-native');
  const mock = createReanimatedModuleMock();
  const Animated = {
    ...mock.default,
    View: native.View,
    ScrollView: native.ScrollView,
    Text: native.Text,
  };
  return { ...mock, ...Animated, default: Animated };
});
// The virtualizer is a third-party boundary (the testkit mock renders every item); the real chooser, roster and
// popover around it decide the width.
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({
    renderItems: true,
  }),
);

installWebLayoutBridge();
const { resolveMachineAdministrationTargetState } =
  await import('@/sync/domains/machines/administration/targetSelection');
const { MachineAdministrationTargetSelector } =
  await import('./MachineAdministrationTargetSelector');
const { MachineScopedSection } = await import('./MachineScopedSection');
const { ListPresentationProvider } =
  await import('@/components/ui/lists/listPresentation');

function createSelection(): MachineAdministrationTargetSelectionV1 {
  const target = {
    serverIdentityId: 'portable-server',
    machineId: 'machine-studio',
  };
  const candidate: MachineAdministrationCandidateV1 = {
    target,
    displayName: 'NLDW6-3-11-20',
    serverLabel: 'Home',
    availability: 'online',
    observation: 'live',
    observedAt: 100,
  };
  const machine: MachineDisplayRenderable = {
    id: target.machineId,
    updatedAt: 100,
    active: true,
    activeAt: 100,
    metadataVersion: 1,
    metadata: { displayName: 'NLDW6-3-11-20', host: 'nldw6-3-11-20' },
  };
  const state = resolveMachineAdministrationTargetState({
    storedTarget: target,
    candidates: [candidate],
  });
  return {
    candidates: [candidate],
    pickerRows: [
      { candidate, serverId: 'local-profile', serverName: 'Home', machine },
    ],
    state,
    selectedTarget: target,
    selectedTargetServerMatchesActiveAccount: true,
    canExecute: true,
    selectTarget: () => {},
    clearTarget: () => {},
    resolveExecutionTarget: () => null,
  };
}

it("fills the header chip's chooser with its Machine roster, so a name and its columns are not squeezed into a narrower list", async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const selection = createSelection();
  try {
    const render = (open: boolean) =>
      act(async () =>
        root.render(
          <View style={{ position: 'absolute', left: 1000, top: 60 }}>
            <MachineAdministrationTargetSelector
              selection={selection}
              presentation="chip"
              testIDPrefix="models.target"
              chipOpen={open}
              onChipOpenChange={() => {}}
            />
          </View>,
        ),
      );
    await render(false);
    await measureWebLayout(document.body, {
      viewport: { width: 1440, height: 900 },
      settle: (replay) => act(replay),
    });
    await render(true);
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-testid="models.target.picker-list"]'),
      ).not.toBeNull(),
    );
    const measure = () =>
      measureWebLayout(document.body, {
        viewport: { width: 1440, height: 900 },
        settle: (replay) => act(replay),
      });
    await measure();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    const layout = await measure();
    const list = layout.rect('models.target.picker-list');
    const surface = list.width;
    // The popover is the picker's declared width (a large SelectionList popover); the roster takes all of it.
    // A list pinned to the compact-menu width leaves a dead strip beside its columns and truncates the names.
    expect(surface).toBeGreaterThanOrEqual(480);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps a section's Machine chip on its heading's line, clear of the rule under it", async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <View testID="section" style={{ width: 700 }}>
          <ListPresentationProvider value="page">
            <MachineScopedSection
              title="On this machine"
              selection={createSelection()}
              unselectedInvitation="Choose one."
              testIDPrefix="models.target"
            >
              <View testID="rows" style={{ height: 40 }} />
            </MachineScopedSection>
          </ListPresentationProvider>
        </View>,
      ),
    );
    const layout = await measureWebLayout(document.body, {
      viewport: { width: 1440, height: 900 },
      settle: (replay) => act(replay),
    });
    const chip = layout.rect('models.target.chip');
    const rows = layout.rect('rows');
    expect(chip.height).toBe(32);
    expect(chip.top + chip.height).toBeLessThan(rows.top);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
