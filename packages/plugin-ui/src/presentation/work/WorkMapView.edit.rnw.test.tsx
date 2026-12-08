import type { ReactNode } from 'react';
import { View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import * as authorBarrel from '../../index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';

const { HappierWorkMapView, buildHappierWorkMap } = authorBarrel;

function inSurface(children: ReactNode) {
  return (
    <HappierUiEnvironmentProvider
      environment={projectHappierUiEnvironment(createSurfaceContext({}))}
    >
      {children}
    </HappierUiEnvironmentProvider>
  );
}

/** Fetch → a group holding Draft → Post, as an editable sequence. */
const map = buildHappierWorkMap({
  relationships: 'authored',
  nodes: [
    { nodeId: 'fetch', label: 'Fetch the board', parentNodeId: null },
    { nodeId: 'group', label: 'Group', parentNodeId: null },
    { nodeId: 'draft', label: 'Draft notes', parentNodeId: 'group' },
    { nodeId: 'empty', label: 'Otherwise', parentNodeId: null },
  ],
});

function slotIds(root: Element): readonly string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-testid^="slot:"]')].map(
    (element) => element.dataset.testid!,
  );
}

describe('Work map edit mode', () => {
  it('puts the producer slot on every connection of an editable list, in reading order', () => {
    const mounted = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={map}
          mode="edit"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          header={<View testID="starts" />}
          presentNode={(node) =>
            node.nodeId === 'group' || node.nodeId === 'empty'
              ? { appearance: 'frame', slots: true }
              : {}
          }
          renderSlot={(slot) => (
            <View
              testID={`slot:${slot.parentNodeId ?? 'root'}:${slot.index}/${slot.count}`}
            />
          )}
        />,
      ),
    );
    try {
      expect(slotIds(mounted.container)).toEqual([
        'slot:root:0/3',
        'slot:root:1/3',
        'slot:group:0/1',
        'slot:group:1/1',
        'slot:root:2/3',
        'slot:empty:0/0',
        'slot:root:3/3',
      ]);
    } finally {
      mounted.unmount();
    }
  });

  it('draws no slot outside edit mode, and none the producer declines', () => {
    const view = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={map}
          mode="view"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          presentNode={() => ({ slots: true })}
          renderSlot={(slot) => <View testID={`slot:${slot.index}`} />}
        />,
      ),
    );
    const declined = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={map}
          mode="edit"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          renderSlot={(slot) =>
            slot.index === 1 ? <View testID="slot:only" /> : null
          }
        />,
      ),
    );
    try {
      expect(slotIds(view.container)).toEqual([]);
      expect(slotIds(declined.container)).toEqual(['slot:only']);
    } finally {
      view.unmount();
      declined.unmount();
    }
  });

  it('shows the producer title editor in place of a title, and that card stops opening', () => {
    const mounted = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={map}
          mode="edit"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          onOpen={() => {}}
          renderSlot={() => null}
          renderLabel={(node) =>
            node.nodeId === 'fetch' ? <View testID="rename-field" /> : undefined
          }
        />,
      ),
    );
    try {
      const card = mounted.container.querySelector(
        '[data-testid="map-node-fetch"]',
      )!;
      expect(card.querySelector('[data-testid="rename-field"]')).not.toBeNull();
      expect(card.textContent).not.toContain('Fetch the board');
      expect(card.getAttribute('role')).not.toBe('button');
      expect(
        mounted.container
          .querySelector('[data-testid="map-node-draft"]')!
          .getAttribute('role'),
      ).toBe('button');
    } finally {
      mounted.unmount();
    }
  });
});
