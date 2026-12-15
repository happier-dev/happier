// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { installHostedWebPluginUiHostApiClientBootstrap, type HostedWebPluginUiClientRealm } from '../../../../plugin-sdk/src/ui/hostedWebClientBootstrapCore.js';
import { DESIGN_ACTION_IDS, DESIGN_BLOCK_ACTION_IDS } from '../actions/designActionIds.js';
import { DesignSystemV1Schema } from '../artifacts/designSystemV1.js';
import { manifest, plugin } from '../manifest.js';
import { mountDesignPage } from './mountDesignPage.js';
import { DESIGN_HOME_ID } from './designPage.js';
import { createPricingWork } from '../testkit/pricingWork.js';

it('keeps the hosted Save draft through catalog retry, menu Escape and a pending failed save', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('innerWidth', 1440);
    const identity = { instanceId: 'save-library', mountNonce: 'studio' };
    vi.stubGlobal('parent', { postMessage() {} });
    vi.stubGlobal('__HAPPIER_UI_FRAME_BOOTSTRAP_V1__', { identity, frameOrigin: window.location.origin, hostOrigin: 'https://host.test' });
    expect(installHostedWebPluginUiHostApiClientBootstrap(window as unknown as HostedWebPluginUiClientRealm)).toBe(true);

    // jsdom has no dialog top layer. The production presenter still owns open, cancel and close.
    const dialog = HTMLDialogElement.prototype;
    const saved = ['showModal', 'close'].map(key => [key, Object.getOwnPropertyDescriptor(dialog, key)] as const);
    Object.defineProperties(dialog, {
        showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
        close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
    });
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    let cleanup = async () => {};
    onTestFinished(async () => {
        try { await cleanup(); }
        finally {
            root.remove();
            vi.unstubAllGlobals();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(dialog, key, descriptor);
                else Reflect.deleteProperty(dialog, key);
            }
        }
    });

    const accountScope = { serverId: 'home', accountId: 'designer' };
    const work = createPricingWork();
    let system = DesignSystemV1Schema.parse({ v: 1, kind: 'design_system.v1', designMarkdown: '# Northstar', tokenModes: [], provenance: [], specimens: [], assets: [] });
    let catalogFailed = false;
    let rejectSave: ((error: Error) => void) | undefined;
    let failSave = true;
    let revision = { headerVersion: 1, bodyVersion: 1 };
    const workHeader = { kind: work.kind, title: 'Pricing' };
    const systemHeader = { kind: system.kind, title: 'Northstar' };
    async function executeHostAction(id: string, value: unknown): Promise<JsonValue> {
        if (id === 'artifact.get') {
            const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
            return { artifact: { artifactId, revision: artifactId === 'work' ? { headerVersion: 1, bodyVersion: 1 } : revision,
                header: artifactId === 'work' ? workHeader : systemHeader, body: JSON.stringify(artifactId === 'work' ? work : system),
                access: 'owner', ownerAccountId: accountScope.accountId, seq: 1, createdAt: 1, updatedAt: 1 } };
        }
        if (id === 'artifact.list' && !catalogFailed) { catalogFailed = true; throw new PluginError({ code: 'unavailable', message: 'Library list offline' }); }
        if (id === 'artifact.list') return { items: [{ artifactId: 'northstar', access: 'owner', header: systemHeader }], nextCursor: null };
        if (id === 'artifact.update') {
            if (failSave) await new Promise<void>((_resolve, reject) => { rejectSave = reject; });
            const input = ArtifactActionInputSchemasV1[id].parse(value);
            expect(input.expectedRevision).toEqual(revision);
            if (!('body' in input) || typeof input.body !== 'string') throw new Error('Expected the inline System body');
            system = DesignSystemV1Schema.parse(JSON.parse(input.body));
            revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
            return { artifactId: 'northstar', revision };
        }
        if (id === 'discussion.list') return { v: 1, serverId: 'home', discussions: [], incomplete: false, nextCursor: null };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        throw new Error(id);
    }
    const runtime = await createPluginTestkit({
        manifest, module: plugin, services: { actions: { execute: executeHostAction } as ActionsService },
    });
    cleanup = () => runtime.dispose();
    const surface = createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: DESIGN_HOME_ID }, container: 'appPage' },
        target: { kind: 'app' }, accountScope, reducedMotion: true,
    });
    const ui = await createPluginUiTestkit({
        identity, authorPlugin: { id: manifest.id, version: manifest.version }, surface: () => null,
        surfaceContext: surface, adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { async executeAction({ action, input }): Promise<JsonValue> {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === DESIGN_BLOCK_ACTION_IDS.list || id === DESIGN_BLOCK_ACTION_IDS.put) {
                return runtime.invokeAction(id, input ?? {}, { surface: 'ui', accountScope });
            }
            return executeHostAction(id, input);
        } },
    });
    cleanup = async () => {
        try { await act(async () => ui.dispose()); }
        finally { await runtime.dispose(); }
    };
    await act(() => mountDesignPage({ ...ui.context, subPath: 'work/work' }));
    expect(root.querySelector('#work')?.hasAttribute('data-design-open'), root.querySelector('#status')?.textContent ?? '').toBe(true);
    const press = async (container: ParentNode, name: string) => {
        const button = [...container.querySelectorAll<HTMLElement>('button,[role="button"],[role="menuitem"]')]
            .find(element => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name);
        expect(button, name).toBeDefined();
        await act(async () => button!.click());
    };
    async function openSave() {
        await press(root, 'Actions for Hero');
        await press(root, 'Save to library…');
        const opened = root.querySelector<HTMLDialogElement>('dialog[open][aria-label="Save to library"]');
        expect(opened, 'Save to library opens a shared modal').not.toBeNull();
        return opened!;
    }
    const dismissed = await openSave();
    expect(dismissed.querySelector('[role="alert"]')?.textContent).toContain('Library list offline');
    await press(dismissed, 'Retry');
    await press(dismissed, 'Save to: Northstar');
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => dismissed.querySelector('[aria-label="Save to"][role="dialog"]')!.dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(dismissed.open).toBe(true);
    const title = dismissed.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Uncommitted title');
        title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(title.value).toBe('Uncommitted title');
    await act(async () => dismissed.dispatchEvent(new Event('cancel', { cancelable: true })));
    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(revision.bodyVersion).toBe(1);
    const reopened = await openSave();
    const reopenedTitle = reopened.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    expect(reopenedTitle?.value).toBe('Hero');
    await act(async () => reopenedTitle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(rejectSave).toBeDefined();
    await act(async () => reopened.dispatchEvent(new Event('cancel', { cancelable: true })));
    expect(reopened.open).toBe(true);
    await act(async () => rejectSave!(new PluginError({ code: 'unavailable', message: 'Save offline' })));
    expect(reopened.querySelector('[role="alert"]')?.textContent).toContain('Save offline');
    expect(reopenedTitle.value).toBe('Hero');
    failSave = false;
    await act(async () => reopenedTitle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(system.blocks?.map(block => block.title)).toEqual(['Hero']);
    expect(revision.bodyVersion).toBe(2);
    expect(root.querySelector('dialog[open]')).toBeNull();
});
