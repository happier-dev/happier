// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest, PluginError } from '@happier-dev/plugin-sdk';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { ActionExecutionOptions, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/plugin-sdk/ui';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/plugin-sdk/ui/client';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { designActions } from '../actions/designActions.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { extractDesignEvidence } from '../sources/extractDesignEvidence.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';

function studioFixture(width: number) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('innerWidth', width);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status" role="status">Loading design work…</p><button id="retry" hidden>Retry</button><button id="more" hidden></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    const artifact = { artifactId: 'work', header: { kind: work.kind, title: 'Work' },
        ownerAccountId: 'owner', access: 'owner', body: JSON.stringify(work),
        revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 };
    const context = {
        surface: { mount: { kind: 'page' }, target: { kind: 'project', projectKey: 'project' },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        subPath: 'work/work', signal: lifetime.signal,
    };
    const discussions = { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
    return { root, lifetime, work, artifact, context, discussions,
        retry: root.querySelector<HTMLButtonElement>('#retry')! };
}

it.each([false, true])('mounts a full-height phone canvas at 390px (frozen: %s)', async frozen => {
    const { root, artifact, context, discussions } = studioFixture(390);
    const executeAction = vi.fn(async (id: string, _input: unknown, _options: unknown) => {
        if (id === 'artifact.get') return { artifact: frozen
            ? { ...artifact, access: 'view', header: { ...artifact.header, kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 } }
            : artifact };
        if (id === DESIGN_ACTION_IDS.commentsList) return discussions;
        throw new PluginError({ code: 'internal_error' });
    });
    await act(() => mountDesignPageFixture({ ...context, hostApi: { executeAction } }));
    const work = root.querySelector<HTMLElement>('#work')!;
    expect(work.querySelector('.dce-touch [aria-label="Design canvas"]')?.hasAttribute('data-readonly')).toBe(frozen);
    expect(work.style.position).toBe('fixed');
    expect(work.style.inset).toBe('0');
    expect(work.style.height).toBe('100%');
    expect(root.textContent).not.toContain('internal_error');
    if (frozen) {
        expect(executeAction.mock.calls).toEqual([['artifact.get', expect.anything(), expect.anything()]]);
        expect(root.querySelector('[role=alert]')).toBeNull();
    }
});

it('keeps the mounted canvas usable when background comments fail, and clears the alert after Retry', async () => {
    const { root, artifact, context, discussions, retry } = studioFixture(1440);
    let fail = true;
    const presentActionFailure = vi.fn(async (_failure: unknown) => ({
        reason: 'Design comments could not be loaded.', nextStep: null, technicalDetails: [],
    }));
    await act(() => mountDesignPageFixture({ ...context, hostApi: {
        version: () => ({ methods: ['presentActionFailure'] }),
        presentActionFailure,
        async executeAction(id: string) {
            if (id === 'artifact.get') return { artifact };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === DESIGN_ACTION_IDS.commentsList && !fail) return discussions;
            throw new PluginError({ code: 'internal_error' });
        },
    } }));
    expect(root.querySelector('.dce-studio [aria-label="Design canvas"]')).toBeTruthy();
    expect(presentActionFailure).toHaveBeenCalledWith({ ok: false, errorCode: 'internal_error' }, expect.anything());
    expect(root.querySelector('[role=alert]')?.textContent).toBe('Design comments could not be loaded.');
    expect(root.textContent).not.toContain('internal_error');
    expect(retry.hidden).toBe(false);
    fail = false;
    await act(async () => retry.click());
    expect(root.querySelector('[role=alert]')).toBeNull();
    expect(retry.hidden).toBe(true);
});

it('retries the same revision after a typed package transfer failure', async () => {
    const { root, context, work, artifact, discussions, retry } = studioFixture(1440);
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [], fontFaces: [] });
    const packed = { ...artifact, body: { mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
        sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) } };
    let fail = true;
    const request = vi.fn(async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
        if (operation.operation !== 'artifact.blob.read') return { kind: 'data', value: 'work' };
        return fail
            ? { kind: 'error', error: { code: 'content_unavailable', message: 'The Design package is unavailable.' } }
            : { kind: 'data', value: encodeBase64(bytes) };
    });
    await act(() => mountDesignPageFixture({
        ...context, subPath: undefined, launchInput: { artifactId: 'work', revision: packed.revision },
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request }),
        },
        hostApi: { replacePageLocation: async (subPath: string) => ({ subPath }),
            async executeAction(id: string) {
                if (id === 'artifact.get') return { artifact: packed };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === DESIGN_ACTION_IDS.commentsList) return discussions;
                throw new Error(id);
            },
        },
    }));
    expect(root.querySelector('[role=alert]')?.textContent).toContain('The Design package is unavailable.');
    expect(retry.hidden).toBe(false);
    fail = false;
    await act(async () => retry.click());
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(root.querySelector('[role=alert]')).toBeNull();
    expect(request.mock.calls.filter(([operation]) => operation.operation === 'artifact.blob.read').map(([op]) => op.arguments)).toEqual([
        [{ artifactId: 'work', revision: packed.revision }], [{ artifactId: 'work', revision: packed.revision }],
    ]);
});

it('reads preferences during a packaged Work transfer and reads its Project and comments once', async () => {
    const { root, context, work, artifact, discussions } = studioFixture(1440);
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [], fontFaces: [] });
    const packed = { ...artifact, header: { ...artifact.header, projectSourceId: 'source' },
        body: { mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
            sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) } };
    let start!: () => void;
    const transferStarted = new Promise<void>(resolve => { start = resolve; });
    let release!: () => void;
    const transfer = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    let transfers = 0;
    let beforeTransferSettled: string[] = [];
    await act(async () => {
        const mounted = mountDesignPageFixture({
            ...context,
            [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
                kind: 'available', acquireTransport: async () => ({ async request() {
                    transfers++;
                    start();
                    await transfer;
                    return { kind: 'data', value: encodeBase64(bytes) };
                } }),
            },
            hostApi: { async executeAction(id: string) {
                calls.push(id);
                if (id === 'artifact.get') return { artifact: packed };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'projects.sources.read') return { ok: true, source: {
                    id: 'source', revision: 1, name: 'Project', audience: [], createdByAccountId: 'owner', designBreakpoints: [768],
                } };
                if (id === DESIGN_ACTION_IDS.commentsList) return discussions;
                throw new Error(id);
            } },
        });
        await transferStarted;
        beforeTransferSettled = [...calls];
        release();
        await mounted;
    });
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(transfers).toBe(1);
    expect(calls).toEqual(['artifact.get', DESIGN_ACTION_IDS.settings, 'projects.sources.read', DESIGN_ACTION_IDS.commentsList]);
    expect(beforeTransferSettled).toEqual(['artifact.get', DESIGN_ACTION_IDS.settings]);
});

it('settles an unanswered package read when its hosted bridge disconnects', async () => {
    const { root, context, artifact, lifetime, retry } = studioFixture(390);
    const packed = { ...artifact, body: { mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
        sizeBytes: 1, sha256: computeSha256HexDigest(Uint8Array.of(0)) } };
    let startRead!: () => void;
    const readStarted = new Promise<void>(resolve => { startRead = resolve; });
    let settled = false;
    const mounted = mountDesignPageFixture({
        ...context,
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request: () => {
                startRead();
                return new Promise(() => {});
            } }),
        },
        hostApi: { executeAction: async () => ({ artifact: packed }) },
    }).then(() => { settled = true; });
    await readStarted;
    await act(async () => lifetime.abort('ui_host_bridge_disconnected'));
    expect(settled).toBe(true);
    await mounted;
    expect(root.querySelector('[role=alert]')?.textContent).toMatch(/connection/i);
    expect(retry.hidden).toBe(false);
});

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
    await act(() => mountDesignPageFixture(context));
    expect(root.querySelector('#status')?.textContent).toContain('Open a Design work');
    expect(subscribe).not.toHaveBeenCalled();

    await act(() => mountDesignPageFixture({ ...context, launchInput: { artifactId: 'work' } }));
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
    await act(() => mountDesignPageFixture({
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request }),
        },
        surface: { mount: { kind: 'page' }, target: { kind: 'project', projectKey: 'project' }, accountScope },
        subPath: 'work/work', signal: lifetime.signal, hostApi: { executeAction },
    }));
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
        if (id === 'artifact.list') return { items: ['First', 'Second'].map(artifactId => ({ artifactId, header: { title: artifactId } })) };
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
    await mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'session', sessionId: 'session', project: { projectKey: 'project' } },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        signal: lifetime.signal, hostApi: { executeAction },
    });
    expect(executeAction.mock.calls.map(([id]) => id)).toEqual(['artifact.list']);
    const [first, second] = root.querySelectorAll<HTMLButtonElement>('#works button');
    await act(async () => first!.click());
    expect(firstRequest?.aborted).toBe(false);
    await act(async () => second!.click());
    expect(firstRequest?.aborted).toBe(true);
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(executeAction.mock.calls.map(([id]) => id)).toEqual([
        'artifact.list', 'artifact.get', 'artifact.get', DESIGN_ACTION_IDS.settings, DESIGN_ACTION_IDS.commentsList,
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
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'project', projectKey: 'project' },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        subPath: 'work/original', signal: lifetime.signal,
        hostApi: { executeAction, replacePageLocation: async () => {} },
    }));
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

it.each([
    ['launched dark', 'dark'],
    ['launched light, then switched to dark', 'light'],
] as const)('M-3 keeps the Project Design tab and its Soul preview in the host colour scheme (%s), with no html.dark class', async (_, launch) => {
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
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    const evidence = extractDesignEvidence({ source: 'registry', locator: 'catalog/northstar', revision: 'a'.repeat(40),
        tokensCss: ':root{--paper:#F6F7EE;--ink:#1E2B25}.dark{--paper:#172820;--ink:#F6F7EE}', designMarkdown: '# Northstar' });
    const system = blendDesignSystem({ evidence: [evidence] }).system;
    const source = { id: 'source', revision: 3, name: 'Landing', audience: [], createdByAccountId: 'owner', attachments: [{
        purpose: 'design_system', ref: { kind: 'design_system', serverId: 'home', artifactId: 'system' },
        revision: { kind: 'pinned', bodyVersion: 1 } }] };
    const executeAction = vi.fn(async (id: string) => {
        if (id === 'artifact.list') return { items: [] };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'projects.sources.read') return { ok: true, source, canManage: true };
        if (id === 'artifact.get') return { artifact: { artifactId: 'system', header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Northstar Soul' },
            body: JSON.stringify(system), ownerAccountId: 'owner', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 1 } } };
        throw new Error(id);
    });
    // R3 12/13: the shell switched to dark after the guest launched light; the host pushes that through `watchContext`.
    let pushContext: ((surface: { colorScheme: 'light' | 'dark' }) => void) | undefined;
    const watchContext = vi.fn(async (listener: typeof pushContext) => { pushContext = listener; return { dispose: () => {} }; });
    const setColorScheme = (colorScheme: 'light' | 'dark') => act(async () => pushContext?.({ colorScheme }));
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, colorScheme: launch, accountScope: { serverId: 'home', accountId: 'owner' },
            target: { kind: 'project', projectKey: 'project', source: { serverId: 'home', source } } },
        signal: lifetime.signal, hostApi: { executeAction, watchContext },
    }));
    const papers = () => [...root.querySelectorAll<HTMLElement>('.dss-dsc .xs-app, .dss-dsc .xs-strip')]
        .map(sample => sample.style.getPropertyValue('--x-bg').toLowerCase());
    if (launch === 'light') {
        expect(papers()).toEqual(['#f6f7ee', '#f6f7ee']);
        await setColorScheme('dark');
    }
    expect(papers()).toEqual(['#172820', '#172820']);
    const preview = [...root.querySelectorAll('button')].find(item => item.textContent?.includes('Open preview'))!;
    await act(async () => preview.click());
    const selectedMode = () => [...root.querySelectorAll('[role="tablist"][aria-label="Specimen mode"] [aria-selected="true"]')].map(tab => tab.textContent);
    expect(selectedMode()).toEqual(['Dark']);
    await setColorScheme('light');
    expect(selectedMode()).toEqual(['Light']);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
});

it('H-R4-1 inserts a PNG through the own-Account Design image write, never a guest Artifact write that asks for approval', async () => {
    const { root, context, artifact, discussions } = studioFixture(1440);
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII='), char => char.charCodeAt(0));
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
        createObjectURL: () => 'blob:design-test-image',
        revokeObjectURL: () => {},
    }));
    const request = vi.fn(async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
        if (operation.operation === 'artifact.blob.stage') {
            return { kind: 'data', value: operation.arguments[0].uploadHandle };
        }
        if (operation.operation === 'artifact.blob.release') {
            return { kind: 'data', value: null };
        }
        throw new Error(`unexpected binary op: ${operation.operation}`);
    });
    const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
        if (id === 'artifact.get') return { artifact };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return discussions;
        if (id === DESIGN_ACTION_IDS.assetsAdd) {
            return { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, assetIds: ['asset'] };
        }
        if (id === DESIGN_ACTION_IDS.edit) {
            return { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 3 }, frameRevision: 2, rebased: false, createdIds: ['img-1'], inverse: [] };
        }
        throw new Error(`unexpected action: ${id} (${JSON.stringify(input)})`);
    });
    await act(() => mountDesignPageFixture({
        ...context,
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request }),
        },
        hostApi: { executeAction },
    }));
    const imageInput = root.querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
    expect(imageInput).toBeTruthy();
    const file = new File([png], 'hero.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => png.buffer });
    Object.defineProperty(imageInput, 'files', { value: [file], configurable: true });
    await act(async () => imageInput.dispatchEvent(new Event('change', { bubbles: true })));
    expect(request.mock.calls.some(([op]) => op.operation === 'artifact.blob.stage')).toBe(false);
    expect(executeAction.mock.calls.some(([id]) => id === 'artifact.update')).toBe(false);
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.assetsAdd, expect.objectContaining({
        ref: expect.objectContaining({ artifactId: 'work' }), mime: 'image/png', data: expect.any(String),
    }), expect.anything());
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.edit, expect.anything(), expect.anything());
});
