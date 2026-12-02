// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { designActions } from '../actions/designActions.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPage } from './mountDesignPage.js';

const { renderContext } = vi.hoisted(() => ({ renderContext: vi.fn() }));
vi.mock('@happier-dev/plugin-sdk/ui/client', () => ({ createPluginUiRenderContext: renderContext }));

it('does not subscribe to the mounted renderer in Session Details before Work opens', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const posted = vi.fn();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const surface = { target: { kind: 'session', sessionId: 'session' }, mount: { kind: 'page' },
        accountScope: { serverId: 'home', accountId: 'owner' } };
    const work = createPricingWork();
    const executeAction = async (id: string) => {
        if (id === 'artifact.get') return { artifact: { artifactId: 'work', header: { kind: work.kind, title: 'Work' },
            ownerAccountId: 'owner', access: 'owner', body: JSON.stringify(work),
            revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 } };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        throw new Error(id);
    };
    const context = { surface, signal: lifetime.signal, hostApi: { executeAction },
        [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: { subscribe, send: posted } };
    renderContext.mockResolvedValue(context);
    await act(mountDesignPage);
    expect(root.querySelector('#status')?.textContent).toContain('Open a Design work');
    expect(subscribe).not.toHaveBeenCalled();

    renderContext.mockResolvedValue({ ...context, launchInput: { artifactId: 'work' } });
    await act(mountDesignPage);
    expect(subscribe).toHaveBeenCalledOnce();
    expect(posted).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ready' }));
    await act(async () => lifetime.abort());
    expect(unsubscribe).toHaveBeenCalledOnce();
});

it('sends a media-bearing Studio edit through the same revision-bound Action as an agent', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    const frame = work.frames['pricing-page']!;
    frame.layerTree = importDesignHtml('<div>Original</div>');
    const checkout = work.frames.checkout!;
    checkout.layerTree = importDesignHtml('<div>Checkout</div>');
    const frameTextId = frame.layerTree.nodes[frame.layerTree.roots[0]!]!.children[0]!;
    const checkoutTextId = checkout.layerTree.nodes[checkout.layerTree.roots[0]!]!.children[0]!;
    const asset = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
    work.assets.push(asset.assetId);
    let bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [asset], fontFaces: [] });
    const revision = { headerVersion: 1, bodyVersion: 2 };
    let currentRevision = revision;
    const ref = { serverId: 'home', artifactId: 'work' };
    const artifact = () => ({ artifactId: ref.artifactId, header: { kind: work.kind, title: 'Packaged' },
        ownerAccountId: 'owner', access: 'owner', body: { mime: DESIGN_PACKAGE_MIME_V1,
            blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf', sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) },
        revision: currentRevision, seq: 1, createdAt: 1, updatedAt: 1 });
    const accountScope = { serverId: ref.serverId, accountId: 'owner' };
    const runEdit = (input: unknown) => designActions[DESIGN_ACTION_IDS.edit].run(input, {
        accountScope, signal: lifetime.signal, services: { actions: {
            async execute(action: string, value: unknown, options?: ActionExecutionOptions) {
                const transfer = options?.artifactBinaryTransfer;
                if (action === 'artifact.get') {
                    transfer?.opened?.(ref.artifactId, bytes);
                    return { artifact: artifact() };
                }
                if (action === 'artifact.update') {
                    const destination = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                    if (!('uploadHandle' in destination)) throw new Error('Expected the package upload handle');
                    const uploaded = transfer?.consume?.(destination);
                    if (!uploaded) throw new Error('The Artifact owner did not receive the package');
                    expect(destination.expectedRevision).toEqual(currentRevision);
                    bytes = uploaded.bytes;
                    currentRevision = { ...currentRevision, bodyVersion: currentRevision.bodyVersion + 1 };
                    return { artifactId: ref.artifactId, revision: currentRevision };
                }
                throw new Error(action);
            },
        } },
    } as unknown as PluginAccountActionContext);
    const request = vi.fn(async (operation: PluginHostedWebArtifactBinaryOperationV1) => ({ kind: 'data', value:
        operation.operation === 'artifact.blob.read' ? encodeBase64(bytes) :
            operation.operation === 'artifact.blob.stage' ? operation.arguments[0].uploadHandle : operation.arguments[0] }));
    const executeAction = vi.fn(async (id: string, input: unknown, _options: unknown) => {
        if (id === 'artifact.get') return { artifact: artifact() };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        if (id === DESIGN_ACTION_IDS.edit) return runEdit(input);
        throw new Error(id);
    });
    renderContext.mockResolvedValue({
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request }),
        },
        surface: { mount: { kind: 'page' }, target: { kind: 'project', projectKey: 'project' }, accountScope },
        subPath: 'work/work', signal: lifetime.signal, hostApi: { executeAction },
    });
    await act(mountDesignPage);
    await runEdit({ ref, expectedRevision: revision, frameId: checkout.frameId, expectedFrameRevision: checkout.frameRevision,
        mutationId: 'other-editor', operations: [{ op: 'set_text', nodeId: checkoutTextId, text: 'Remote checkout' }] });
    const placement = root.querySelector(`[data-dce-placement="${frame.frameId}:mobile"]`)!;
    const layer = placement.shadowRoot!.querySelector<HTMLElement>('[data-sc-layer]')!;
    await act(async () => {
        layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
        layer.textContent = 'Edited';
        layer.dispatchEvent(new FocusEvent('blur'));
    });
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.edit, expect.objectContaining({
        ref, expectedRevision: revision, frameId: frame.frameId,
        expectedFrameRevision: frame.frameRevision, operations: [{ op: 'set_text', nodeId: frameTextId, text: 'Edited' }],
    }), expect.anything());
    const saved = decodeDesignPackageV1(bytes);
    const committed = DesignWorkV1Schema.parse(JSON.parse(saved.snapshot));
    expect(committed.frames[checkout.frameId]).toMatchObject({ frameRevision: 3, layerTree: { nodes: expect.objectContaining({
        [checkoutTextId]: expect.objectContaining({ text: 'Remote checkout' }),
    }) } });
    expect(committed.frames[frame.frameId]).toMatchObject({ frameRevision: 4, layerTree: { nodes: expect.objectContaining({
        [frameTextId]: expect.objectContaining({ text: 'Edited' }),
    }) } });
    expect(saved.assets.get(asset.assetId)?.bytes).toEqual(asset.bytes);
    expect(request.mock.calls.map(([operation]) => operation.operation)).toEqual(['artifact.blob.read', 'artifact.blob.read']);
});

it('cancels the superseded Work open and starts follow-up reads only for the selected Work', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    let firstRequest: AbortSignal | undefined;
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string }, options: { signal: AbortSignal }) => {
        if (id === DESIGN_ACTION_IDS.list) return { items: ['First', 'Second'].map(artifactId => ({ artifactId, header: { title: artifactId } })) };
        if (id === 'artifact.get' && input.artifactId === 'First') {
            firstRequest = options.signal;
            return new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
            });
        }
        if (id === 'artifact.get') return { artifact: { artifactId: input.artifactId, header: { kind: work.kind, title: 'Second' },
            ownerAccountId: 'owner', access: 'owner', body: JSON.stringify(work), revision: { headerVersion: 1, bodyVersion: 2 },
            seq: 1, createdAt: 1, updatedAt: 1 } };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        throw new Error(id);
    });
    renderContext.mockResolvedValue({
        surface: { mount: { kind: 'page' }, target: { kind: 'session', sessionId: 'session', project: { projectKey: 'project' } },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        signal: lifetime.signal, hostApi: { executeAction },
    });
    await mountDesignPage();
    expect(executeAction.mock.calls.map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.list]);
    const [first, second] = root.querySelectorAll<HTMLButtonElement>('#works button');
    await act(async () => first!.click());
    expect(firstRequest?.aborted).toBe(false);
    await act(async () => second!.click());
    expect(firstRequest?.aborted).toBe(true);
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(executeAction.mock.calls.map(([id]) => id)).toEqual([
        DESIGN_ACTION_IDS.list, 'artifact.get', 'artifact.get', DESIGN_ACTION_IDS.settings, DESIGN_ACTION_IDS.commentsList,
    ]);
    expect(root.querySelector('#status')?.textContent).toBe('');
});

it('keeps only the active Figma import diagnostics and retires them with the page', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    let imports = 0;
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string }) => {
        if (id === 'artifact.get') return { artifact: { artifactId: input.artifactId, header: { kind: work.kind, title: 'Imported' },
            ownerAccountId: 'owner', access: 'owner', body: JSON.stringify(work), revision: { headerVersion: 1, bodyVersion: 2 },
            seq: 1, createdAt: 1, updatedAt: 1 } };
        if (id === DESIGN_ACTION_IDS.importFigma) {
            imports += 1;
            return { artifactId: `import-${imports}`, diagnostics: imports === 3 ? [] : [{ code: 'unsupported_gradient', sourceNodeId: `node-${imports}` }] };
        }
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        throw new Error(id);
    });
    renderContext.mockResolvedValue({
        surface: { mount: { kind: 'page' }, target: { kind: 'project', projectKey: 'project' },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        subPath: 'work/original', signal: lifetime.signal,
        hostApi: { executeAction, replacePageLocation: async () => {} },
    });
    await act(mountDesignPage);
    async function importFigma() {
        const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
        Object.defineProperty(input, 'files', { value: [{ name: 'design.json', text: async () => '{}' }], configurable: true });
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    }
    const diagnostics = () => [...root.querySelectorAll('li')].map(row => row.textContent)
        .filter(row => row?.startsWith('unsupported gradient'));
    await importFigma();
    expect(diagnostics()).toEqual(['unsupported gradient · node-1']);
    await importFigma();
    expect(diagnostics()).toEqual(['unsupported gradient · node-2']);
    await importFigma();
    expect(diagnostics()).toEqual([]);
    await importFigma();
    expect(diagnostics()).toEqual(['unsupported gradient · node-4']);
    await act(async () => lifetime.abort());
    expect(diagnostics()).toEqual([]);
});
