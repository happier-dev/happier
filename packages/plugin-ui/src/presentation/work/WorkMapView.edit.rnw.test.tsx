import { act, type ReactNode } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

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

  it("holds a card's own control beside its press, so using the control never opens the card", () => {
    const onOpen = vi.fn();
    const onControl = vi.fn();
    const mounted = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={map}
          mode="edit"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          onOpen={onOpen}
          renderSlot={() => null}
          presentNode={(node) => (node.nodeId === 'group' ? { appearance: 'frame' } : {})}
          renderControls={(node) => (
            <Pressable testID={`control-${node.nodeId}`} accessibilityRole="button" onPress={onControl} />
          )}
        />,
      ),
    );
    try {
      for (const nodeId of ['fetch', 'group', 'draft']) {
        const control = mounted.container.querySelector<HTMLElement>(`[data-testid="control-${nodeId}"]`)!;
        // A button inside a button is invalid: browsers and screen readers lose the inner one.
        expect(control.parentElement!.closest('button, [role="button"]')).toBeNull();
        act(() => control.click());
      }
      expect(onControl).toHaveBeenCalledTimes(3);
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      mounted.unmount();
    }
  });

  it('cuts a borrowed name to one line while its accessible name keeps every word', () => {
    const asks = 'Read every issue on the board and write one short triage note for each of them';
    const mounted = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={buildHappierWorkMap({
            relationships: 'authored',
            nodes: [
              { nodeId: 'asks', label: asks, labelLines: 1, parentNodeId: null },
              { nodeId: 'named', label: 'Sort the issues', parentNodeId: null },
            ],
          })}
          mode="edit"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          onOpen={() => {}}
          renderSlot={() => null}
        />,
      ),
    );
    try {
      const label = (id: string) => getComputedStyle(mounted.container.querySelector(`[data-testid="map-node-${id}-label"]`)!);
      expect(label('asks').textOverflow).toBe('ellipsis');
      expect(label('asks').whiteSpace).toBe('nowrap');
      expect(label('named').textOverflow).not.toBe('ellipsis');
      expect(mounted.container.querySelector('[data-testid="map-node-asks"]')!.getAttribute('aria-label')).toBe(asks);
    } finally {
      mounted.unmount();
    }
  });

  it('keeps the inline title field active while the card stops opening', () => {
    const onOpen = vi.fn();
    const mounted = mountThroughReactNativeWeb(
      inSurface(
        <HappierWorkMapView
          map={map}
          mode="edit"
          rootLayout="sequence"
          selectedNodeId={null}
          testIDPrefix="map"
          accessibilityLabelForNode={(node) => node.label}
          onOpen={onOpen}
          renderSlot={() => null}
          presentNode={(node) => (node.nodeId === 'fetch' ? { ordinal: '7' } : {})}
          renderLabel={(node) =>
            node.nodeId === 'fetch' ? <TextInput testID="rename-field" /> : undefined
          }
        />,
      ),
    );
    try {
      const card = mounted.container.querySelector(
        '[data-testid="map-node-fetch"]',
      )!;
      const field = card.querySelector<HTMLInputElement>('[data-testid="rename-field"]')!;
      expect(field.closest('[aria-disabled="true"]')).toBeNull();
      act(() => {
        field.focus();
        field.click();
      });
      expect(document.activeElement).toBe(field);
      expect(onOpen).not.toHaveBeenCalled();
      expect(card.textContent).not.toContain('Fetch the board');
      // The step keeps its number while its name is edited.
      expect(card.textContent).toContain('7');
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
