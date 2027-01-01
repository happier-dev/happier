import { act } from 'react';
import { expect, it } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierWorkMapView } from './WorkMapView.js';
import { buildHappierWorkMap } from './workMap.js';

/** Two alternatives, drawn beside each other where both fit: a stacked one hangs from a rail. */
function standsBeside(then: string, otherwise: string, width: number): boolean {
  const map = buildHappierWorkMap({ relationships: 'authored', nodes: [
    { nodeId: 'choice', label: 'Ready?', parentNodeId: null },
    { nodeId: 'then', label: then, parentNodeId: 'choice' },
    { nodeId: 'otherwise', label: otherwise, parentNodeId: 'choice' },
  ] });
  const mounted = mountThroughReactNativeWeb(
    <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({}))}>
      <HappierWorkMapView map={map} density="compact" selectedNodeId={null} testIDPrefix="map" accessibilityLabelForNode={node => node.label}
        presentNode={node => node.nodeId === 'choice' ? { appearance: 'group', childLayout: 'lanes', alternatives: 'or' } : { appearance: 'card' }} />
    </HappierUiEnvironmentProvider>);
  const frame = mounted.container.querySelector('[data-testid="map"]') as HTMLElement & { __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void };
  act(() => frame.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 400 } } }));
  const beside = mounted.container.querySelector('[data-testid="map-rail-then"]') === null;
  mounted.unmount();
  return beside;
}

it('puts alternatives under each other where a word of their names would not stay whole', () => {
  expect(standsBeside('Send the letter', 'Ask first', 320)).toBe(true);
  expect(standsBeside('Abschlussbenachrichtigung verschicken', 'Ask first', 320)).toBe(false);
  expect(standsBeside('Abschlussbenachrichtigung verschicken', 'Ask first', 480)).toBe(true);
  // Signs without spaces between them wrap anywhere.
  expect(standsBeside('\u5b8c\u4e86\u3057\u305f\u3053\u3068\u3092\u5168\u54e1\u306b\u77e5\u3089\u305b\u308b\u30e1\u30fc\u30eb', 'Ask first', 320)).toBe(true);
  expect(standsBeside('Send the letter', 'Ask first', 258)).toBe(false);
});
