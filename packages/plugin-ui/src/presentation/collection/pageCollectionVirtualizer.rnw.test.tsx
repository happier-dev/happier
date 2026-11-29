import { act } from 'react';
import { Text } from 'react-native';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import type { PluginUiScrollActivityTracker } from '../../presentationHost/scrollActivity.js';
import type { CollectionVirtualizerHandle, CollectionVirtualizerRequest } from './collectionVirtualizer.js';
import { PageCollectionVirtualizer } from './pageCollectionVirtualizer.js';

describe('page collection initial geometry', () => {
  it('pages through unequal row heights and section headings using the visible viewport height', () => {
    const viewport = { top: 0, bottom: 110 };
    const overscan = { top: -500, bottom: 1000 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, subscribe: () => () => {},
      getWindow: () => overscan, getVisibleWindow: () => viewport,
      measureSpan: async () => null, invalidateLayout() {}, getLayoutRevision: () => 0,
    };
    let handle: CollectionVirtualizerHandle | null = null;
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'sections', sections: [{ key: 'first', data: ['a', 'b'] }, { key: 'second', data: ['c', 'd', 'e'] }],
      keyForItem: item => item, renderItem: item => <Text>{item}</Text>, renderSectionHeader: () => null,
      onHandle: next => { handle = next; }, role: 'list',
    };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer request={request} tracker={tracker}
      geometry={{ rowHeight: key => key === 'b' ? 90 : 30, headerHeight: 20, width: 390, defaultRowHeight: 30 }} tabStopKey="a" />);
    try {
      expect(handle!.resolvePageTarget?.({ sectionIndex: 0, index: 0 }, 1)).toEqual({ sectionIndex: 1, index: 0 });
      expect(handle!.resolvePageTarget?.({ sectionIndex: 1, index: 1 }, -1)).toEqual({ sectionIndex: 0, index: 1 });
      expect(handle!.resolvePageTarget?.({ sectionIndex: 1, index: 2 }, 1)).toEqual({ sectionIndex: 1, index: 2 });
    } finally { mount.unmount(); }
  });
  it('paints its first window at the page top before the page position is known, and keeps it once placed', async () => {
    // Physical page measurement is the asynchronous platform boundary.
    let resolveSpan!: (span: Readonly<{ top: number }>) => void;
    const measured = new Promise<Readonly<{ top: number }>>(resolve => { resolveSpan = resolve; });
    const viewport = { top: 0, bottom: 844 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe: () => () => {}, getWindow: () => viewport,
      measureSpan: () => measured, invalidateLayout() {}, getLayoutRevision: () => 0,
    };
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'sections', sections: [{ key: 'monitoring', title: 'Monitoring', data: ['uptime'] }],
      keyForItem: item => item,
      renderItem: () => <Text testID="row">Uptime Kuma</Text>,
      renderSectionHeader: () => <Text testID="heading">Monitoring</Text>,
      onHandle() {}, role: 'list',
    };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer request={request} tracker={tracker}
      geometry={{ rowHeight: () => 72, headerHeight: 40, width: 390, defaultRowHeight: 72 }} tabStopKey="uptime" />);
    try {
      // One rule with the page grid: until the page places the list, it stands at the page's top.
      expect([...mount.container.querySelectorAll('[data-testid]')].map(node => node.textContent))
        .toEqual(['Monitoring', 'Uptime Kuma']);
      await act(async () => { resolveSpan({ top: 100 }); await measured; });
      expect([...mount.container.querySelectorAll('[data-testid]')].map(node => node.textContent))
        .toEqual(['Monitoring', 'Uptime Kuma']);
    } finally {
      mount.unmount();
    }
  });
});
