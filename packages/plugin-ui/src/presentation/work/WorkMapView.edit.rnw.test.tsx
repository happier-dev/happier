import { act, type ReactNode } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import * as authorBarrel from '../../index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { resolveHappierWorkflowMapNodePresentation } from './workflowMapPresentation.js';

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
  it('gives a connection control a box of its own, so a screen reader on a phone can reach it', () => {
    const mounted = mountThroughReactNativeWeb(inSurface(
      <HappierWorkMapView map={map} mode="edit" rootLayout="sequence" selectedNodeId={null} testIDPrefix="map"
        accessibilityLabelForNode={(node) => node.label} header={<View testID="starts" />}
        renderSlot={(slot) => <View testID={`slot:${slot.parentNodeId ?? 'root'}:${slot.index}/${slot.count}`} />} />,
    ));
    try {
      const slots = [...mounted.container.querySelectorAll<HTMLElement>('[data-testid^="slot:"]')];
      expect(slots.length).toBeGreaterThan(0);
      for (const slot of slots) {
        const { width, height } = getComputedStyle(slot.parentElement!);
        // Android leaves out everything inside a box without a size.
        expect([parseFloat(width), parseFloat(height)]).toEqual([expect.any(Number), expect.any(Number)]);
        expect(Math.min(parseFloat(width), parseFloat(height))).toBeGreaterThan(0);
      }
    } finally {
      mounted.unmount();
    }
  });

  it('holds what a step asks inside its card, where a press or a key answers it and never the card', async () => {
    const selected = vi.fn();
    const answered = vi.fn();
    const nodeKey = vi.fn();
    const mounted = mountThroughReactNativeWeb(inSurface(
      <HappierWorkMapView map={map} mode="edit" rootLayout="sequence" selectedNodeId={null} testIDPrefix="map"
        accessibilityLabelForNode={(node) => node.label} onOpen={selected} onNodeKeyDown={nodeKey}
        presentNode={() => ({ appearance: 'card' })}
        renderCardBody={(node) => node.nodeId === 'fetch'
          ? <View><Pressable accessibilityRole="button" testID="answer" onPress={answered} /><TextInput testID="words" /></View> : null} />,
    ));
    try {
      const find = (id: string) => mounted.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      const row = find('map-node-fetch')!;
      const answer = find('answer')!;
      expect(row.contains(answer)).toBe(false);
      expect(find('map-node-fetch-body')!.contains(answer)).toBe(true);
      expect(find('map-node-empty-body')).toBeNull();
      await act(async () => { answer.click(); });
      await act(async () => { find('words')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); });
      expect(answered).toHaveBeenCalledTimes(1);
      expect(selected).not.toHaveBeenCalled();
      expect(nodeKey).not.toHaveBeenCalled();
      await act(async () => { row.click(); });
      expect(selected).toHaveBeenCalledTimes(1);
    } finally {
      mounted.unmount();
    }
  });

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

  it.each([
    { main: true, success: true, widths: [960, 960 / 1.3, 960] },
    { main: false, success: false, widths: [960, 280] },
  ])('keeps the handlers after Result and preserves edit addresses at $widths', ({ main, success, widths }) => {
    const afterRun = 'After the run';
    const mounted = mountThroughReactNativeWeb(inSurface(
      <HappierWorkMapView
        map={buildHappierWorkMap({
          relationships: 'authored',
          nodes: [
            ...(main ? [
              { nodeId: 'fetch', label: 'Fetch', kind: 'step', parentNodeId: null },
              { nodeId: 'post', label: 'Post', kind: 'step', parentNodeId: null },
            ] : []),
            { nodeId: 'failure', label: 'If it fails', kind: 'onRunFailure', parentNodeId: null },
            { nodeId: 'notify', label: 'Notify', kind: 'step', parentNodeId: 'failure' },
            ...(success ? [{ nodeId: 'always', label: 'Always at the end', kind: 'alwaysAtEnd', parentNodeId: null }] : []),
          ],
        })}
        mode="edit"
        rootLayout="sequence"
        selectedNodeId={null}
        testIDPrefix="map"
        accessibilityLabelForNode={(node) => node.label}
        header={<View testID="starts" />}
        footer={<View testID="result" />}
        presentNode={(node) => ({
          ...resolveHappierWorkflowMapNodePresentation(node, {
            or: () => 'or',
            allLanesFinish: () => 'All lanes finish',
            afterTheRun: () => afterRun,
          }),
          slots: node.kind === 'onRunFailure' || node.kind === 'alwaysAtEnd',
        })}
        renderSlot={({ parentNodeId, index, count }) => <View testID={`slot:${parentNodeId ?? 'root'}:${index}/${count}`} />}
      />,
    ));
    const byId = (id: string) => mounted.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const mapBox = byId('map') as HTMLElement & { __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void };
    try {
      for (const [index, width] of widths.entries()) {
        const stacked = index === 1;
        act(() => mapBox.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 900 } } }));
        expect(mapBox.dataset.layout).toBe(stacked ? 'map' : 'spine');
        const handlers = byId('map-after-run');
        expect(handlers?.getAttribute('aria-label')).toBe(afterRun);
        expect(handlers.contains(byId('map-item-failure'))).toBe(true);
        if (success) expect(handlers.contains(byId('map-item-always'))).toBe(true);
        expect(byId('result').compareDocumentPosition(handlers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        const rootSlots = main ? ['slot:root:0/4', 'slot:root:1/4', 'slot:root:2/4'] : ['slot:root:0/1'];
        expect(slotIds(mapBox)).toEqual([
          ...rootSlots,
          ...(stacked ? ['slot:failure:0/1'] : []),
          'slot:failure:1/1',
          ...(success ? ['slot:always:0/0'] : []),
        ]);
        expect(byId(rootSlots.at(-1)!).compareDocumentPosition(byId('result')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    } finally {
      mounted.unmount();
    }
  });

  it('heads a frame that branches wide at its steps, not at its far edge', () => {
    const child = (nodeId: string, parentNodeId: string | null) => ({ nodeId, label: nodeId, parentNodeId });
    const mounted = mountThroughReactNativeWeb(inSurface(
      <HappierWorkMapView
        map={buildHappierWorkMap({ relationships: 'authored', nodes: [
          child('loop', null), child('ask', 'loop'), child('if', 'loop'),
          child('then', 'if'), child('one', 'then'), child('otherwise', 'if'), child('two', 'otherwise'),
        ] })}
        mode="edit" rootLayout="sequence" selectedNodeId={null} testIDPrefix="map"
        accessibilityLabelForNode={(node) => node.label}
        presentNode={(node) => node.nodeId === 'loop' ? { appearance: 'frame', slots: true }
          : node.nodeId === 'if' ? { childLayout: 'lanes' }
            : node.nodeId === 'then' || node.nodeId === 'otherwise' ? { appearance: 'lane', slots: true } : {}}
        renderSlot={(slot) => <View testID={`slot:${slot.parentNodeId ?? 'root'}:${slot.index}`} />}
      />,
    ));
    try {
      const at = (id: string) => mounted.container.querySelector<HTMLElement>(`[data-testid="map-${id}"]`)!;
      const indent = (element: HTMLElement, until: HTMLElement): number =>
        element === until ? 0 : (parseFloat(getComputedStyle(element).marginLeft) || 0) + indent(element.parentElement!, until);
      const frame = at('item-loop');
      expect(indent(at('node-ask'), frame)).toBeGreaterThan(0);
      expect(indent(at('node-loop'), frame)).toBe(indent(at('node-ask'), frame));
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
