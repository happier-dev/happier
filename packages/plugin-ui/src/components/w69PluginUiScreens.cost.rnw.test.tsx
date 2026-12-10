import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { HostedAnchoredMenu } from './Overlay.js';
import { CaptureTraces } from './capture/CaptureViews.js';
import { Tree, type TreeItem } from './Tree.js';
import { createListMultiSelectionStore } from './ListMultiSelection.js';
import { PropertyList } from './PropertyList.js';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W69 plugin-ui screens & controls cost contracts', () => {
    it('HostedAnchoredMenu uses passive scroll and skips getBoundingClientRect for unrelated scrollers', () => {
        const anchor = document.createElement('button');
        const unrelatedScroller = document.createElement('div');
        document.body.append(anchor, unrelatedScroller);

        const origShowModal = HTMLDialogElement.prototype.showModal;
        const origClose = HTMLDialogElement.prototype.close;
        HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
        HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };

        const addSpy = vi.spyOn(window, 'addEventListener');
        const rectSpy = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
            x: 10, y: 20, width: 80, height: 30, top: 20, left: 10, right: 90, bottom: 50, toJSON: () => ({}),
        });

        const anchorRef = { current: anchor };
        const context = createSurfaceContext();
        const view = mountThroughReactNativeWeb(
            <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                <HostedAnchoredMenu
                    anchorRef={anchorRef}
                    onOpenChange={() => {}}
                    accessibilityLabel="Actions"
                    items={[{ id: 'open', label: 'Open' }]}
                    groups={[]}
                    onSelect={() => {}}
                />
            </PluginUiProvider>,
        );

        try {
            const scrollCall = addSpy.mock.calls.find(([type]) => type === 'scroll');
            expect(scrollCall?.[2]).toEqual(expect.objectContaining({ capture: true, passive: true }));

            rectSpy.mockClear();
            for (let i = 0; i < 20; i += 1) {
                unrelatedScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
            }
            expect(rectSpy).toHaveBeenCalledTimes(0);

            document.dispatchEvent(new Event('scroll', { bubbles: false }));
            expect(rectSpy).toHaveBeenCalledTimes(1);
        } finally {
            view.unmount();
            anchor.remove();
            unrelatedScroller.remove();
            HTMLDialogElement.prototype.showModal = origShowModal;
            HTMLDialogElement.prototype.close = origClose;
        }
    });

    it('CaptureTraces reuses Hermes-guarded Intl.DateTimeFormat across mounts and rebuilds on constructor swap', () => {
        const OriginalDTF = Intl.DateTimeFormat;
        let constructed = 0;
        const makeCtor = () => function FakeDTF(this: unknown) {
            constructed += 1;
            return { format: (at: number | Date) => `t:${typeof at === 'number' ? at : at.getTime()}` };
        } as unknown as typeof Intl.DateTimeFormat;

        const items: DatabaseCaptureSummaryV1[] = [
            { id: 't1', worktree: 'wt', kind: 'request', source: 'wire', at: 1_700_000_000_000, serviceName: 'api', durationMs: 12 },
        ];
        const context = createSurfaceContext();

        try {
            Object.defineProperty(Intl, 'DateTimeFormat', { value: makeCtor(), configurable: true, writable: true });
            const mounts = [0, 1, 2].map(() => mountThroughReactNativeWeb(
                <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                    <CaptureTraces items={items} loading={false} locale="en-GB" onOpen={() => {}} />
                </PluginUiProvider>,
            ));
            for (const m of mounts) m.unmount();
            expect(constructed).toBe(1);

            Object.defineProperty(Intl, 'DateTimeFormat', { value: makeCtor(), configurable: true, writable: true });
            const swapped = mountThroughReactNativeWeb(
                <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                    <CaptureTraces items={items} loading={false} locale="en-GB" onOpen={() => {}} />
                </PluginUiProvider>,
            );
            swapped.unmount();
            expect(constructed).toBe(2);

            Object.defineProperty(Intl, 'DateTimeFormat', { value: undefined, configurable: true, writable: true });
            const fallback = mountThroughReactNativeWeb(
                <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                    <CaptureTraces items={items} loading={false} locale="en-GB" onOpen={() => {}} />
                </PluginUiProvider>,
            );
            fallback.unmount();
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { value: OriginalDTF, configurable: true, writable: true });
        }
    });

    it('Tree row keydown avoids O(N) items.indexOf and items.map per keypress when multi-selection is active', () => {
        const items: TreeItem[] = Array.from({ length: 120 }, (_, i) => ({
            key: `row-${i}`,
            parentKey: null,
            depth: 0,
            kind: 'leaf',
            expanded: false,
            title: `File ${i}`,
        }));
        const store = createListMultiSelectionStore({ scopeKey: 'tree-cost', visibleOrderedKeys: items.map((item) => item.key) });
        const context = createSurfaceContext();
        const view = mountThroughReactNativeWeb(
            <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                <Tree
                    items={items}
                    accessibilityLabel="Files"
                    onExpandedChange={() => {}}
                    onActivate={() => {}}
                    expandLabel={(item) => item.title}
                    collapseLabel={(item) => item.title}
                    multiple={{ store }}
                />
            </PluginUiProvider>,
        );

        try {
            const firstRow = view.container.querySelector<HTMLElement>('[role="treeitem"]')!;
            expect(firstRow).not.toBeNull();
            const indexOfSpy = vi.spyOn(items, 'indexOf');
            const mapSpy = vi.spyOn(items, 'map');

            act(() => {
                for (let i = 0; i < 5; i += 1) {
                    firstRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                }
            });

            expect(indexOfSpy).toHaveBeenCalledTimes(0);
            expect(mapSpy).toHaveBeenCalledTimes(0);
        } finally {
            view.unmount();
        }
    });

    it('PropertyList name chips index tone choices in O(N + C) instead of O(N * C) Array.find scans', () => {
        const choices = Array.from({ length: 30 }, (_, i) => ({
            id: `tone-${i}`,
            label: `Tone ${i}`,
            tone: 'accent' as const,
        }));
        const names = Array.from({ length: 80 }, (_, i) => `label-${i}`);
        const findSpy = vi.spyOn(choices, 'find');
        const context = createSurfaceContext();
        const view = mountThroughReactNativeWeb(
            <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                <PropertyList
                    testID="props-cost"
                    items={[{
                        id: 'labels',
                        label: 'Labels',
                        value: names.join(', '),
                        editor: {
                            kind: 'list',
                            value: names,
                            tones: {
                                choices,
                                valueOf: (name) => `tone-${Number(name.slice(6)) % 30}`,
                            },
                            onCommit: () => {},
                        },
                    }]}
                />
            </PluginUiProvider>,
        );

        try {
            expect(findSpy).toHaveBeenCalledTimes(0);
        } finally {
            view.unmount();
        }
    });
});
