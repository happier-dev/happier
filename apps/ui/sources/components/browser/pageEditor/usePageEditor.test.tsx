import { act } from 'react-test-renderer';
import { expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { createPageEditorRecord, type PageEditorRecordDraft } from '@/sync/domains/browser/pageEdits/record';
import type { PageEditor, PageEditorPart, PageEditorPick } from '@/sync/domains/browser/pageEdits/types';
import { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';

import { usePageEditor, type PageEditorBinding } from './usePageEditor';

it('retains the open draft across navigation and leaves it untouched on connected Chrome', async () => {
    const managed = {
        browser: {
            adapterKind: 'chromiumSidecar',
            engineKind: 'streamedSurface',
            platform: 'web',
            target: { kind: 'externalUrl', targetId: 'preview-target', url: 'https://example.test/checkout' },
            currentUrl: 'https://example.test/checkout',
            pendingUrl: null,
        },
        accountId: 'account', navigationKey: 'checkout:1',
        environmentId: 'environment',
        openTarget: async () => {},
        draftSource: createPageEditorVersions(),
        deploymentPages: {
            address: 'https://example.test', status: 'ready',
            pages: [{ path: '/checkout', title: null, visitorsPerWeek: 7 }, { path: '/cart', title: null, visitorsPerWeek: 12 }],
        },
    } as const satisfies PageEditorBinding;
    let view: PageEditorBinding = managed;
    const hook = await renderHook(() => usePageEditor(view));
    try {
        expect(hook.getCurrent().whereChoices).toEqual([
            { where: 'thisPage', visitorsPerWeek: 7 },
            { where: { pattern: '/cart' }, visitorsPerWeek: 12 },
        ]);
        await act(async () => { hook.getCurrent().addVersion(); });
        await act(async () => { hook.getCurrent().change({ kind: 'put', entry: {
            id: 'color', hidden: false, device: 'both', partKind: 'button', partName: 'checkout',
            payload: { kind: 'style', target: { kind: 'id', id: 'checkout', matchCount: 1 }, property: 'color', value: 'blue' },
        } }); });

        view = { ...managed, navigationKey: 'checkout:2' };
        await hook.rerender();
        expect(hook.getCurrent().draft.entries).toMatchObject([{ id: 'color' }]);

        view = { ...managed, browser: { ...managed.browser, adapterKind: 'userBrowserExtension' } };
        await hook.rerender();
        expect(hook.getCurrent().availability).toEqual({ kind: 'connectedChrome' });
        await act(async () => { hook.getCurrent().change({ kind: 'remove', id: 'color' }); });
        expect(managed.draftSource.getSnapshot().draft.entries).toMatchObject([{ id: 'color' }]);
    } finally {
        await hook.unmount();
    }
});

it('keeps the picker owner’s part and clears it when the managed document changes', async () => {
    const part: PageEditorPart = {
        kind: 'button', tag: 'button', partName: 'Checkout',
        target: { kind: 'selector', selector: '[data-cart] > button', matchCount: 1 },
        words: 'Checkout', styles: {}, rect: { x: 25, y: 40, width: 90, height: 50 },
        fallback: null, matchCount: 1, parents: [], pageColors: [], linkAddress: null, imageAddress: null, sameParts: 0,
        previous: null,
        next: { kind: 'link', tag: 'a', partName: 'Continue shopping', target: { kind: 'id', id: 'continue', matchCount: 1 } },
    };
    const point = { x: 30, y: 50 };
    let finishPick: (result: PageEditorPick) => void = () => { throw new Error('No pick in progress'); };
    const latePick = new Promise<PageEditorPick>(resolve => { finishPick = resolve; });
    const picker: NonNullable<PageEditorBinding['picker']> = {
        pick: (next) => 'y' in next && next.y > 50 ? latePick : Promise.resolve({ kind: 'picked', part }),
        selectedRect: { subscribe: () => () => {}, getSnapshot: () => part.rect },
    };
    const managed = {
        browser: {
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web',
            currentUrl: 'https://example.test/checkout', pendingUrl: null,
            target: { kind: 'externalUrl', targetId: 'preview-target', url: 'https://example.test/checkout' },
        },
        accountId: 'account', navigationKey: 'checkout:1',
        environmentId: 'environment',
        openTarget: async () => {},
        draftSource: createPageEditorVersions(),
        picker,
    } as const;
    let view: PageEditorBinding = managed;
    const hook = await renderHook(() => usePageEditor(view));
    let pending: Promise<PageEditorPick> | undefined;
    try {
        await act(async () => { expect(await hook.getCurrent().pick(point)).toEqual({ kind: 'picked', part }); });
        expect(hook.getCurrent().selectedPart).toBe(part);
        expect(hook.getCurrent().selectedRect.getSnapshot()).toEqual(part.rect);
        expect(hook.getCurrent().selectedPart?.next).toBe(part.next);
        await act(async () => { hook.getCurrent().clearSelection(); });
        expect(hook.getCurrent().selectedPart).toBeNull();
        expect(hook.getCurrent().selectedRect.getSnapshot()).toBeNull();
        await act(async () => { await hook.getCurrent().pick(point); });
        await act(async () => { pending = hook.getCurrent().pick({ ...point, y: 60 }); });
        view = { ...managed, navigationKey: 'checkout:2' };
        await hook.rerender();
        expect(hook.getCurrent().selectedPart).toBeNull();
        expect(hook.getCurrent().selectedRect.getSnapshot()).toBeNull();
        await act(async () => {
            finishPick({ kind: 'picked', part });
            expect(await pending).toEqual({ kind: 'unavailable' });
        });
        expect(hook.getCurrent().selectedPart).toBeNull();
    } finally { await hook.unmount(); }
});

it('reopens the published private draft and preserves its publication when the same path is selected', async () => {
    const pageAddress = 'https://example.test/checkout';
    const draft = {
        name: 'Checkout update', pageAddress, where: { pattern: '/checkout' }, versions: [{
            id: 'b', name: 'Brighter heading', entries: [{
                id: 'color', by: { kind: 'agent', sessionId: 'session', agentId: 'agent', turnId: 'turn' },
                hidden: false, device: 'both', partKind: 'text', partName: 'Heading',
                payload: { kind: 'style', target: { kind: 'id', id: 'heading', matchCount: 1 }, property: 'color', value: 'blue' },
            }],
        }],
    } as const satisfies PageEditorRecordDraft;
    const appliedShares: Array<number | null> = [];
    const view = {
        browser: {
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web', currentUrl: pageAddress,
            pendingUrl: null, target: { kind: 'externalUrl', targetId: 'preview-target', url: pageAddress },
        },
        accountId: 'account', navigationKey: 'checkout:1', environmentId: 'environment', openTarget: async () => {},
        draftSource: createPageEditorVersions(),
        record: { key: 'checkout-update', pageAddress, owner: createPageEditorRecord({ environmentId: 'environment', key: 'checkout-update' }, {
            reopen: async () => ({ ok: true, result: { revision: 3, draft, publication: { audience: 'share', revision: 3 } } }),
            publish: async ({ share }) => { appliedShares.push(share); return { ok: true, result: { revision: 4 } }; },
        }) },
    } as const satisfies PageEditorBinding;
    const hook = await renderHook(() => usePageEditor(view));
    try {
        await act(async () => { await hook.getCurrent().reopen(); });
        expect(hook.getCurrent().versions).toEqual(draft.versions);
        expect(hook.getCurrent().publishState).toMatchObject({ revision: 3, changedSince: false });
        await act(async () => { hook.getCurrent().setWhere({ pattern: '/checkout' }); });
        expect(hook.getCurrent().publishState).toMatchObject({ revision: 3, changedSince: false });
        await act(async () => { hook.getCurrent().setWhere({ pattern: '/cart' }); });
        expect(hook.getCurrent().publishState).toMatchObject({ revision: 3, changedSince: true });
        await act(async () => {
            await expect(hook.getCurrent().publish({ name: 'Checkout update', audience: 'share', share: 25, compareWithToday: true }))
                .resolves.toEqual({ kind: 'ok', key: 'checkout-update', revision: 4 });
        });
        expect(appliedShares).toEqual([25]);
    } finally { await hook.unmount(); }
});

it('clears the managed visual preview when the editor closes', async () => {
    const appliedEntries: string[][] = [];
    const appliedDevices: string[] = [];
    const pageAddress = 'https://example.test/checkout';
    const draftSource = createPageEditorVersions();
    draftSource.addVersion();
    draftSource.change({ kind: 'put', entry: {
        id: 'label', hidden: false, device: 'both', partKind: 'button', partName: 'Checkout',
        payload: { kind: 'text', target: { kind: 'id', id: 'checkout', matchCount: 1 }, text: 'Pay' },
    } }, { kind: 'person' });
    const previewSnapshot = { preview: {}, blocked: null };
    let view: PageEditorBinding | null = {
        browser: {
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web', currentUrl: pageAddress,
            pendingUrl: null, target: { kind: 'externalUrl', targetId: 'preview-target', url: pageAddress },
        },
        accountId: 'account', navigationKey: 'checkout:1', environmentId: 'environment', openTarget: async () => {}, draftSource, previewDevice: 'phones',
        preview: {
            getSnapshot: () => previewSnapshot,
            subscribe: () => () => {},
            apply: async (entries, device) => {
                appliedEntries.push(entries.map(entry => entry.id));
                appliedDevices.push(device);
                return { kind: 'ok' };
            },
            tryEvent: async () => ({ kind: 'unavailable' }),
            picture: async () => null,
        },
    };
    const hook = await renderHook(() => usePageEditor(view));
    try {
        expect(appliedEntries.at(-1)).toEqual(['label']);
        expect(hook.getCurrent().deviceShown).toBe('phones');
        expect(appliedDevices.at(-1)).toBe('phones');
        view = null;
        await hook.rerender();
        expect(appliedEntries.at(-1)).toEqual([]);
        expect(draftSource.getSnapshot().draft.entries[0]?.id).toBe('label');
    } finally { await hook.unmount(); }
});

it('takes every script in the active version out with one undo', async () => {
    const pageAddress = 'https://example.test/checkout';
    const draftSource = createPageEditorVersions();
    draftSource.addVersion();
    let keptOut: Pick<PageEditor, 'preview' | 'blocked'> = { preview: {}, blocked: { kind: 'exactDeliveryUnavailable', what: 'versionScript' } };
    const editor = await renderHook(() => usePageEditor({
        browser: {
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web', currentUrl: pageAddress,
            pendingUrl: null, target: { kind: 'externalUrl', targetId: 'preview-target', url: pageAddress },
        },
        accountId: 'account', navigationKey: 'checkout:1', environmentId: 'environment', openTarget: async () => {}, draftSource,
        preview: { getSnapshot: () => keptOut, subscribe: () => () => {}, apply: async () => ({ kind: 'ok' }),
            tryEvent: async () => ({ kind: 'unavailable' }), picture: async () => null },
    }));
    try {
        await act(async () => {
            const { change } = editor.getCurrent();
            for (const id of ['one', 'two']) {
                change({ kind: 'put', entry: { id, hidden: false, device: 'both', partKind: null, partName: null,
                    payload: { kind: 'script', start: 'void 0', cleanup: '' } } });
            }
            change({ kind: 'put', entry: { id: 'style', hidden: false, device: 'both', partKind: null, partName: null,
                payload: { kind: 'style', target: { kind: 'id', id: 'heading', matchCount: 1 }, property: 'color', value: 'blue' } } });
            editor.getCurrent().addVersion();
        });
        await act(async () => { editor.getCurrent().takeOutBlocked(); });
        expect(editor.getCurrent().draft.entries.map(({ hidden }) => hidden)).toEqual([true, true, false]);
        const original = editor.getCurrent().versions[0];
        expect(original && 'entries' in original ? original.entries.map(({ hidden }) => hidden) : null).toEqual([false, false, false]);
        await act(async () => { editor.getCurrent().change({ kind: 'undoLast' }); });
        expect(editor.getCurrent().draft.entries.map(({ hidden }) => hidden)).toEqual([false, false, false]);
        await act(async () => { editor.getCurrent().change({ kind: 'redo' }); });
        expect(editor.getCurrent().draft.entries.map(({ hidden }) => hidden)).toEqual([true, true, false]);

        await act(async () => { editor.getCurrent().change({ kind: 'put', entry: { id: 'css', hidden: false, device: 'both', partKind: null, partName: null,
            payload: { kind: 'css', text: 'h1 { color: blue }' } } }); });
        keptOut = { preview: {}, blocked: { kind: 'exactDeliveryUnavailable', what: 'versionStyle' } };
        await editor.rerender();
        await act(async () => { editor.getCurrent().takeOutBlocked(); });
        // The styles are out of sight, not gone.
        expect(editor.getCurrent().draft.entries.map(({ id, hidden }) => [id, hidden])).toEqual([['one', true], ['two', true], ['style', false], ['css', true]]);
    } finally { await editor.unmount(); }
});

it('tries the event just written by the screen against the preview of that draft', async () => {
    const currentUrl = 'https://example.test/checkout';
    const draftSource = createPageEditorVersions();
    draftSource.addVersion();
    const snapshot = { preview: {}, blocked: null };
    let entryIds = new Set<string>();
    const binding = {
        browser: {
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web', currentUrl, pendingUrl: null,
            target: { kind: 'externalUrl', targetId: 'preview-target', url: currentUrl },
        },
        accountId: 'account', navigationKey: 'checkout:1', environmentId: 'environment', openTarget: async () => {}, draftSource,
        preview: {
            getSnapshot: () => snapshot,
            subscribe: () => () => {},
            apply: async (entries: readonly { id: string }[]) => {
                entryIds = new Set(entries.map(({ id }) => id));
                return { kind: 'ok' };
            },
            tryEvent: async (id: string) => entryIds.has(id) ? { kind: 'ok' } : { kind: 'unavailable' },
            picture: async () => null,
        },
    } as const satisfies PageEditorBinding;
    const hook = await renderHook(() => usePageEditor(binding));
    try {
        await act(async () => {
            const editor = hook.getCurrent();
            editor.change({ kind: 'put', entry: {
                id: 'check-out', hidden: false, device: 'both', partKind: null, partName: null,
                payload: { kind: 'event', rule: { kind: 'pageOpen', name: 'checkout' } },
            } });
            expect(await editor.tryEvent('check-out')).toEqual({ kind: 'ok' });
        });
    } finally { await hook.unmount(); }
});

it('captures Today as well as the version displayed for publishing', async () => {
    const currentUrl = 'https://example.test/checkout';
    const draftSource = createPageEditorVersions();
    draftSource.addVersion();
    const snapshot = { preview: {}, blocked: null };
    const binding = {
        browser: {
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web', currentUrl, pendingUrl: null,
            target: { kind: 'externalUrl', targetId: 'preview-target', url: currentUrl },
        },
        navigationKey: 'checkout:1', accountId: 'account', environmentId: 'environment', openTarget: async () => {}, draftSource,
        captureToday: async () => 'data:image/png;base64,dG9kYXk=',
        preview: {
            getSnapshot: () => snapshot,
            subscribe: () => () => {},
            apply: async () => ({ kind: 'ok' }),
            tryEvent: async () => ({ kind: 'unavailable' }),
            picture: async () => 'data:image/png;base64,Y2hhbmdl',
        },
    } satisfies PageEditorBinding;
    const hook = await renderHook(() => usePageEditor(binding));
    try {
        expect(await Promise.all([
            hook.getCurrent().picture('today'), hook.getCurrent().picture(hook.getCurrent().activeVersionId),
        ])).toEqual(['data:image/png;base64,dG9kYXk=', 'data:image/png;base64,Y2hhbmdl']);
    } finally { await hook.unmount(); }
});
