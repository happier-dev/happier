import { expect, it, vi } from 'vitest';

import type { ImageMarksOperationV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import type { VoiceVisualBrowserPictureDraft } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { createVoiceVisualFeature } from './index.js';

function setup(browserPictures?: Parameters<typeof createVoiceVisualFeature>[0]['browserPictures']) {
    const scope = { accountId: 'requester', serverId: 'home' };
    const attempt = new AbortController();
    const account = new AbortController();
    const lifetime = {
        scope,
        isCurrent: () => !account.signal.aborted,
        onRetire(cancel: () => void) {
            account.signal.addEventListener('abort', cancel, { once: true });
            return { dispose: () => account.signal.removeEventListener('abort', cancel) };
        },
    };
    const first = { key: 'first', browserSessionId: 'browser', viewId: 'first', navigationGeneration: 1, title: 'First', url: null };
    const second = { ...first, key: 'second', viewId: 'second', title: 'Second' };
    const views = new Map([[first.key, first], [second.key, second]]);
    const feature = createVoiceVisualFeature({
        attemptId: 'attempt',
        signal: attempt.signal,
        browserPictures,
        readAccountScope: () => scope,
        createBrowserViewId: () => 'new-view',
        accountScopesEqual: (a, b) => a?.serverId === b.serverId && a.accountId === b.accountId,
        mergeSignals: (signals) => ({ signal: AbortSignal.any(signals.filter((signal): signal is AbortSignal => !!signal)), dispose() {} }),
        readBrowserAction(id) {
            if (id === 'browser.automation.snapshot') return { id, kind: 'snapshot' };
            if (id === 'browser.automation.setValue') return { id, kind: 'setValue' };
            if (id === 'browser.automation.navigate') return { id, kind: 'navigate' };
            return null;
        },
    });
    const pickerInput = {
        accountLifetime: lifetime,
        machineId: 'shared-machine',
        processingDestination: 'Selected provider',
        listViews: () => Array.from(views.values()),
        readView: (key: string) => views.get(key) ?? null,
    };
    const readSelection = () => feature.readVoiceVisualSelection('attempt');
    const disclose = (key = first.key, access: 'see' | 'use' = 'see') =>
        feature.readVoiceBrowserPicker(pickerInput)?.disclose({ key, access });
    return { feature, pickerInput, readSelection, disclose, scope, attempt, account, views, first, second };
}

it('discloses the selected tab, data and processing destination before allowing a share', () => {
    const { disclose, readSelection, second } = setup();
    const decision = disclose(second.key);
    expect(decision?.disclosure).toMatchObject({
        source: { key: second.key, title: 'Second' }, processingDestination: 'Selected provider',
        data: ['page_text', 'page_structure', 'screenshots'], access: 'see',
    });
    expect(readSelection()).toBeNull();
    expect(decision?.share()).toBe(true);
    expect(readSelection()).toMatchObject({ access: 'see', target: { viewId: 'second', navigationGeneration: 1 } });
});

it('takes only a tab shared with See and use as consent for a step on it', async () => {
    const { feature, disclose, readSelection } = setup();
    const execute = vi.fn(async () => ({ ok: true as const }));
    const call = { actionId: 'browser.automation.navigate', actionRequestId: 'navigate',
        operands: { timeoutMs: 1000, url: 'https://example.test/next' } };
    expect(disclose('second', 'see')?.share()).toBe(true);
    await expect(feature.executeBrowserAction({ ...call, selection: readSelection() }, execute))
        .resolves.toMatchObject({ ok: false, errorCode: 'share_use_required' });
    expect(execute).not.toHaveBeenCalled();
    expect(disclose('second', 'use')?.share()).toBe(true);
    await expect(feature.executeBrowserAction({ ...call, selection: readSelection() }, execute)).resolves.toEqual({ ok: true });
    expect(execute).toHaveBeenLastCalledWith(call.actionId, expect.objectContaining({
        viewId: 'second', actionKind: 'navigate', payload: { url: call.operands.url },
    }), expect.objectContaining({ authority: 'account_automation', shareConsentGranted: true }));
});

it('keeps personal marks for automatic turns and replaces them on an explicit look', async () => {
    const { feature, scope, attempt, pickerInput } = setup();
    const source = { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'display' } } as const;
    const share = await feature.reviewComputerShare({ source, access: 'see', processingDestination: 'Provider' },
        { sourceId: 'selected-source', accountLifetime: pickerInput.accountLifetime, signal: attempt.signal }).share();
    if (!('marks' in share)) throw new Error('Expected the Computer share');
    const geometry = { captureWidth: 40, captureHeight: 30, nativeWidth: 80, nativeHeight: 60,
        originX: 0, originY: 0, scaleX: 2, scaleY: 2, crop: { x: 0, y: 0, width: 80, height: 60 } };
    let shot = 0;
    const dispatch = vi.fn(async () => ({ ok: true as const, result: { status: 'captured', sourceId: share.sourceId,
        target: source.target, provider: source.provider, captureId: `new-${++shot}`, geometry, frame: { mimeType: 'image/png', base64: 'cG5n' } } }));
    const original = await feature.executeComputerAction('computer.capture', {}, scope, dispatch);
    const picture = share.marks.read()?.picture;
    if (!picture) throw new Error('Expected the frame in the live viewer');
    expect(picture.uri).toBe('data:image/png;base64,cG5n');
    share.marks.update(picture, 'person', [{ id: 'question', kind: 'ellipse', rect: { x: 1, y: 2, width: 3, height: 4 },
        color: 'red', size: 'm' }]);
    await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch, undefined, share, 'automatic')).resolves.toEqual(original);
    await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch)).resolves.toMatchObject({
        result: { captureId: 'new-2' },
    });
    expect(share.marks.read()?.person.marks).toEqual([]);

    const drawn = share.marks.read()!.picture;
    share.marks.setPersonDrawing(true);
    share.marks.update(drawn, 'person', [{ id: 'point', kind: 'step', color: 'blue', size: 'm', at: { x: 5, y: 5 } }]);
    share.marks.setPersonDrawing(false);
    share.marks.didSendDrawing(share.marks.read()!.person);
    const arrow = { id: 'answer', kind: 'arrow', color: 'blue', size: 'm', from: { x: 100, y: 100 }, to: { x: 200, y: 200 } } as const;
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
        scope, target: { kind: 'capture', captureRef: drawn.id }, operations: [{ kind: 'mark.add', mark: arrow }],
    } })).toMatchObject({ status: 'replaced' });
    await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch, undefined, share, 'automatic'))
        .resolves.toMatchObject({ result: { captureId: drawn.id } });
    expect(dispatch).toHaveBeenCalledTimes(2);
    await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch)).resolves.toMatchObject({
        result: { captureId: 'new-3' },
    });
});

it.each(['query', 'held marked capture'] as const)('allows Computer input after consent for the same running source and a fresh %s', async (observation) => {
    const { feature, scope, attempt, pickerInput } = setup();
    const source = { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'display' } } as const;
    const see = await feature.reviewComputerShare({ source, access: 'see', title: 'Desk', processingDestination: 'Provider' },
        { sourceId: 'selected-source', accountLifetime: pickerInput.accountLifetime, signal: attempt.signal, allowUse: true }).share();
    if (!('marks' in see)) throw new Error('Expected the Computer share');
    const dispatch = vi.fn(async () => ({ ok: true as const, result: { status: 'queried' } }));
    await expect(feature.executeComputerAction('computer.input', {}, scope, dispatch)).resolves.toMatchObject({ errorCode: 'share_use_required' });
    const use = feature.reviewUseOfShare(see);
    expect(use).toMatchObject({ title: 'Desk', destination: 'Provider' });
    const upgraded = await use?.share();
    expect(upgraded).toBe(feature.readComputerShare());
    expect(upgraded).toMatchObject({ source, sourceId: see.sourceId, processingDestination: 'Provider', access: 'use' });
    if (!upgraded || !('marks' in upgraded)) throw new Error('Expected the upgraded Computer share');
    expect(see.signal.aborted).toBe(true);
    expect(await use?.share()).toBeNull();
    await expect(feature.executeComputerAction('computer.input', {}, scope, dispatch)).resolves.toMatchObject({ errorCode: 'observation_required' });
    expect(dispatch).not.toHaveBeenCalled();
    if (observation === 'query') {
        await feature.executeComputerAction('computer.query', {}, scope, dispatch);
    } else {
        const geometry = { captureWidth: 40, captureHeight: 30, nativeWidth: 80, nativeHeight: 60,
            originX: 0, originY: 0, scaleX: 2, scaleY: 2, crop: { x: 0, y: 0, width: 80, height: 60 } };
        feature.presentComputerCapture(upgraded, { ok: true, result: { status: 'captured', sourceId: upgraded.sourceId,
            target: source.target, provider: source.provider, captureId: 'new-picture', geometry,
            frame: { mimeType: 'image/png', base64: 'cG5n' } } });
        const picture = upgraded.marks.read()?.picture;
        if (!picture) throw new Error('Expected the new picture in the share viewer');
        upgraded.marks.update(picture, 'person', [{ id: 'button', kind: 'ellipse', rect: { x: 1, y: 2, width: 3, height: 4 },
            color: 'red', size: 'm' }]);
        await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch, undefined, upgraded, 'automatic'))
            .resolves.toMatchObject({ ok: true, result: { status: 'captured', captureId: picture.id } });
        expect(dispatch).not.toHaveBeenCalled();
    }
    await expect(feature.executeComputerAction('computer.input', {}, scope, dispatch)).resolves.toMatchObject({ ok: true });
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ sourceId: 'selected-source' }), expect.anything());
});

it('moves guidance onto a fresh picture and removes a mark from the held picture', () => {
    let draft: VoiceVisualBrowserPictureDraft | null = null;
    const { feature, disclose, scope, second } = setup({ readNavigation: () => 1, readDraft: () => draft, subscribe: () => () => {} });
    expect(disclose('second')?.share()).toBe(true);
    const viewer = feature.readBrowserPictures(scope, second)!;
    const present = (id: string, size = 1000, uri = `picture:${id}`) =>
        viewer.present({ id, uri, image: { width: size, height: size, scale: 1 } }, 1);
    const arrow = (id: string, x: number) => ({ id, kind: 'arrow' as const, from: { x: 0, y: 0 }, to: { x, y: 100 }, color: 'red' as const, size: 'm' as const });
    const apply = (captureRef: string, ...operations: ImageMarksOperationV1[]) => feature.executeComputerAnnotation({
        actionId: 'media.annotation.apply', input: { scope, target: { kind: 'capture', captureRef }, operations } });
    const shown = () => {
        const held = viewer.readGuidance(draft);
        return held && [held.picture.id, ...held.voice.marks.map(mark => `${mark.id}:${mark.kind === 'arrow' ? mark.to.x : ''}`)];
    };
    present('one');
    apply('one', { kind: 'mark.add', mark: arrow('save', 100) }, { kind: 'mark.add', mark: arrow('name', 200) });
    const held = viewer.readGuidance(null)!;
    present('two', 500);
    expect(apply('two', { kind: 'mark.update', mark: arrow('save', 100) })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['one', 'save:100', 'name:200']);
    expect(apply('two', { kind: 'mark.reorder', id: 'name', index: 0 })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['one', 'name:200', 'save:100']);
    expect(apply('two', { kind: 'mark.reorder', id: 'save', index: 0 })).toEqual({ status: 'replaced' });
    draft = { source: { ...held.picture.image, uri: held.picture.uri }, document: held.person };
    expect(apply('one', { kind: 'mark.update', mark: arrow('save', 300) })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['one', 'save:300', 'name:200']);
    expect(apply('two', { kind: 'mark.update', mark: arrow('save', 500) }))
        .toEqual({ status: 'unavailable', reason: 'annotation.targetUnavailable' });
    present('same-size-reflow');
    expect(apply('same-size-reflow', { kind: 'mark.update', mark: arrow('save', 500) }))
        .toEqual({ status: 'unavailable', reason: 'annotation.targetUnavailable' });
    expect(shown()).toEqual(['one', 'save:300', 'name:200']);
    present('same-picture', 1000, held.picture.uri);
    expect(apply('same-picture', { kind: 'mark.update', mark: arrow('save', 500) })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['one', 'save:500', 'name:200']);
    draft = null;
    present('two', 500);
    expect(apply('two', { kind: 'mark.update', mark: arrow('save', 600) })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['two', 'save:300', 'name:100']);
    present('three', 250);
    expect(apply('three', { kind: 'mark.remove', id: 'save' })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['two', 'name:100']);
    present('four', 500);
    expect(apply('four', { kind: 'mark.add', mark: arrow('name', 800) })).toEqual({ status: 'replaced' });
    expect(shown()).toEqual(['four', 'name:400']);
    present('five', 500);
    apply('five', { kind: 'mark.remove', id: 'name' });
    expect(shown()).toBeNull();
});

it('starts a recording without a length when the call names no operands', async () => {
    const { feature, scope, attempt, pickerInput } = setup();
    const source = { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'display' } } as const;
    const share = await feature.reviewComputerShare({ source, access: 'see', processingDestination: 'Provider' },
        { sourceId: 'selected-source', accountLifetime: pickerInput.accountLifetime, signal: attempt.signal }).share();
    if (!('marks' in share)) throw new Error('Expected the Computer share');
    const dispatch = vi.fn(async () => ({ ok: true as const, result: { status: 'started' } }));
    await expect(feature.executeComputerAction('computer.recording.start', null, scope, dispatch))
        .resolves.toEqual({ ok: true, result: { status: 'started' } });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'selected-source', destination: { kind: 'capture' } }),
        expect.anything());
});

it('closes native guidance when the Voice attempt ends while the source stays live', async () => {
    const { feature, attempt } = setup();
    const source = new AbortController();
    const invoke = vi.fn(async () => {});
    const release = vi.fn();
    const shown = await feature.showDesktopGuidance(invoke, {
        initial: { pictureKey: 'picture', bounds: [20, 40, 100, 200] },
        signal: source.signal,
        recordPoint: () => {},
        subscribe: () => release,
    }, { route: '/desktop/voice-guidance', releaseShortcut: 'Escape' });
    if (!shown.ok) throw new Error('Expected native guidance to open');

    attempt.abort();
    await expect(shown.close()).resolves.toMatchObject({ code: 'picture_retired' });
    expect(source.signal.aborted).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenLastCalledWith('desktop_native_overlay_close');
});

it('refuses cross-Account inventory and a tab that navigated after disclosure', () => {
    const { feature, pickerInput, disclose, readSelection, first, views } = setup();
    const listViews = vi.fn(pickerInput.listViews);
    expect(feature.readVoiceBrowserPicker({ ...pickerInput, listViews, accountLifetime: {
        ...pickerInput.accountLifetime, scope: { serverId: 'home', accountId: 'installed-custodian' },
    } })).toBeNull();
    expect(listViews).not.toHaveBeenCalled();
    const decision = disclose();
    views.set(first.key, { ...first, navigationGeneration: 2 });
    expect(decision?.share()).toBe(false);
    expect(readSelection()).toBeNull();
});

it('binds automation to the disclosed tab and requester with a null coding Session', async () => {
    const { feature, disclose, readSelection } = setup();
    const execute = vi.fn(async () => ({ ok: true as const }));
    expect(disclose('second')?.share()).toBe(true);
    const selection = readSelection();
    const call = { actionId: 'browser.automation.snapshot', actionRequestId: 'read', operands: { timeoutMs: 1000 }, selection };
    await expect(feature.executeBrowserAction(call, execute)).resolves.toEqual({ ok: true });
    expect(execute).toHaveBeenLastCalledWith('browser.automation.snapshot', expect.objectContaining({
        browserSessionId: 'browser', viewId: 'second', navigationGeneration: 1, requestedBy: 'agent',
        requesterRef: { kind: 'account', id: 'requester' },
    }), expect.objectContaining({
        surface: 'voice', authority: 'account_automation', expectedAccountId: 'requester', serverId: 'home',
        externalActionTarget: { kind: 'machine', machineId: 'shared-machine' }, defaultSessionId: null,
    }));
    expect(execute).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.not.objectContaining({ shareConsentGranted: true }));
    const write = { ...call, actionId: 'browser.automation.setValue', actionRequestId: 'write',
        operands: { timeoutMs: 1000, locator: 'input', value: 'Notes' } };
    await expect(feature.executeBrowserAction({ ...call, operands: { viewId: 'first' } }, execute))
        .resolves.toMatchObject({ errorCode: 'invalid_tool_call' });
    expect(execute).toHaveBeenCalledTimes(1);

    expect(disclose('second', 'use')?.share()).toBe(true);
    await expect(feature.executeBrowserAction(write, execute)).resolves.toMatchObject({ errorCode: 'tool_cancelled' });
    await expect(feature.executeBrowserAction({ ...write, selection: readSelection() }, execute)).resolves.toEqual({ ok: true });
    expect(execute).toHaveBeenLastCalledWith(write.actionId, expect.objectContaining({
        viewId: 'second', actionKind: 'setValue', payload: { locator: 'input', value: 'Notes' },
    }), expect.objectContaining({ authority: 'account_automation', shareConsentGranted: true }));
});

it('looks at the page the shared tab shows now, and changes only a page it has looked at', async () => {
    const { feature, disclose, readSelection } = setup();
    expect(disclose('second', 'use')?.share()).toBe(true);
    const settle = (before: number, after: number) => ({ ok: true as const, result: {
        v: 1, automationRequestId: 'request', status: 'succeeded', durationMs: 1, adapterKind: 'externalUrl', fidelity: 'cdp',
        trustedInput: true, navigationGenerationBefore: before, navigationGenerationAfter: after, controlEpochBefore: 0, controlEpochAfter: 0,
    } });
    const execute = vi.fn(async () => settle(1, 2));
    const call = (actionId: string, operands: Record<string, unknown>) => feature.executeBrowserAction(
        { actionId, actionRequestId: 'request', operands: { timeoutMs: 1000, ...operands }, selection: readSelection() }, execute);
    await call('browser.automation.navigate', { url: 'https://example.test/next' });
    /** The Machine's own rule: nothing runs for a page the tab no longer shows. */
    let shown = 2;
    execute.mockImplementation((async (_id: string, { navigationGeneration }: { navigationGeneration: number }) => navigationGeneration === shown
        ? settle(shown, shown) : { ok: false, errorCode: 'stale_navigation', error: 'stale_navigation',
            details: { ...settle(shown, shown).result, status: 'failed', errorCode: 'stale_navigation' } }) as never);
    const write = () => call('browser.automation.setValue', { locator: 'input', value: 'Notes' });
    await expect(write()).resolves.toMatchObject({ errorCode: 'stale_navigation' });
    await expect(write()).resolves.toMatchObject({ errorCode: 'stale_navigation' });
    await expect(call('browser.automation.snapshot', {})).resolves.toMatchObject({ ok: true });
    await expect(write()).resolves.toMatchObject({ ok: true });
    expect(execute).toHaveBeenLastCalledWith('browser.automation.setValue', expect.objectContaining({ navigationGeneration: 2 }), expect.anything());
});

it.each(['attempt', 'account', 'stop sharing'] as const)('retires the share on %s and drops a late observation', async (boundary) => {
    const { feature, disclose, readSelection, attempt, account } = setup();
    const decision = disclose();
    expect(decision?.share()).toBe(true);
    const selection = readSelection();
    let finish!: (result: { ok: true; result: string }) => void;
    const pending = new Promise<{ ok: true; result: string }>(resolve => { finish = resolve; });
    const result = feature.executeBrowserAction({
        actionId: 'browser.automation.snapshot', actionRequestId: 'read', operands: { timeoutMs: 1000 }, selection,
    }, () => pending);
    if (boundary === 'stop sharing' && selection) feature.clearVoiceVisualTarget(selection);
    if (boundary === 'attempt') attempt.abort();
    if (boundary === 'account') account.abort();
    expect(selection?.signal.aborted).toBe(true);
    expect(readSelection()).toBeNull();
    finish({ ok: true, result: 'private page text' });
    await expect(result).resolves.toMatchObject({ errorCode: 'tool_cancelled' });
    if (boundary !== 'stop sharing') expect(decision?.share()).toBe(false);
});
