// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { DiscussionCreateInputV1Schema, DiscussionReadResultV1Schema, type ActionExecutionOptions, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginHostedWebArtifactBinaryOperationV1, ResourceSubscriptionEvent } from '@happier-dev/plugin-sdk/ui';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/plugin-sdk/ui/client';

import french from '../i18n/fr.json';
import { DESIGN_STUDIO_ID, DESIGN_DETAILS_ID } from './designPage.js';
import { designRepoBuildArtifactId } from '../artifacts/designRepoBuildSource.js';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_ACTION_IDS, DESIGN_BLOCK_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { designActions } from '../actions/designActions.js';
import { DESIGN_BUILD_INSTRUCTION } from '../actions/designBuildInstruction.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { extractDesignEvidence } from '../sources/extractDesignEvidence.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';
import { insertChoice, openInsertPanel } from '../testkit/insertPanel.js';
import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { createDesignMixFixture, parentMessageRef, revision, selection } from '../../testkit/designMixFixture.js';
import { DesignProposalCreateResultSchema } from '../actions/designProposalContracts.js';
import { buildDesignCommentParts } from './editor/designCollaboration.js';

/** The Project facts the native Project tab passes when it opens a Work in the Studio. */
const STUDIO_PROJECT = { project: { projectKey: 'project', name: 'Project' } };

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
        surface: createSurfaceContextFixture({ mount: { kind: 'page' }, target: { kind: 'app' },
            accountScope: { serverId: 'home', accountId: 'owner' }, colorScheme: 'light' }),
        launchInput: STUDIO_PROJECT, subPath: 'work/work', signal: lifetime.signal,
    };
    const discussions = { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
    return { root, lifetime, work, artifact, context, discussions,
        retry: root.querySelector<HTMLButtonElement>('#retry')! };
}

it.each([
    { localId: DESIGN_STUDIO_ID, container: 'appPage', target: { kind: 'app' } },
    { localId: DESIGN_DETAILS_ID, container: 'detailsTab', target: { kind: 'session', sessionId: 'session' } },
] as const)('uses the host language for French accessible names in $container', async ({ localId, container, target }) => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const previousLanguage = document.documentElement.lang;
    document.documentElement.lang = 'en';
    vi.resetModules();
    const sdk = await import('@happier-dev/plugin-sdk/ui/client');
    const { setDesignTranslations } = await import('./designText.js');
    const readWork = vi.fn(() => ({ artifact }));
    const hostApi = {
        async executeAction(id: string) {
            if (id === 'artifact.get') return readWork();
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return discussions;
            throw new Error(id);
        },
        publishCurrentUiContext: () => {},
        watchResource: async () => ({ dispose: () => {} }),
    } satisfies Partial<PluginUiHostApi>;
    const hostedContext = vi.spyOn(sdk, 'createPluginUiRenderContext').mockResolvedValue({
        ...context,
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' },
        surface: createSurfaceContextFixture({
            ...context.surface, target, locale: 'fr', translations: french,
            mount: { kind: 'destination', destination: { pluginId: DESIGN_PLUGIN_ID, localId }, container },
        }),
        hostApi: hostApi as PluginUiHostApi,
    });
    try {
        await act(async () => {
            await import('./hosted-web/design-page/entry.js');
            await vi.waitFor(() => expect(readWork).toHaveBeenCalled());
        });
        const canvas = root.querySelector('[aria-label="Canevas de design"]');
        expect(canvas).not.toBeNull();
        expect(canvas?.closest('[lang]')?.getAttribute('lang')).toBe('fr');
    } finally {
        hostedContext.mockRestore();
        setDesignTranslations(createSurfaceContextFixture());
        document.documentElement.lang = previousLanguage;
    }
});

it.each(['rest', 'stop', 'first save', 'activation', 'activation after lookup failure', 'focus', 'known Built'] as const)('tracks the Studio build across %s', async transition => {
    const returns = transition === 'activation' || transition === 'activation after lookup failure' || transition === 'focus';
    const activity = { active: true };
    let contextChanged: ((surface: ReturnType<typeof createSurfaceContextFixture>) => void) | undefined;
    const { root, context, lifetime, artifact, discussions, work } = studioFixture(1440);
    const frameId = Object.keys(work.frames)[0]!;
    const record = { kind: 'happier.design/design-build', id: artifact.artifactId };
    let accepted = { sessionId: 'build-session', createdAt: 2, serverId: 'home' };
    const openNewSession = vi.fn(async (_seed: Parameters<PluginUiHostApi['openNewSession']>[0]) => {});
    const openSideChat = vi.fn(async () => {});
    let working = true;
    let stopped = false;
    let numbers = transition === 'known Built' ? [1] : [];
    let joined = false;
    let sessionChanged: (() => void) | undefined;
    let builtChanged: ((event: ResourceSubscriptionEvent) => void) | undefined;
    const find = vi.fn(async (query: unknown) => {
        if (!joined && transition === 'activation after lookup failure') throw new Error('Session list unavailable');
        const requested = query as { serverId: string; record: typeof record };
        const sent = openNewSession.mock.calls[0]?.[0].record;
        return { status: 'ready', nextCursor: null, sessions:
            joined && sent && requested.serverId === 'home' && requested.record.kind === sent.kind && requested.record.id === sent.id ? [accepted] : [] };
    });
    const mount = (signal: AbortSignal) => act(() => mountDesignPageFixture({
        ...context, signal, activity,
        hostApi: {
            openNewSession, openSideChat,
            async watchContext(listener: NonNullable<typeof contextChanged>) {
                contextChanged = listener;
                return { dispose() {} };
            },
            replacePageLocation: async (subPath: string) => ({ subPath }),
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify({
                builds: numbers.map(number => ({ number, createdAt: 3, bytes: 42, author: { kind: 'person', accountId: 'owner' } })),
            })) }; },
            async watchResource(resource: { input: { includeDesignBuilds?: true } }, listener: (event: ResourceSubscriptionEvent) => void) {
                if (resource.input.includeDesignBuilds) builtChanged = listener;
                return { dispose() {} };
            },
            async executeAction(id: string, input: unknown) {
                if (id === 'artifact.get') return { artifact };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                if (id === SIDE_CHAT_ACTION_IDS.list) return find(input);
                if (id === DESIGN_ACTION_IDS.builtRead) return { number: 1, manifest: {
                    v: 1, author: { kind: 'person', accountId: 'owner' }, design: { serverId: 'home', artifactId: 'work' },
                    selection: { kind: 'revision', revision: artifact.revision }, source: { workFolder: '/work/shop' },
                    views: [{ id: 'desktop', frameId, viewportId: 'desktop', modeId: 'light', missing: { built: 'No picture' } }],
                } };
                throw new Error(id);
            },
            async readSession(id: string) {
                if (stopped) return null;
                return { agent: { displayName: 'Claude' }, workStatus: { bucket: working && id === accepted.sessionId ? 'working' : 'idle' } };
            },
            async watchSession(_id: string, changed: () => void) { sessionChanged = changed; return { dispose() {} }; },
        },
    }));
    const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
    const press = async (label: string) => act(async () => { const found = button(label); expect(found, label).toBeDefined(); found!.click(); });
    await mount(lifetime.signal);
    await press(transition === 'known Built' ? 'Built 1' : 'Built');
    const setActive = async (active: boolean) => act(async () => {
        activity.active = active;
        expect(contextChanged).toBeDefined();
        contextChanged?.(context.surface);
    });
    if (transition === 'known Built') {
        expect(root.querySelector('section[aria-label="Built 1"]')).not.toBeNull();
        await setActive(false);
        await setActive(true);
        expect(find).not.toHaveBeenCalled();
        return;
    }
    await press('Build this');
    expect(openNewSession.mock.calls[0]?.[0]).toMatchObject({ record });
    expect(find).toHaveBeenCalledExactlyOnceWith({ serverId: 'home', record });
    if (returns) {
        expect(root.textContent).toContain('Nothing built yet');
        if (transition !== 'focus') await setActive(false);
        joined = true; // Send joins the record of the seed the real Design page opened.
        expect(root.textContent).toContain('Nothing built yet');
        if (transition === 'focus') await act(async () => window.dispatchEvent(new Event('focus')));
        else await setActive(true);
    } else {
        joined = true;
        await act(async () => lifetime.abort());
        root.querySelector('#work')!.replaceChildren();
        const next = new AbortController();
        onTestFinished(async () => act(async () => next.abort()));
        find.mockClear();
        await mount(next.signal);
        await press('Built');
    }
    expect(root.textContent).toContain('Claude is building it');
    expect(button('Build this')).toBeUndefined();
    await press('See it work');
    expect(openSideChat).toHaveBeenCalledWith({ kind: 'existing', serverId: 'home', sessionId: accepted.sessionId, record: null }, expect.anything());
    if (returns) {
        await setActive(false);
        await setActive(true);
        expect(find).toHaveBeenCalledTimes(2);
        return;
    }
    if (transition === 'first save') {
        numbers = [1];
        await act(async () => builtChanged?.({ kind: 'invalidated' } as ResourceSubscriptionEvent));
        expect(root.querySelector('section[aria-label="Built 1"]')).not.toBeNull();
    } else {
        working = false;
        stopped = transition === 'stop';
        await act(async () => sessionChanged?.());
        expect(root.textContent).toContain('Nothing built yet');
        expect(button('Build this')).toBeDefined();
    }
    expect(root.textContent).not.toContain('Claude is building it');
    expect(find).toHaveBeenCalledExactlyOnceWith({ serverId: 'home', record });
    if (transition === 'rest') {
        // The person sends the first build to another Session after the first one came to rest without a Built.
        accepted = { sessionId: 'second-session', createdAt: 3, serverId: 'home' };
        working = true;
        await act(async () => window.dispatchEvent(new Event('focus')));
        expect(root.textContent).toContain('Claude is building it');
        await press('See it work');
        expect(openSideChat).toHaveBeenLastCalledWith({ kind: 'existing', serverId: 'home', sessionId: 'second-session', record: null }, expect.anything());
    }
});

function builtHistorySummary(numbers: readonly number[]) {
    const readResource: PluginUiHostApi['readResource'] = async resource => {
        expect(resource).toEqual({ hostRead: 'artifact.get', input: { artifactId: 'work', includeDesignBuilds: true } });
        const builds = numbers.map(number => ({ number, createdAt: number, bytes: 42, author: { kind: 'person', accountId: 'owner' } }));
        return { bytes: new TextEncoder().encode(JSON.stringify({ builds })), contentType: 'application/json', digest: 'sha256:test' };
    };
    return vi.fn(readResource);
}

it.each([
    { subPath: 'work/work/built/5/home/phone', launchInput: { built: { number: 8 } }, number: 5, viewId: 'phone' },
    { subPath: 'work/work', launchInput: { built: { number: 8 } }, number: 8, viewId: 'desktop' },
    { subPath: 'work/work', launchInput: { built: { number: 8, frameId: 'judged-frame' } }, number: 8, viewId: 'phone' },
    { subPath: 'work/work', launchInput: { built: { number: 8, frameId: 'missing-frame' } }, number: 8, viewId: 'desktop' },
])('opens Built $number and the $viewId comparison from $subPath with $launchInput', async ({ subPath, launchInput, number, viewId }) => {
    const { root, artifact, context, discussions, work } = studioFixture(1440);
    const frameId = Object.keys(work.frames)[0]!;
    const reads: unknown[] = [];
    const readResource = builtHistorySummary([8, 5]);
    const stored = () => ({ mime: 'image/png', sizeBytes: 3, sha256: 'a'.repeat(64), blobId: crypto.randomUUID() });
    const size = { width: 1440, height: 900 };
    const views = ['desktop', 'phone'].map(id => ({
        id, frameId: id === 'phone' ? 'judged-frame' : frameId, viewportId: id, modeId: 'light', label: id, reference: stored(), built: stored(),
    }));
    await act(() => mountDesignPageFixture({
        ...context,
        subPath, launchInput,
        hostApi: {
            openSurface: async () => {},
            readResource,
            async executeAction(id: string, input: { number: number; picture?: { viewId: string; kind: string } }) {
                if (id === 'artifact.get') return { artifact };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                if (id !== DESIGN_ACTION_IDS.builtRead) throw new Error(id);
                reads.push([input.number, input.picture]);
                if (input.picture) return { picture: { data: 'AA==', mime: 'image/png' } };
                return { number: input.number, manifest: {
                    v: 1, design: { serverId: 'home', artifactId: 'work' }, author: { kind: 'person', accountId: 'owner' },
                    selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, source: { workFolder: '/work/shop' },
                    views: views.map(view => ({ ...view,
                        reference: { ...view.reference, ...size }, built: { ...view.built, ...size, capture: { kind: 'browser' } },
                    })),
                } };
            },
        },
    }));
    await act(async () => vi.waitFor(() => {
        expect(root.querySelector(`section[aria-label="Built ${number}"]`)).not.toBeNull();
        expect(readResource).toHaveBeenCalledTimes(1);
        expect(reads).toEqual([
            [number, undefined],
            [number, { viewId, kind: 'reference' }],
            [number, { viewId, kind: 'built' }],
        ]);
    }));
});

it.each(['missing-design', 'deleted-build', 'deleted-newest', 'wrong-home'] as const)('opens a saved Built location: %s', async state => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const calls: string[] = [];
    const exactBuiltReads: unknown[] = [];
    const readResource = builtHistorySummary(state === 'deleted-newest' ? [1] : [3]);
    await act(() => mountDesignPageFixture({
        ...context,
        subPath: state === 'wrong-home' ? 'work/work/built/2/other-home' : 'work/work/built/2/home',
        hostApi: {
            openSurface: async () => {},
            readResource,
            async executeAction(id: string, input: unknown) {
                calls.push(id);
                if (id === 'artifact.get') return { artifact: state === 'missing-design' ? null : artifact };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                if (id === DESIGN_ACTION_IDS.builtRead) {
                    exactBuiltReads.push(input);
                    if (state === 'deleted-newest') throw new PluginError({ code: 'artifact_design_build_deleted' });
                }
                throw new Error(id);
            },
        },
    }));
    if (state === 'wrong-home') {
        expect(calls).toEqual([]);
        expect(readResource).not.toHaveBeenCalled();
        expect(root.querySelector('#work')?.textContent).toBe('');
        expect(root.querySelector('img')).toBeNull();
        return;
    }
    expect(calls).toContain('artifact.get');
    if (state === 'missing-design') {
        expect(root.querySelector('#status')?.textContent).toContain('This design could not be found');
        expect(root.querySelector('#work')?.textContent).toBe('');
        expect(root.querySelector('img')).toBeNull();
        expect(readResource).not.toHaveBeenCalled();
        expect(exactBuiltReads).toEqual([]);
    } else {
        await vi.waitFor(() => expect(root.textContent).toContain('Built 2 was deleted'));
        expect(readResource).toHaveBeenCalledTimes(1);
        expect(exactBuiltReads).toEqual(state === 'deleted-newest'
            ? [{ designArtifactRef: { kind: 'artifact', serverId: 'home', artifactId: 'work' }, number: 2 }]
            : []);
    }
});

it.each(['comment', 'view', 'edit'] as const)('shows the effective Studio controls for %s access', async access => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const find = vi.fn(async () => ({ status: 'ready', sessions: [], nextCursor: null }));
    await act(() => mountDesignPageFixture({
        ...context,
        hostApi: {
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify({ builds: [] })) }; },
            async watchResource() { return { dispose() {} }; },
            async readSession() { return null; },
            async watchSession() { return { dispose() {} }; },
            async executeAction(id: string) {
                if (id === 'artifact.get') return { artifact: { ...artifact, access } };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                if (id === SIDE_CHAT_ACTION_IDS.list) return find();
                throw new Error(id);
            },
        },
    }));
    const canvas = root.querySelector('[aria-label="Design canvas"]');
    expect(canvas?.hasAttribute('data-readonly')).toBe(access !== 'edit');
    const copy = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Copy to');
    expect(Boolean(copy)).toBe(access !== 'edit');
    if (access === 'edit') expect(find).toHaveBeenCalledOnce();
    else {
        expect(find).not.toHaveBeenCalled();
        expect([...root.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('Build this');
        expect(root.querySelector('[role=alert]')).toBeNull();
    }
});

it('enables canvas Undo when a directly shared Design reopens on a save attributed to the viewer’s Agent', async () => {
    const { root, artifact, context, discussions, work } = studioFixture(1440);
    let revisionListener: ((event: ResourceSubscriptionEvent) => void) | undefined;
    let current = { ...artifact, access: 'edit', ownerAccountId: 'collaborator', storageMode: 'e2ee' };
    await act(() => mountDesignPageFixture({
        ...context,
        hostApi: {
            version: () => ({ methods: ['readResource', 'watchResource'] }),
            async executeAction(id: string) {
                if (id === 'artifact.get') return { artifact: current };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                throw new Error(id);
            },
            async watchResource(resource: { hostRead: string; input: { artifactId?: string } }, listener: (event: ResourceSubscriptionEvent) => void) {
                if (resource.hostRead === 'artifact.get' && resource.input.artifactId === artifact.artifactId) revisionListener = listener;
                return { dispose() {} };
            },
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify(current.revision)) }; },
        },
    }));
    const undo = () => root.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
    expect(undo().disabled).toBe(true);

    const frameId = 'pricing-page';
    const layer = work.frames[frameId]!.layerTree.nodes[layerIdByName(work, frameId, 'Start a Team')];
    if (layer?.kind !== 'element') throw new Error('Expected the pricing text layer');
    const changed = editDesignWorkLayers(work, frameId, [{ op: 'set_text', nodeId: layer.children[0]!, text: 'Start here' }], 2);
    const saved = {
        ...current, revision: { headerVersion: 1, bodyVersion: 2 },
        body: JSON.stringify(changed.work),
        provenance: { savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'side-chat' } },
    };
    current = saved;
    await act(async () => {
        revisionListener!({ version: 1, subscriptionId: 'work', kind: 'invalidated', digest: `sha256:${'a'.repeat(64)}` });
    });
    expect(undo().disabled).toBe(false);
});

it.each(['key_not_held', 'plain_account'] as const)('handles a shared Work refusal for %s', async reason => {
    const { root, artifact, context, discussions, retry } = studioFixture(1440);
    const waiting = reason === 'key_not_held';
    const words = waiting ? 'Waiting for access' : 'Encryption must be turned on';
    let readable = false;
    let reads = 0;
    const watches: { listener: (event: ResourceSubscriptionEvent) => void; signal: AbortSignal }[] = [];
    await act(() => mountDesignPageFixture({
        ...context,
        launchInput: { signedInLink: true },
        hostApi: {
            version: () => ({ methods: ['presentActionFailure', 'watchResource'] }),
            async presentActionFailure() { return { reason: words, nextStep: null, technicalDetails: [] }; },
            async executeAction(id: string) {
                if (id === 'artifact.get') {
                    reads++;
                    if (!readable) throw new PluginError({
                        code: waiting ? 'content_unavailable' : 'recipient_key_unavailable', details: { reason },
                    });
                    return { artifact: { ...artifact, access: 'view' } };
                }
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                throw new Error(id);
            },
            async watchResource(resource: unknown, listener: (event: ResourceSubscriptionEvent) => void, options: { signal: AbortSignal }) {
                if (JSON.stringify(resource) === JSON.stringify({ hostRead: 'artifact.get', input: { artifactId: 'work', includeContentAvailability: true } })) {
                    watches.push({ listener, signal: options.signal });
                }
                return { dispose() {} };
            },
        },
    }));
    expect(root.querySelector('#status')?.textContent).toBe(words);
    expect(retry.hidden).toBe(false);
    expect(reads).toBe(1);
    expect(watches).toHaveLength(waiting ? 1 : 0);

    await act(() => retry.click());
    expect(root.querySelector('#status')?.textContent).toBe(words);
    expect(reads).toBe(2);
    if (!waiting) {
        expect(watches).toHaveLength(0);
        return;
    }
    const [retired, active] = watches;
    expect(retired?.signal.aborted).toBe(true);
    expect(active?.signal.aborted).toBe(false);
    const invalidated: ResourceSubscriptionEvent = {
        version: 1, subscriptionId: 'work', kind: 'invalidated', digest: `sha256:${'a'.repeat(64)}`,
    };
    await act(() => retired!.listener(invalidated));
    expect(reads).toBe(2);

    readable = true;
    await act(() => active!.listener(invalidated));
    expect(root.querySelector('[data-design-open]')).not.toBeNull();
    expect(retry.hidden).toBe(true);
    expect(active?.signal.aborted).toBe(true);
    expect(reads).toBe(3);
});

it.each(['work', 'preview', 'signed-in link'] as const)('mounts a full-height phone canvas at 390px for %s', async origin => {
    const { root, artifact, context, discussions } = studioFixture(390);
    const frozen = origin === 'preview';
    const executeAction = vi.fn(async (id: string, _input: unknown, _options: unknown) => {
        if (id === 'artifact.get') return { artifact: frozen
            ? { ...artifact, access: 'view', header: { ...artifact.header, kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 } }
            : artifact };
        if (id === 'discussion.list') return discussions;
        throw new PluginError({ code: 'internal_error' });
    });
    await act(() => mountDesignPageFixture({ ...context,
        launchInput: origin === 'signed-in link' ? { signedInLink: true } : context.launchInput,
        hostApi: { executeAction },
    }));
    const work = root.querySelector<HTMLElement>('#work')!;
    expect(work.querySelector('.dce-touch [aria-label="Design canvas"]')?.hasAttribute('data-readonly')).toBe(origin !== 'work');
    expect(work.style.position).toBe('fixed');
    expect(work.style.inset).toMatch(/^0(?:px)?$/u);
    expect(work.style.height).toBe('100%');
    expect(root.textContent).not.toContain('internal_error');
    if (frozen) {
        expect(executeAction.mock.calls).toEqual([['artifact.get', expect.anything(), expect.anything()]]);
        expect(root.querySelector('[role=alert]')).toBeNull();
    }
});


it.each([
    { width: 1440, access: 'owner' },
    { width: 390, access: 'view' },
])('shows posted replies in an existing System thread and opens new comments at $width px', async ({ width, access }) => {
    const { root, lifetime, artifact, context } = studioFixture(width);
    const home = await createDesignMixFixture();
    onTestFinished(() => home.dispose());
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
        tokenModes: [], provenance: [], assets: [], specimens: [],
    };
    const anchor = { kind: 'canvas', canvas: { ref: { serverId: 'home', artifactId: 'system' }, revision: artifact.revision } };
    const existingThread = await home.executeNative('discussion.create', {
        creationLocalId: 'existing-thread', title: 'Accent colours', anchor,
        firstMessage: { localId: 'existing-comment', content: { v: 1, parts: [{ t: 'text', text: 'Can we soften the accent?' }] } },
    }) as { discussion: { id: string }; firstMessage: { id: string } };
    const reply = await home.executeNative('discussion.reply', {
        discussionId: existingThread.discussion.id, replyTarget: { kind: 'message', messageId: existingThread.firstMessage.id },
        localId: 'existing-reply', content: { v: 1, parts: [{ t: 'text', text: 'Try the lighter blue.' }] },
    }) as { message: { id: string } };
    const executeAction = vi.fn(async (id: string, input: Parameters<typeof home.executeNative>[1]) => {
        if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: 'system', access, storageMode: 'plain',
            header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
        return home.executeNative(id, input);
    });
    await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system', surface: { ...context.surface, accountEncryptionMode: 'e2ee' },
        launchInput: access === 'view' ? { signedInLink: true } : undefined, hostApi: { executeAction },
    }));
    expect(executeAction.mock.calls.map(([id]) => id)).not.toContain('discussion.list');
    await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')!.click());
    const existing = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Can we soften the accent?'));
    expect(existing).toBeDefined();
    const sheet = existing!.closest('.dce')!;
    await act(async () => existing!.click());
    expect(sheet.textContent).toContain('Try the lighter blue.');
    expect(sheet.textContent).toContain("This Design isn't encrypted");
    const replyText = 'I can update the accent this afternoon.';
    const replyDraft = sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(replyDraft, replyText);
        replyDraft.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const postReply = [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Post comment')!;
    await act(async () => postReply.click());
    expect(sheet.querySelector('.dce-thread .msgs')?.textContent).toContain(replyText);
    const back = sheet.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!;
    await act(async () => back.click());
    const add = [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Add a comment')!;
    await act(async () => add.click());
    const draft = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'Keep the dark accent on the footer.');
        draft.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const post = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Post comment')!;
    await act(async () => post.click());
    expect(root.textContent).toContain('Keep the dark accent on the footer.');
    expect(root.textContent).toContain("This Design isn't encrypted");
    // The address carried by a notice opens the thread and the specific reply without pressing Comment.
    await act(async () => lifetime.abort());
    root.remove();
    const focused = studioFixture(width);
    await act(() => mountDesignPageFixture({ ...focused.context, surface: { ...focused.context.surface, accountEncryptionMode: 'e2ee' },
        subPath: `system/system/comment/home/${existingThread.discussion.id}/${reply.message.id}`, hostApi: { executeAction },
    }));
    expect(focused.root.querySelector('[data-focused-comment]')?.textContent).toContain('Try the lighter blue.');
    expect(focused.root.textContent).toContain("This Design isn't encrypted");
});

it('lets signed-in readers toggle a System comment reaction and reopen its count', async () => {
    const home = await createDesignMixFixture();
    onTestFinished(() => home.dispose());
    const owner = studioFixture(1440);
    const ref = { serverId: 'home', artifactId: 'system' };
    const thread = await home.executeNative('discussion.create', {
        creationLocalId: 'system-thread', title: 'Accent colours',
        anchor: { kind: 'canvas', canvas: { ref, revision: owner.artifact.revision } },
        firstMessage: { localId: 'first', content: { v: 1, parts: [{ t: 'text', text: 'Can we soften the accent?' }] } },
    }) as { discussion: { id: string }; firstMessage: { id: string } };
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
        tokenModes: [], provenance: [], assets: [], specimens: [],
    };
    const facts = new Set<string>();
    const notify = vi.fn<PluginUiHostApi['notify']>(async () => {});
    const emoji = { kind: 'unicode', emoji: '👍' } as const;
    const reactions = () => [...facts].map(actorId => ({ actorId, equalityToken: 'A'.repeat(43), reaction: emoji }));
    const watchers = new Set<(event: ResourceSubscriptionEvent) => void>();
    const pushThread = () => act(async () => {
        for (const listener of watchers) {
            listener({ version: 1, subscriptionId: 'thread', kind: 'invalidated', digest: `sha256:${'a'.repeat(64)}` });
        }
    });
    let heldPage: Promise<void> | undefined;
    async function mount(person: ReturnType<typeof studioFixture>, accountId: string) {
        const mutateDiscussionReaction = vi.fn<NonNullable<PluginUiHostApi['mutateDiscussionReaction']>>(async request => {
            expect(request).toMatchObject({ discussionId: thread.discussion.id, messageId: thread.firstMessage.id });
            if (request.change.operation === 'add') {
                expect(request.change.reaction).toEqual(emoji);
                facts.add(accountId);
            } else {
                facts.delete(accountId);
            }
            return { ok: true, reactions: reactions() };
        });
        await act(() => mountDesignPageFixture({
            ...person.context, subPath: 'system/system',
            surface: { ...person.context.surface, accountScope: { serverId: 'home', accountId } },
            hostApi: {
                version: () => ({ methods: ['mutateDiscussionReaction', 'notify'] }),
                mutateDiscussionReaction, notify,
                async executeAction(id: string, input: Parameters<typeof home.executeNative>[1]) {
                    if (id === 'artifact.get') return { artifact: { ...person.artifact, artifactId: 'system', storageMode: 'plain',
                        header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
                    const response = await home.executeNative(id, input);
                    if (id !== 'discussion.read') return response;
                    const page = DiscussionReadResultV1Schema.parse(response);
                    const answer = { ...page, messages: page.messages.map(row => ({ ...row, reactions: reactions() })) };
                    await heldPage;
                    return answer;
                },
                async watchResource(resource: { hostRead: string }, listener: (event: ResourceSubscriptionEvent) => void) {
                    if (resource.hostRead === 'discussion.get') watchers.add(listener);
                    return { dispose() { watchers.delete(listener); } };
                },
            },
        }));
        await act(async () => person.root.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')!.click());
        return mutateDiscussionReaction;
    }
    const openThread = async ({ root }: typeof owner) => {
        const row = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Can we soften the accent?'));
        expect(row).toBeDefined();
        const sheet = row!.closest('.dce');
        if (!sheet) throw new Error('Expected the System comments sheet');
        await act(async () => row!.click());
        expect(sheet.querySelector('.dce-thread .msgs')?.textContent).toContain('Can we soften the accent?');
        return sheet;
    };
    const press = async (sheet: Element, label: string) => {
        const button = sheet.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
        expect(button, label).not.toBeNull();
        await act(async () => button!.click());
    };
    await mount(owner, 'owner');
    const ownerSheet = await openThread(owner);
    await press(ownerSheet, 'Add reaction');
    await press(ownerSheet, '👍');
    expect(ownerSheet.querySelector('button[aria-label="Remove reaction 👍, 1"]')).not.toBeNull();

    await act(async () => owner.lifetime.abort());
    owner.root.remove();
    const reader = studioFixture(1440);
    const mutateReaderReaction = await mount(reader, 'reader');
    const readerSheet = await openThread(reader);
    await press(readerSheet, 'Add reaction 👍, 1');
    expect(readerSheet.querySelector('button[aria-label="Remove reaction 👍, 2"]')).not.toBeNull();

    mutateReaderReaction.mockResolvedValueOnce({ ok: false, errorCode: 'reaction_content_mode_mismatch' });
    await press(readerSheet, 'Remove reaction 👍, 2');

    const refusal = 'The reaction could not be changed.';
    expect(notify.mock.calls.map(([message]) => message)).toEqual([refusal]);
    expect(readerSheet.querySelector('button[aria-label="Remove reaction 👍, 2"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(readerSheet.textContent).not.toContain(refusal);
    expect(readerSheet.querySelector('[role="alert"]')).toBeNull();

    await press(readerSheet, 'Back');
    expect(readerSheet.textContent).toContain('Can we soften the accent?');
    expect(readerSheet.textContent).not.toContain(refusal);
    expect(readerSheet.querySelector('[role="alert"]')).toBeNull();
    await openThread(reader);
    await press(readerSheet, 'Remove reaction 👍, 2');
    expect(readerSheet.querySelector('button[aria-label="Add reaction 👍, 1"]')).not.toBeNull();
    expect([...facts]).toEqual(['owner']);

    // A page read before the next reaction arrives after it was saved.
    let deliverPage = () => {};
    heldPage = new Promise(resolve => { deliverPage = resolve; });
    await pushThread();
    await press(readerSheet, 'Add reaction 👍, 1');
    expect(readerSheet.querySelector('button[aria-label="Remove reaction 👍, 2"]')).not.toBeNull();
    heldPage = undefined;
    await act(async () => { deliverPage(); });
    expect(readerSheet.querySelector('button[aria-label="Remove reaction 👍, 2"]')).not.toBeNull();
    facts.delete('owner');
    await pushThread();
    expect(readerSheet.querySelector('button[aria-label="Remove reaction 👍, 1"]')).not.toBeNull();

    // The answer to a saved reaction arrives after a newer page already shows somebody else's.
    let deliverAnswer = () => {};
    const heldAnswer = new Promise<void>(resolve => { deliverAnswer = resolve; });
    mutateReaderReaction.mockImplementationOnce(async () => {
        facts.delete('reader');
        const answer = reactions();
        await heldAnswer;
        return { ok: true, reactions: answer };
    });
    await press(readerSheet, 'Remove reaction 👍, 1');
    facts.add('owner');
    await pushThread();
    expect(readerSheet.querySelector('button[aria-label="Add reaction 👍, 1"]')).not.toBeNull();
    await act(async () => { deliverAnswer(); });
    expect(readerSheet.querySelector('button[aria-label="Add reaction 👍, 1"]')).not.toBeNull();
});

it.each(['open thread', 'list push', 'archive before open', 'failed refresh'] as const)('follows System discussion changes (%s)', async scenario => {
    const { root, artifact, context } = studioFixture(390);
    const home = await createDesignMixFixture();
    onTestFinished(() => home.dispose());
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
        tokenModes: [], provenance: [], assets: [], specimens: [],
    };
    const anchor = { kind: 'canvas', canvas: { ref: { serverId: 'home', artifactId: 'system' }, revision: artifact.revision } };
    const thread = await home.executeNative('discussion.create', {
        creationLocalId: 'thread', title: 'Accent colours', anchor,
        firstMessage: { localId: 'first', content: { v: 1, parts: [{ t: 'text', text: 'Can we soften the accent?' }] } },
    }) as { discussion: { id: string }; firstMessage: { id: string } };
    const discussionId = thread.discussion.id;
    const listeners = new Set<(event: ResourceSubscriptionEvent) => void>();
    const listListeners = new Set<(event: ResourceSubscriptionEvent) => void>();
    let archived = false;
    let refuseRefresh = false;
    const { DiscussionDetailsResultV1Schema } = await import('@happier-dev/plugin-sdk/actions');
    await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system', surface: { ...context.surface, accountEncryptionMode: 'e2ee' }, hostApi: {
        version: () => ({ methods: ['mutateDiscussionReaction'] }),
        mutateDiscussionReaction: vi.fn(),
        async executeAction(id: string, input: Parameters<typeof home.executeNative>[1]) {
            if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: 'system', access: 'owner', storageMode: 'plain',
                header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
            if (refuseRefresh && id === 'discussion.get') throw new Error('Refresh failed');
            const response = await home.executeNative(id, input);
            if (id !== 'discussion.get' || !archived) return response;
            const summary = DiscussionDetailsResultV1Schema.parse(response);
            return { ...summary, discussion: { ...summary.discussion, archivedAt: 3,
                capabilities: { ...summary.discussion.capabilities, archive: false, restore: true, postMessages: false } } };
        },
        async watchResource(resource: { hostRead: string; input: { discussionId?: string; anchorCanvasArtifactId?: string } }, listener: (event: ResourceSubscriptionEvent) => void) {
            if (resource.hostRead === 'discussion.get' && resource.input.discussionId === discussionId) listeners.add(listener);
            if (resource.hostRead === 'discussion.list' && resource.input.anchorCanvasArtifactId === 'system') listListeners.add(listener);
            return { dispose() { listeners.delete(listener); listListeners.delete(listener); } };
        },
    } }));
    await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')!.click());
    const selected = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Can we soften the accent?'))!;
    const sheet = selected.closest('.dce')!;
    const push = (subscribers = listeners) => act(async () => {
        for (const listener of subscribers) {
            listener({ version: 1, subscriptionId: 'thread', kind: 'invalidated', digest: `sha256:${'a'.repeat(64)}` });
        }
    });
    if (scenario === 'list push') {
        await home.executeNative('discussion.create', {
            creationLocalId: 'second-thread', title: 'Review spacing', anchor,
            firstMessage: { localId: 'second-first', content: { v: 1, parts: [{ t: 'text', text: 'Can we widen the footer?' }] } },
        });
        await push(listListeners);
        expect(sheet.textContent).toContain('Can we widen the footer?');
        return;
    }
    if (scenario === 'archive before open') archived = true;
    await act(async () => selected.click());
    if (scenario === 'archive before open') {
        expect(sheet.querySelector('.dce-thread .msgs')?.textContent).toContain('Can we soften the accent?');
        expect(sheet.querySelector('textarea[aria-label="Comment"]')).toBeNull();
        expect(sheet.querySelector('button[aria-label="Add reaction"]')).toBeNull();
        return;
    }
    const draft = sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    expect(draft).toBeTruthy();
    expect(sheet.textContent).toContain("This Design isn't encrypted");
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'A draft still in progress');
        draft.dispatchEvent(new Event('input', { bubbles: true }));
    });
    if (scenario === 'failed refresh') {
        refuseRefresh = true;
        await push();
        const retry = sheet.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(retry).not.toBeNull();
        expect(draft.value).toBe('A draft still in progress');
        refuseRefresh = false;
        await act(async () => retry!.click());
        expect(sheet.querySelector('[role="alert"]')).toBeNull();
        expect(sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe(draft.value);
        return;
    }
    await home.executeNative('discussion.reply', {
        discussionId, replyTarget: { kind: 'message', messageId: thread.firstMessage.id },
        localId: 'remote-reply', content: { v: 1, parts: [{ t: 'text', text: 'The other editor suggests lighter blue.' }] },
    });
    await push();
    expect(sheet.querySelector('.dce-thread .msgs')?.textContent).toContain('The other editor suggests lighter blue.');
    expect(sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe('A draft still in progress');
    expect(sheet.textContent).toContain("This Design isn't encrypted");

    archived = true;
    await push();
    expect(sheet.querySelector('.dce-thread .msgs')?.textContent).toContain('The other editor suggests lighter blue.');
    expect(sheet.querySelector('textarea[aria-label="Comment"]')).toBeNull();
    await act(async () => sheet.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click());
    expect(listeners.size).toBe(0);
});

it('keeps the open System thread unchanged when an earlier comment or reply finishes', async () => {
    const { root, artifact, context } = studioFixture(390);
    const home = await createDesignMixFixture();
    onTestFinished(() => home.dispose());
    const ref = { serverId: 'home', artifactId: 'system' };
    const anchor = { kind: 'canvas', canvas: { ref, revision: artifact.revision } };
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
        tokenModes: [], provenance: [], assets: [], specimens: [],
    };
    const threadA = 'Can we soften the accent?';
    const threadB = 'Can we widen the footer?';
    for (const [id, text] of [['accent', threadA], ['footer', threadB]]) {
        await home.executeNative('discussion.create', {
            creationLocalId: id, title: text, anchor,
            firstMessage: { localId: `${id}-first-message`, content: { v: 1, parts: [{ t: 'text', text }] } },
        });
    }
    const comment = { committed: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
    const reply = { committed: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
    const executeAction = async (id: string, input: Parameters<typeof home.executeNative>[1]) => {
        if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: ref.artifactId, storageMode: 'plain',
            header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
        const result = await home.executeNative(id, input);
        const pending = id === 'discussion.create' ? comment : id === 'discussion.reply' ? reply : undefined;
        if (pending) {
            pending.committed.resolve();
            await pending.answer.promise;
        }
        return result;
    };
    await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system',
        launchInput: undefined, hostApi: { executeAction } }));
    await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')!.click());
    const add = [...root.querySelectorAll('button')].find(button => button.textContent === 'Add a comment')!;
    const sheet = add.closest('.dce')!;
    const open = (label: string) => act(async () => {
        [...sheet.querySelectorAll('button')].find(button => button.textContent?.includes(label))!.click();
    });
    const back = () => act(async () => sheet.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click());
    const messages = () => sheet.querySelector('.dce-thread .msgs')?.textContent;
    async function post(text: string, pending: typeof comment) {
        const draft = sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, text);
            draft.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await open('Post comment');
        await pending.committed.promise;
    }

    await open('Add a comment');
    await post('Check the icon contrast.', comment);
    await back();
    await open(threadB);
    expect(messages()).toContain(threadB);
    const before = messages();
    await act(async () => comment.answer.resolve());
    expect(messages()).toBe(before);

    await back();
    await open(threadA);
    expect(messages()).toContain(threadA);
    await post('Try the light blue.', reply);
    await back();
    await open(threadB);
    expect(messages()).toBe(before);
    await act(async () => reply.answer.resolve());
    expect(messages()).toBe(before);
    expect(sheet.querySelector('button[aria-label="Back"]')).not.toBeNull();
});

it.each(['refused edit', 'late refusal', 'lost sticker answer'] as const)(
    'reopens the latest System note after a sticker and a %s', async scenario => {
        const { root, artifact, context } = studioFixture(390);
        const home = await createDesignMixFixture();
        onTestFinished(home.dispose);
        const system = {
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
            tokenModes: [], provenance: [], assets: [], specimens: [],
        };
        const finalNote = 'Final revision';
        const lostAnswer = scenario === 'lost sticker answer';
        const lateRefusal = Promise.withResolvers<void>();
        const stored = new Map<string, Record<string, JsonValue>>();
        let allowNote = true;
        let holdRefusal = scenario === 'late refusal';
        let allowReceipt = !lostAnswer;
        const deviceState: PluginUiHostApi['deviceState'] = async request => {
            const value = stored.get(request.key);
            if (request.operation === 'update') {
                if ((!allowNote && request.set?.text === finalNote) || (!allowReceipt && request.set?.standalonePost)) {
                    if (holdRefusal) {
                        holdRefusal = false;
                        await lateRefusal.promise;
                    }
                    return { status: 'unavailable', reason: 'scope_unavailable' };
                }
                stored.set(request.key, { ...(value ?? request.initial), ...request.set });
            }
            return { status: 'ready', value: stored.get(request.key) ?? null };
        };
        const sticker = { kind: 'pack_asset', packId: 'waves', assetId: 'wave', version: '2', label: 'Wave' } as const;
        const attempts: Array<ReturnType<typeof DiscussionCreateInputV1Schema.parse>> = [];
        const receipts = new Map<string, unknown>();
        const executeAction = async (id: string, input: Parameters<typeof home.executeNative>[1]) => {
            if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: 'system', storageMode: 'plain',
                header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
            if (id !== 'discussion.create') return home.executeNative(id, input);
            const attempt = DiscussionCreateInputV1Schema.parse(input);
            attempts.push(attempt);
            const key = JSON.stringify(attempt);
            if (receipts.has(key)) return receipts.get(key);
            const receipt = await home.executeNative(id, input);
            receipts.set(key, receipt);
            if (lostAnswer && attempts.length === 1) throw new PluginError({ code: 'action_outcome_unknown' });
            return receipt;
        };
        const hostApi = {
            version: () => ({ apiVersion: '1.10.0', wireVersion: 1, methods: ['openExpressionPicker'] }),
            openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice: sticker }),
            executeAction, deviceState,
        } satisfies Partial<PluginUiHostApi>;
        await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system',
            launchInput: undefined, hostApi }));
        const control = (label: string) => [...root.querySelectorAll('button')]
            .find(button => button.getAttribute('aria-label') === label || button.textContent?.trim() === label);
        const click = (label: string) => act(async () => {
            const button = control(label);
            expect(button, label).toBeDefined();
            button!.click();
        });
        await click('Comment');
        const sheet = control('Add a comment')!.closest('.dce')!;
        const back = () => act(async () => sheet.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click());
        const field = () => sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
        const write = (value: string) => act(async () => {
            const note = field();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, value);
            note.dispatchEvent(new Event('input', { bubbles: true }));
        });

        await click('Add a comment');
        await write('Old draft');
        expect([...stored.values()]).toContainEqual(expect.objectContaining({ text: 'Old draft' }));
        allowNote = false;
        if (lostAnswer) await click('Add expression');
        await write(finalNote);
        if (!lostAnswer) await click('Add expression');
        await act(async () => lateRefusal.resolve());
        expect(attempts.map(attempt => attempt.firstMessage.content.parts.map(part => part.t))).toEqual([['expression']]);

        allowNote = true;
        allowReceipt = true;
        const retryNote = sheet.querySelector<HTMLButtonElement>('.dce-thread .tell.failed button');
        if (retryNote) {
            expect(retryNote.disabled).toBe(false);
            await act(async () => retryNote.click());
        }
        if (lostAnswer) {
            await back();
            await click('Add a comment');
            expect(field().value).toBe(finalNote);
            expect(control('Remove Wave')).toBeDefined();
            await click('Post comment');
            expect(attempts[1]).toEqual(attempts[0]);
        }
        await back();
        await click('Add a comment');
        const reopenedRoot = field().value;
        await back();
        await act(async () => sheet.querySelector<HTMLButtonElement>('.dce-cms button.dce-cm')!.click());
        expect([reopenedRoot, field().value].filter(Boolean)).toEqual([finalNote]);
        expect(receipts.size).toBe(1);
    });

const standaloneMedia = [
    { kind: 'pack_asset', packId: 'waves', assetId: 'wave', version: '2', label: 'Wave' },
    { kind: 'linked_gif', providerId: 'klipy', vendorId: 'wave-gif', label: 'Waving', attribution: 'via KLIPY' },
] as const;

it.each(standaloneMedia.flatMap(choice => (['edit', 'creation ID'] as const).map(failedSave => ({ choice, failedSave }))))(
    'recovers a System comment after a failed $failedSave save and a refused $choice.kind', async ({ choice, failedSave }) => {
        const { root, artifact, context } = studioFixture(390);
        const home = await createDesignMixFixture();
        onTestFinished(home.dispose);
        const system = {
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
            tokenModes: [], provenance: [], assets: [], specimens: [],
        };
        const stored = new Map<string, Record<string, JsonValue>>();
        let failNextSave = false;
        const deviceState: PluginUiHostApi['deviceState'] = async request => {
            const value = stored.get(request.key);
            if (request.operation === 'update') {
                if (failNextSave) {
                    failNextSave = false;
                    return { status: 'unavailable', reason: 'scope_unavailable' };
                }
                stored.set(request.key, { ...(value ?? request.initial), ...request.set });
            }
            return { status: 'ready', value: stored.get(request.key) ?? null };
        };
        const textAttempts: Array<ReturnType<typeof DiscussionCreateInputV1Schema.parse>> = [];
        const created = new Map<string, unknown>();
        const mediaAttempts: Array<ReturnType<typeof DiscussionCreateInputV1Schema.parse>> = [];
        const executeAction = async (id: string, input: Parameters<typeof home.executeNative>[1]) => {
            if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: 'system', storageMode: 'plain',
                header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
            if (id !== 'discussion.create') return home.executeNative(id, input);
            const attempt = DiscussionCreateInputV1Schema.parse(input);
            if (attempt.firstMessage.content.parts.some(part => part.t === 'expression')) {
                mediaAttempts.push(attempt);
                throw new PluginError({ code: 'action_refused' });
            }
            textAttempts.push(attempt);
            const key = JSON.stringify(attempt);
            if (created.has(key)) return created.get(key);
            const result = await home.executeNative(id, input);
            created.set(key, result);
            if (textAttempts.length === 1 && failedSave === 'creation ID') {
                throw new PluginError({ code: 'action_outcome_unknown' });
            }
            return result;
        };
        const hostApi = {
            version: () => ({ apiVersion: '1.10.0', wireVersion: 1, methods: ['openExpressionPicker'] }),
            openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice }),
            executeAction, deviceState,
        } satisfies Partial<PluginUiHostApi>;
        await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system',
            launchInput: undefined, hostApi }));
        const control = (label: string) => [...root.querySelectorAll('button')]
            .find(button => button.getAttribute('aria-label') === label || button.textContent?.trim() === label);
        const click = (button: HTMLButtonElement | null | undefined) => act(async () => {
            expect(button).toBeDefined();
            button!.click();
        });
        const field = () => root.querySelector<HTMLTextAreaElement>('.dce-thread textarea[aria-label="Comment"]')!;
        const write = (value: string) => act(async () => {
            const note = field();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, value);
            note.dispatchEvent(new Event('input', { bubbles: true }));
        });

        await click(control('Comment'));
        const sheet = control('Add a comment')!.closest('.dce')!;
        await click(control('Add a comment'));
        const finalNote = 'Final revision';
        if (failedSave === 'edit') {
            await write('Old draft');
            failNextSave = true;
            await write(finalNote);
        } else {
            await write(finalNote);
            failNextSave = true;
            await click(control('Post comment'));
            expect(textAttempts.map(attempt => attempt.firstMessage.content.parts)).toEqual([[{ t: 'text', text: finalNote }]]);
        }
        await click(control('Add expression'));
        expect(mediaAttempts.map(attempt => attempt.firstMessage.content.parts.map(part => part.t))).toEqual([['expression']]);

        const retry = sheet.querySelector<HTMLButtonElement>('.dce-thread .tell.failed button');
        await click(retry);
        await click(control(`Remove ${choice.label}`) ?? control(`${choice.label} ×`));
        await click(sheet.querySelector<HTMLButtonElement>('button[aria-label="Back"]'));
        await click(control('Add a comment'));

        expect(field().value).toBe(finalNote);
        if (failedSave === 'creation ID') {
            await click(control('Post comment'));
            expect(textAttempts).toEqual([textAttempts[0], textAttempts[0]]);
            expect(created.size).toBe(1);
        } else {
            expect(textAttempts).toEqual([]);
        }
    },
);

it.each(['comment', 'reply'] as const)('retries the same System %s after the answer is lost and the System changes', async kind => {
    const first = studioFixture(1440);
    const home = await createDesignMixFixture();
    onTestFinished(() => home.dispose());
    const ref = { serverId: 'home', artifactId: 'system' };
    const originalRevision = first.artifact.revision;
    const updatedRevision = { headerVersion: 2, bodyVersion: 2 };
    let currentRevision = originalRevision;
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
        tokenModes: [], provenance: [], assets: [], specimens: [],
    };
    const openingText = 'Can we soften the accent?';
    const existing = kind === 'reply' ? await home.executeNative('discussion.create', {
        creationLocalId: 'existing-thread', title: 'Accent colours',
        anchor: { kind: 'canvas', canvas: { ref, revision: originalRevision } },
        firstMessage: { localId: 'existing-comment', content: { v: 1, parts: [{ t: 'text', text: openingText }] } },
    }) as { discussion: { id: string } } : undefined;
    const actionId = kind === 'reply' ? 'discussion.reply' : 'discussion.create';
    const attempts: unknown[] = [];
    const settled = new Map<string, unknown>();
    const executeAction = async (id: string, input: Parameters<typeof home.executeNative>[1]) => {
        if (id === 'artifact.get') return { artifact: { ...first.artifact, artifactId: ref.artifactId,
            storageMode: 'plain', revision: currentRevision,
            header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
        if (id !== actionId) return home.executeNative(id, input);
        attempts.push(input);
        // The Home keeps a committed receipt even when the hosted bridge loses its answer.
        const key = JSON.stringify(input);
        if (settled.has(key)) return settled.get(key);
        const result = await home.executeNative(id, input);
        settled.set(key, result);
        if (attempts.length === 1) throw new Error('The previous answer was lost.');
        return result;
    };
    const stored = new Map<string, Record<string, JsonValue>>();
    const deviceState: NonNullable<PluginUiHostApi['deviceState']> = async request => {
        const value = stored.get(request.key);
        if (request.operation === 'read') return { status: 'ready', value: value ?? null };
        if (request.operation === 'update') {
            stored.set(request.key, { ...(value ?? request.initial as Record<string, JsonValue>), ...request.set });
        }
        return { status: 'ready', value: null };
    };
    const openComposer = async ({ root, context }: ReturnType<typeof studioFixture>) => {
        await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system', launchInput: undefined,
            hostApi: { executeAction, deviceState } }));
        await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')!.click());
        const panel = root.querySelector('.dce')!;
        const label = existing ? openingText : 'Add a comment';
        const open = [...panel.querySelectorAll('button')].find(button => button.textContent?.includes(label))!;
        await act(async () => open.click());
        return panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    };
    const post = (root: HTMLElement) => act(async () => {
        [...root.querySelectorAll('button')].find(button => button.textContent === 'Post comment')!.click();
    });
    const text = 'Keep the dark accent on the footer.';
    const draft = await openComposer(first);
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, text);
        draft.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await post(first.root);
    expect(settled.size).toBe(1);
    expect([...stored.values()]).toContainEqual(expect.objectContaining({
        text, localId: expect.any(String), commentTarget: { v: 1, ref, baseRevision: originalRevision },
    }));

    await act(async () => first.lifetime.abort());
    first.root.remove();
    currentRevision = updatedRevision;
    const second = studioFixture(1440);
    const reopened = await openComposer(second);
    expect(reopened.value).toBe(text);
    await post(second.root);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(settled.size).toBe(1);
    const messages = second.root.querySelectorAll('.dce-thread .msgs .msg');
    expect([...messages].filter(message => message.textContent?.includes(text))).toHaveLength(1);
    expect([...stored.values()]).not.toContainEqual(expect.objectContaining({ text }));
});

it.each([1440, 390])('posts a whole-System comment from the signed-in link at %dpx', async width => {
    const { root, artifact, context } = studioFixture(width);
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Studio kit',
        tokenModes: [], provenance: [], assets: [], specimens: [],
    };
    const executeAction = vi.fn(async (id: string, _input: unknown, _options: unknown) => {
        if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: 'system', access: 'view', storageMode: 'plain',
            header: { kind: system.kind, title: 'Studio kit' }, body: JSON.stringify(system) } };
        if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        if (id === 'discussion.create') throw new PluginError({ code: 'discussion_content_unavailable' });
        throw new Error(id);
    });
    await act(() => mountDesignPageFixture({ ...context, subPath: 'system/system',
        launchInput: { signedInLink: true }, hostApi: { executeAction },
    }));
    expect(root.textContent).toContain('Studio kit');
    const comment = root.querySelector<HTMLButtonElement>('button[aria-label="Comment"]');
    expect(comment).not.toBeNull();
    await act(async () => comment!.click());
    const add = [...root.querySelectorAll('button')].find(button => button.textContent === 'Add a comment');
    expect(add).toBeDefined();
    await act(async () => add!.click());
    const draft = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
    expect(draft).not.toBeNull();
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'Please clarify the accent colour');
        draft!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const post = [...root.querySelectorAll('button')].find(button => button.textContent === 'Post comment');
    expect(post).not.toBeNull();
    await act(async () => post!.click());
    expect(executeAction).toHaveBeenCalledWith('discussion.create', expect.objectContaining({
        expectedItemEncryptionMode: 'plain',
        anchor: { kind: 'canvas', canvas: { ref: { serverId: 'home', artifactId: 'system' }, revision: artifact.revision } },
        firstMessage: expect.objectContaining({ content: { v: 1, parts: [{ t: 'text', text: 'Please clarify the accent colour' }] } }),
    }), expect.anything());
    expect(draft!.value).toBe('Please clarify the accent colour');
});

it.each(['work', 'preview', 'signed-in link', 'session details'] as const)(
    'keeps one %s page mounted through desktop → phone → desktop with a fine pointer', async origin => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    // matchMedia is the browser boundary. Pointer capability stays fixed while the real appearance producer sees resize.
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
        matches: query === '(pointer: fine)' || query === '(hover: hover)', media: query,
        onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
    })));
    const pointer = () => ['(pointer: fine)', '(pointer: coarse)', '(hover: hover)'].map(query => matchMedia(query).matches);
    const originalPointer = pointer();
    const publishCurrentUiContext = vi.fn((_enrichment: unknown) => {});
    const executeAction = vi.fn(async (id: string) => {
        if (id === 'artifact.get') return { artifact: origin === 'preview'
            ? { ...artifact, access: 'view', header: { ...artifact.header, kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 } }
            : artifact };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list') return discussions;
        throw new PluginError({ code: 'internal_error' });
    });
    await act(() => mountDesignPageFixture({ ...context,
        surface: origin === 'session details'
            ? { ...context.surface, target: { kind: 'session', sessionId: 'session' } } : context.surface,
        launchInput: origin === 'signed-in link' ? { signedInLink: true } : context.launchInput,
        hostApi: { executeAction, publishCurrentUiContext, watchContext: async () => ({ dispose() {} }) },
    }));
    const mountedWork = root.querySelector('#work')!;
    const mountedDocument = mountedWork.ownerDocument;
    const dark = () => root.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Dark"]')!;
    expect(dark()).not.toBeNull();
    await act(async () => dark().click());
    expect(dark().getAttribute('aria-checked')).toBe('true');
    expect(mountedWork.querySelector('.dce-touch')).toBeNull();
    const selectedLayer = mountedWork.querySelector('[data-dce-placement="pricing-page:mobile"]')?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer]');
    expect(selectedLayer).toBeDefined();
    const selectedId = selectedLayer!.getAttribute('data-sc-layer');
    const checkSelection = () => {
        if (origin === 'preview') return; // Frozen previews deliberately publish no live Work context.
        expect(publishCurrentUiContext.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({
            detail: expect.objectContaining({ selection: [selectedId] }),
        }));
    };
    await act(async () => { selectedLayer!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 })); });
    checkSelection();
    for (const width of [390, 1440]) {
        await act(async () => { vi.stubGlobal('innerWidth', width); window.dispatchEvent(new Event('resize')); });
        expect(root.querySelector('#work')).toBe(mountedWork);
        expect(mountedWork.ownerDocument).toBe(mountedDocument);
        expect(mountedWork.isConnected).toBe(true);
        expect(pointer()).toEqual(originalPointer);
        checkSelection();
        expect(Boolean(mountedWork.querySelector('.dce-touch [aria-label="Design canvas"]'))).toBe(width === 390);
        expect(mountedWork.querySelector('[aria-label="Design canvas"]')).not.toBeNull();
    }
    // Selecting a layer switches Studio's automatic inspector to Style; reveal its existing mode control again.
    if (origin !== 'session details') {
        const tokens = [...mountedWork.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === 'Tokens');
        expect(tokens).toBeDefined();
        await act(async () => tokens!.click());
    }
    expect(dark().getAttribute('aria-checked')).toBe('true');
    checkSelection();
    expect(mountedWork.querySelector(origin === 'session details' ? '.dce-dhead' : '.dce-band')).not.toBeNull();
    // A resize must not reopen the Work and silently replace its local editor state.
    expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(1);
});

it.each([
    ['its own thread', false, 'open'], ['a reply', true, 'open'], ['its own thread', false, 'declined'],
] as const)('opens a Work on the proposal saved as %s (reply=%s) while it is %s', async (_place, reply, state) => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const design = await createDesignMixFixture({ team: true });
    onTestFinished(() => design.dispose());
    const { ref, frameId, frameRevision } = selection.destination;
    const create = async (localId: string, parent?: typeof parentMessageRef) => DesignProposalCreateResultSchema.parse(
        await design.invoke(DESIGN_ACTION_IDS.proposalsCreate, { localId, ...(parent ? { parentMessageRef: parent } : {}),
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Choose a plan' }] }));
    const opening = await create('root');
    if (!('firstMessage' in opening)) throw new Error('Expected a new proposal thread');
    const answer = reply ? await create('reply', { ...parentMessageRef, discussion: opening.firstMessage.messageRef.discussion }) : opening;
    const proposal = 'firstMessage' in answer ? answer.firstMessage : answer.message;
    const decided = state === 'declined' ? { docEditProposalDispositionV1: { state, decidedBy: { accountId: 'owner', atMs: 2 } } } : {};
    const executeAction = vi.fn(async (id: string, input: unknown) => {
        if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: ref.artifactId, body: JSON.stringify(design.rows.get(ref.artifactId)) } };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list') return { ...discussions, discussions: [{ ...opening.discussion, firstMessage: { ...opening.firstMessage, ...decided } }] };
        if (id === 'discussion.read' && reply) {
            expect(input).toEqual({ discussionId: proposal.discussionId, messageId: proposal.id });
            return { v: 1, serverId: 'home', discussionId: proposal.discussionId, messages: [proposal], hasMoreOlder: true, messageSeq: proposal.seq, incomplete: false };
        }
        throw new Error(id);
    });
    await act(() => mountDesignPageFixture({ ...context, subPath: `work/${ref.artifactId}`,
        launchInput: { proposal: proposal.messageRef }, hostApi: { executeAction } }));
    expect(root.querySelector('[aria-label="Design canvas"], [aria-label="Proposal"]')).not.toBeNull();
    expect(root.querySelector('[aria-label="Proposal"]') !== null).toBe(state === 'open');
});

it('says that a design is gone or no longer shared, not only that it could not be opened', async () => {
    const { root, context } = studioFixture(1440);
    await act(() => mountDesignPageFixture({ ...context, hostApi: { executeAction: async (id: string) => {
        if (id === 'artifact.get') return { artifact: null };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        throw new PluginError({ code: 'internal_error' });
    } } }));
    await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent)
        .toBe('This design could not be found. It may have been deleted, or it is no longer shared with you.'));
});

it('opens live Design Work sharing without offering a separate preview publication', async () => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const openResource = vi.fn(async () => {});
    const executeAction = vi.fn(async (id: string) => {
        if (id === 'artifact.get') return { artifact };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list') return discussions;
        throw new Error(id);
    });
    await act(() => mountDesignPageFixture({ ...context, hostApi: { executeAction, openResource } }));
    const share = [...root.querySelectorAll('button')].find(button =>
        (button.getAttribute('aria-label') ?? button.textContent?.trim()) === 'Share');
    expect(share).toBeDefined();
    await act(async () => share!.click());
    expect(root.textContent).not.toContain('Publish frozen preview');
    expect(openResource).toHaveBeenCalledExactlyOnceWith({ kind: 'artifact', artifactId: 'work', presentation: 'share' }, expect.anything());
    expect(executeAction.mock.calls.map(([id]) => id)).not.toContain(DESIGN_ACTION_IDS.previewPublish);
});

it('keeps the mounted canvas usable when background comments fail, and clears the alert after Retry', async () => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    let fail = true;
    const presentActionFailure = vi.fn(async (_failure: unknown) => ({
        reason: 'Design comments could not be loaded.', nextStep: null, technicalDetails: [],
    }));
    const executeAction = vi.fn(async (id: string, input: { state?: string }) => {
        if (id === 'artifact.get') return { artifact };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list' && !fail) return discussions;
        if (id === DESIGN_ACTION_IDS.previewList) return { previews: [] };
        throw new PluginError({ code: 'internal_error' });
    });
    await act(() => mountDesignPageFixture({ ...context, hostApi: {
        version: () => ({ methods: ['presentActionFailure'] }), presentActionFailure, executeAction,
    } }));
    const canvas = root.querySelector('.dce-studio [aria-label="Design canvas"]');
    expect(canvas).not.toBeNull();
    const comments = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find(tab => tab.textContent?.trim().startsWith('Comments'));
    expect(comments).toBeDefined();
    await act(async () => comments!.click());
    const retry = root.querySelector<HTMLButtonElement>('button[aria-label="Retry discussions"]');
    expect(retry).toBeInstanceOf(HTMLButtonElement);
    const alert = retry!.closest('[role=alert]');
    expect(alert).not.toBeNull();
    expect(presentActionFailure).toHaveBeenCalledWith({ ok: false, errorCode: 'internal_error' }, expect.anything());
    expect(alert?.textContent).toContain('Design comments could not be loaded.');
    expect(alert?.textContent).not.toContain('internal_error');
    const listedStates = () => executeAction.mock.calls
        .filter(([id]) => id === 'discussion.list').map(([, input]) => input.state);
    expect(listedStates()).toEqual(['active', 'archived']);
    fail = false;
    await act(async () => retry!.click());
    expect(root.contains(alert)).toBe(false);
    expect(root.querySelector('button[aria-label="Retry discussions"]')).toBeNull();
    expect(root.querySelector('.dce-studio [aria-label="Design canvas"]')).toBe(canvas);
    expect(listedStates()).toEqual(['active', 'archived', 'active']);
    expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(1);
});

it('does not send a revision while background removal is still saving', async () => {
    const { root, context, work, artifact, discussions } = studioFixture(1440);
    const frame = work.frames['pricing-page']!;
    frame.layerTree = importDesignHtml('<img alt="Cutout portrait">');
    const nodeId = frame.layerTree.roots[0]!;
    const image = frame.layerTree.nodes[nodeId]!;
    if (image.kind !== 'element') throw new Error('Expected an image layer');
    frame.layerTree.nodes[nodeId] = { ...image, assetId: 'original-image' };
    work.assets.push('original-image');
    const cutout = Promise.withResolvers<never>();
    const started = vi.fn();
    const handoffs: unknown[] = [];
    await act(() => mountDesignPageFixture({
        ...context,
        subPath: '',
        surface: { ...context.surface, target: { kind: 'session', sessionId: 'session' } },
        launchInput: { artifactId: 'work', frameId: frame.frameId },
        hostApi: {
            async watchResource() { return { dispose() {} }; },
            async readResource() { throw new PluginError({ code: 'plugin_resource_unavailable' }); },
            async executeAction(id: string, input: unknown) {
                if (id === 'artifact.get') return { artifact: { ...artifact, body: JSON.stringify(work) } };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                if (id === DESIGN_ACTION_IDS.mixHandoff) { handoffs.push(input); return {}; }
                if (id === DESIGN_ACTION_IDS.assetsRemoveBackground) { started(); return cutout.promise; }
                throw new Error(id);
            },
        },
    }));
    const placement = root.querySelector(`[data-dce-placement="${frame.frameId}:mobile"]`)!;
    const photo = placement.shadowRoot!.querySelector('img[data-sc-layer]')!;
    await act(async () => photo.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 })));
    const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')]
        .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim())?.startsWith(label))!;
    expect(button('Remove background')).toBeDefined();
    await act(async () => button('Remove background').click());
    expect(started).toHaveBeenCalledOnce();
    expect(button('Build this')).toBeDefined();
    await act(async () => button('Build this').click());
    const whileSaving = [...handoffs];
    await act(async () => cutout.reject(new PluginError({ code: 'local_inference_failed' })));
    await vi.waitFor(() => expect(button('Build this').disabled).toBe(false));
    expect(whileSaving).toEqual([]);
    expect(handoffs).toEqual([]);
    await act(async () => button('Build this').click());
    expect(handoffs).toHaveLength(1);
});

it.each([
    ['new', 'loaded'], ['existing', 'loaded'], ['new', 'recovered'], ['existing', 'recovered'],
] as const)('hands the personal viewport to the %s Session from the %s scene', async (target, scene) => {
    const { root, context, work, artifact, discussions } = studioFixture(1440);
    const frame = Object.values(work.frames)[0]!;
    frame.layerTree = importDesignHtml('<h1>Autumn sale</h1>');
    const heading = frame.layerTree.roots[0]!;
    const headingText = (frame.layerTree.nodes[heading] as { children: string[] }).children[0]!;
    const otherFrame = work.frames.checkout!;
    const otherText = Object.keys(otherFrame.layerTree.nodes).find(id => otherFrame.layerTree.nodes[id]?.kind === 'text')!;
    work.nodes[frame.frameId]!.title = 'Product page';
    artifact.body = JSON.stringify(work);
    const sessionId = 'receiving-session';
    const home = await createDesignMixFixture({ targetSession: { serverId: 'home', sessionId } });
    onTestFinished(() => home.dispose());
    home.rows.set(artifact.artifactId, work);
    home.revisions.set(artifact.artifactId, artifact.revision);
    const openNewSession = vi.fn(async (_request: Parameters<PluginUiHostApi['openNewSession']>[0]) => ({ kind: 'opened' as const }));
    let failReopen = false;
    let working = true;
    let sessionChanged: (() => void) | undefined;
    const handoff = vi.fn((input: JsonValue) => home.invoke(DESIGN_ACTION_IDS.mixHandoff, input));
    const edit = vi.fn(async (input: JsonValue) => {
        const result = await home.invoke(DESIGN_ACTION_IDS.edit, input);
        failReopen = true;
        return result;
    });
    const advanceOther = (text: string, bodyVersion: number) => home.advance('work', editDesignWorkLayers(
        home.rows.get('work')!, otherFrame.frameId, [{ op: 'set_text', nodeId: otherText, text }], bodyVersion,
    ).work);
    await act(() => mountDesignPageFixture({
        ...context,
        ...(target === 'existing' ? {
            subPath: '',
            surface: { ...context.surface, target: { kind: 'session' as const, sessionId } },
            launchInput: { artifactId: 'work', frameId: frame.frameId },
        } : { launchInput: { artifactId: 'work' } }),
        hostApi: {
            openNewSession, replacePageLocation: async (subPath: string) => ({ subPath }),
            async watchResource() { return { dispose() {} }; },
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify({ builds: [] })) }; },
            async readSession(id: string) {
                if (id !== sessionId || !home.sends.length) return null;
                return { agent: { displayName: 'Claude' }, workStatus: { bucket: working ? 'working' : 'idle' } };
            },
            async watchSession(_id: string, changed: () => void) { sessionChanged = changed; return { dispose() {} }; },
            async executeAction(id: string, input: JsonValue) {
                if (id === 'artifact.get') {
                    if (failReopen) {
                        failReopen = false;
                        throw new PluginError({ code: 'design_content_unavailable' });
                    }
                    return home.executeNative(id, input);
                }
                if (id === DESIGN_ACTION_IDS.edit) return edit(input);
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: { breakpoints: [640], alwaysIncludePersonalBreakpoints: true } };
                if (id === 'discussion.list') return discussions;
                if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<main />' };
                if (id === DESIGN_ACTION_IDS.mixHandoff) return handoff(input);
                throw new Error(id);
            },
        },
    }));
    const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
    await vi.waitFor(() => expect(root.querySelector('[aria-label="Design canvas"]')?.textContent).toContain('Tablet640'));
    const build = async () => {
        if (!button('Build this')) await act(async () => button('Export / Code')!.click());
        expect(button('Build this')).toBeDefined();
        await act(async () => button('Build this')!.click());
    };
    if (scene === 'recovered') {
        advanceOther('Peer checkout at 2', 2);
        const layer = [...root.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${heading}"]`))
            .find(item => item?.textContent === 'Autumn sale')!;
        await act(async () => {
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
            layer.textContent = 'Winter sale';
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        expect(home.revisions.get('work')?.bodyVersion).toBe(3);
        expect(root.querySelector<HTMLButtonElement>('#retry')?.hidden).toBe(false);
        await build();
        expect(openNewSession).not.toHaveBeenCalled();
        expect(handoff).not.toHaveBeenCalled();
        const retry = root.querySelector<HTMLButtonElement>('#retry')!;
        expect(retry.hidden).toBe(false);
        advanceOther('Peer checkout at 4', 4);
        await act(async () => retry.click());
        expect(edit).toHaveBeenCalledOnce();
    }
    await build();
    const savedFrame = home.rows.get('work')!.frames[frame.frameId]!;
    const savedRevision = home.revisions.get('work')!;
    expect(savedFrame.layerTree.nodes[headingText]).toMatchObject({
        text: scene === 'recovered' ? 'Winter sale' : 'Autumn sale',
    });
    if (scene === 'recovered') {
        expect(savedFrame.frameRevision).toBe(3);
        expect(savedRevision.bodyVersion).toBe(4);
    }
    const authored = openNewSession.mock.calls[0]?.[0];
    const sent = home.sends[0];
    if (target === 'new') {
        expect(openNewSession).toHaveBeenCalledOnce();
        expect(authored).toMatchObject({ record: { id: 'work', kind: expect.stringContaining('design-build') } });
        expect(button('Build this')).toBeUndefined();
    } else {
        expect(sent?.session).toEqual({ serverId: 'home', sessionId });
        expect(root.textContent).toContain('Claude is building it');
        expect(button('See it work')).toBeDefined();
        expect(button('Build this')).toBeUndefined();
        working = false;
        await act(async () => sessionChanged?.());
        expect(root.textContent).not.toContain('Claude is building it');
        expect(button('Build this')).toBeDefined();
    }
    expect(target === 'new' ? authored?.prompt : sent?.input.text)
        .toBe('Build the attached design in this project’s code. The design is the reference, so leave it as it is.');
    const attachment = (target === 'new' ? authored?.attachments : sent?.input.attachments)?.[0];
    expect(attachment?.value.presentation)
        .toMatchObject({ label: 'Design selection', description: `Product page · version ${savedRevision.bodyVersion}` });
    const delivered = await home.resolveAttachment(attachment!);
    expect(delivered.attachments).toMatchObject([{ status: 'ready', instruction: DESIGN_BUILD_INSTRUCTION }]);
    expect(delivered.attachments[0]).toMatchObject({ context: expect.not.stringContaining('workingInstruction') });
    expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([
        {
            intent: 'automatic_design_build',
            destination: { ref: { artifactId: 'work' }, revision: savedRevision, frameId: frame.frameId, frameRevision: savedFrame.frameRevision },
            bundle: { destination: {
                frame: { layerTree: savedFrame.layerTree },
                modeIds: ['light', 'dark'],
                viewports: [
                    ...work.viewports.map(({ id, width, height }) => ({ id, width, height })),
                    { id: 'bp-640', width: 640, height: 1024 },
                ],
            } },
        },
    ]);
});

it.each(['new', 'existing'] as const)('hands the exact repository revision and frozen copy to the %s Session', async target => {
    const { root, context, work, discussions } = studioFixture(1440);
    const frame = Object.values(work.frames)[0]!;
    frame.layerTree = importDesignHtml('<h1>Autumn sale</h1>');
    const ref = { kind: 'repo', workspaceId: 'ws', machineId: 'desktop', path: '.happier/designs/pricing/work.json' } as const;
    const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: { 'frames/pricing.html': 'b'.repeat(64) } };
    const breakpointProjection = { breakpoints: [1440, 390], personalBreakpoints: [] };
    const copy = { ref: { serverId: 'home', artifactId: 'build-history' }, revision: { headerVersion: 2, bodyVersion: 5 }, work };
    const sessionId = 'receiving-session';
    const home = await createDesignMixFixture({ targetSession: { serverId: 'home', sessionId } });
    onTestFinished(() => home.dispose());
    home.rows.set(copy.ref.artifactId, work);
    home.revisions.set(copy.ref.artifactId, copy.revision);
    const prepare = vi.fn(async (_input: JsonValue) => copy);
    const openNewSession = vi.fn(async (_request: Parameters<PluginUiHostApi['openNewSession']>[0]) => ({ kind: 'opened' as const }));
    await act(() => mountDesignPageFixture({
        ...context,
        subPath: `repo-work/ws/desktop/${ref.path}`,
        launchInput: undefined,
        ...(target === 'existing' ? { surface: { ...context.surface, target: { kind: 'session' as const, sessionId } } } : {}),
        hostApi: {
            openNewSession,
            async watchResource() { return { dispose() {} }; },
            async executeAction(id: string, input: JsonValue) {
                if (id === DESIGN_ACTION_IDS.read) return { ref, title: 'From Git', work, repoSaveBasis, breakpointProjection,
                    header: { kind: work.kind, title: 'From Git' }, diagnostics: [], breakpoints: breakpointProjection.breakpoints };
                if (id === DESIGN_ACTION_IDS.builtPrepareRepo) return prepare(input);
                if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<main />' };
                if (id === 'discussion.list') return discussions;
                if (id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, input);
                throw new Error(id);
            },
        },
    }));
    const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
    if (!button('Build this')) await act(async () => button('Export / Code')!.click());
    expect(button('Build this')).toBeDefined();
    await act(async () => button('Build this')!.click());
    expect(prepare).toHaveBeenCalledWith({ ref, repoSaveBasis, breakpointProjection });
    if (target === 'new') expect(openNewSession.mock.calls[0]?.[0].record).toEqual({ kind: 'happier.design/design-build', id: copy.ref.artifactId });
    const attachment = (target === 'new' ? openNewSession.mock.calls[0]?.[0].attachments : home.sends[0]?.input.attachments)?.[0];
    const delivered = await home.resolveAttachment(attachment!);
    expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([
        {
            selection: { kind: 'repo', ref, revision: repoSaveBasis },
            destination: { ref: copy.ref, revision: copy.revision, frameId: frame.frameId, frameRevision: frame.frameRevision },
            bundle: { destination: { frame: { layerTree: frame.layerTree } } },
        },
    ]);
});

it('goes from a repository Design to what was built of it, and back', async () => {
    const { root, lifetime, context, work, artifact, discussions } = studioFixture(1440);
    const ref = { kind: 'repo', workspaceId: 'ws', machineId: 'desktop', path: '.happier/designs/pricing/work.json' } as const;
    const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: { 'frames/pricing.html': 'b'.repeat(64) } };
    const openSurface = vi.fn(async (..._args: Parameters<PluginUiHostApi['openSurface']>) => ({}) as never);
    const replacePageLocation = vi.fn(async (subPath: string) => ({ subPath }));
    const listed: Parameters<PluginUiHostApi['readResource']>[0][] = [];
    const historyId = designRepoBuildArtifactId('owner', ref);
    const hostApi = {
        openSurface, replacePageLocation,
        async watchResource() { return { dispose() {} }; },
        async readResource(resource: Parameters<PluginUiHostApi['readResource']>[0]) {
            listed.push(resource);
            return { contentType: 'application/json', digest: 'sha256:example',
                bytes: new TextEncoder().encode(JSON.stringify({ builds: [{ number: 2, createdAt: 1, bytes: 10 }] })) };
        },
        async executeAction(id: string) {
            if (id === DESIGN_ACTION_IDS.read) return { ref, title: 'Pricing', work, repoSaveBasis, header: { kind: work.kind, title: 'Pricing' }, diagnostics: [], breakpoints: [1440] };
            if (id === 'artifact.get') return { artifact: { ...artifact, artifactId: historyId, header: { ...artifact.header, repoBuildSource: { ref, snapshotHash: 'c'.repeat(64) } } } };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return discussions;
            throw new Error(id);
        },
    };
    const button = (label: string, page = root) => [...page.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
    await act(() => mountDesignPageFixture({ ...context, subPath: `repo-work/ws/desktop/${ref.path}`, launchInput: undefined, hostApi }));
    await vi.waitFor(() => expect(button('Built 2')).toBeDefined());
    expect(listed).toEqual([{ hostRead: 'artifact.get', input: { artifactId: historyId, includeDesignBuilds: true } }]);
    await act(async () => button('Built 2')!.click());
    expect(openSurface).toHaveBeenCalledWith(DESIGN_STUDIO_ID, { built: { number: 2 } }, expect.objectContaining({ subPath: `work/${historyId}` }));
    expect(button('Design')?.getAttribute('aria-pressed') ?? button('Design')?.getAttribute('aria-checked') ?? button('Design')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => lifetime.abort());
    root.remove();
    const kept = studioFixture(1440);
    await act(() => mountDesignPageFixture({ ...kept.context, subPath: `work/${historyId}`, launchInput: { built: { number: 2 } }, hostApi }));
    await vi.waitFor(() => expect(kept.root.querySelector('[data-built], .dce-band.built')).not.toBeNull());
    expect(button('Build again', kept.root)).toBeUndefined();
    await act(async () => button('Design', kept.root)!.click());
    expect(replacePageLocation).toHaveBeenCalledWith(expect.stringContaining('repo-work/ws/desktop/'), expect.objectContaining({ backLocation: `work/${historyId}` }));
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
                if (id === 'discussion.list') return discussions;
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

it('starts saved Work discussions while the admitted package is transferring', async () => {
    const { root, context, work, artifact, discussions } = studioFixture(1440);
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [], fontFaces: [] });
    const packed = { ...artifact, body: { mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
        sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) } };
    const transferring = Promise.withResolvers<void>();
    const releasePackage = Promise.withResolvers<void>();
    const readDiscussions = vi.fn(async () => discussions);
    let mounted!: Promise<void>;
    await act(async () => {
        mounted = mountDesignPageFixture({
            ...context,
            [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
                kind: 'available', acquireTransport: async () => ({
                    async request(operation: PluginHostedWebArtifactBinaryOperationV1) {
                        if (operation.operation !== 'artifact.blob.read') return { kind: 'data', value: 'work' };
                        transferring.resolve();
                        await releasePackage.promise;
                        return { kind: 'data', value: encodeBase64(bytes) };
                    },
                }),
            },
            hostApi: { async executeAction(id: string, value: unknown) {
                if (id === 'artifact.get') return { artifact: packed };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') {
                    expect(value).toEqual({ state: 'active', anchorCanvasArtifactId: 'work' });
                    return readDiscussions();
                }
                throw new Error(id);
            } },
        });
        await transferring.promise;
    });
    const readDuringTransfer = readDiscussions.mock.calls.length;
    const paintedDuringTransfer = root.querySelector('[aria-label="Design canvas"]');
    await act(async () => { releasePackage.resolve(); await mounted; });
    expect(paintedDuringTransfer).toBeNull();
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(readDiscussions).toHaveBeenCalledOnce();
    expect(readDuringTransfer).toBe(1);
});

it('opens an available Work while breakpoint preferences are pending', async () => {
    const { root, context, artifact, discussions } = studioFixture(1440);
    let requestPreferences!: () => void;
    const requested = new Promise<void>(resolve => { requestPreferences = resolve; });
    let resolvePreferences!: (value: { preferences: { breakpoints: number[] } }) => void;
    const preferences = new Promise<{ preferences: { breakpoints: number[] } }>(resolve => { resolvePreferences = resolve; });
    let mounted!: Promise<unknown>;
    await act(async () => {
        mounted = mountDesignPageFixture({ ...context, hostApi: {
            async executeAction(id: string) {
                if (id === 'artifact.get') return { artifact };
                if (id === DESIGN_ACTION_IDS.settings) {
                    requestPreferences();
                    return preferences;
                }
                if (id === 'discussion.list') return discussions;
                throw new Error(id);
            },
        } });
        await requested;
    });
    const canvas = () => root.querySelector('[aria-label="Design canvas"]');
    const openedWhilePending = Boolean(canvas());
    await act(async () => {
        resolvePreferences({ preferences: { breakpoints: [768] } });
        await mounted;
    });
    expect(canvas()).toBeTruthy();
    expect(openedWhilePending).toBe(true);
});

it('keeps the Work open and explains the lost Home connection when breakpoint preferences fail', async () => {
    const { root, context, artifact, discussions, retry } = studioFixture(1440);
    const sentence = 'This Home didn’t answer. Check that it’s running and reachable from this device.';
    const raw = 'Plugin Account KV transport is unavailable';
    await act(async () => {
        await mountDesignPageFixture({ ...context, hostApi: {
            async executeAction(id: string) {
                if (id === 'artifact.get') return { artifact };
                if (id === DESIGN_ACTION_IDS.settings) throw new PluginError({
                    code: 'plugin_account_storage_unavailable', retryable: true, message: raw,
                });
                if (id === 'discussion.list') return discussions;
                throw new Error(id);
            },
            version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
            async presentActionFailure(failure) {
                return { reason: failure.errorCode === 'network_error' ? sentence : failure.message ?? raw,
                    nextStep: null, technicalDetails: [] };
            },
        } });
    });
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(retry.hidden).toBe(false);
    expect(root.querySelector('#status')?.textContent).toBe(sentence);
});

it('reads preferences during a packaged Work transfer and reads its Project and comments once', async () => {
    const { root, context, work, artifact, discussions } = studioFixture(1440);
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [], fontFaces: [] });
    const packed = { ...artifact, provenance: { projectSourceId: 'source' },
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
                if (id === 'discussion.list') return discussions;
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
    expect(calls).toHaveLength(4);
    expect(calls).toEqual(expect.arrayContaining(['artifact.get', DESIGN_ACTION_IDS.settings, 'projects.sources.read', 'discussion.list']));
    expect(beforeTransferSettled).toHaveLength(3);
    expect(beforeTransferSettled).toEqual(expect.arrayContaining(['artifact.get', DESIGN_ACTION_IDS.settings, 'discussion.list']));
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

it.each(['Panel launch', 'Saved improvement', 'Work route'] as const)('starts Keep improving from Session Details with the Session’s own model and connection as reviewer (%s)', async (entry) => {
    const sessionEngine = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        modelSelection: { v: 1, updatedAt: 7, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_own-key', modelId: 'glm-5.3-flash' } } };
    const { root, artifact, context, discussions } = studioFixture(1440);
    const frameId = 'pricing-page';
    const panelRunId = 'ef9ecc8b-7f6a-4ce2-995f-b27c6f7a8b7e';
    const starts: unknown[] = [];
    const readSession = vi.fn(async (id: string, options: { includeActivity?: boolean; includeModelSelection?: boolean }) => {
        if (id !== 'session' || options.includeActivity !== false) return null;
        return { ...sessionEngine, ...(options.includeModelSelection ? {} : { modelSelection: undefined }), agent: { displayName: 'Codex' } };
    });
    const executeAction = async (id: string, input: unknown) => {
        if (id === 'artifact.get') return { artifact };
        if (id === 'discussion.list') return discussions;
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'action.options.resolve') return { options: [
            { value: 'agent:happier.agent.claude/claude', label: 'Claude' },
            { value: 'agent:happier.agent.codex/codex', label: 'Codex' },
        ] };
        if (id !== DESIGN_ACTION_IDS.panelStart) throw new Error(id);
        starts.push(input);
        return { runId: 'next-run' };
    };
    await act(() => mountDesignPageFixture({ ...context,
        surface: { ...context.surface, target: { kind: 'session', sessionId: 'session' } },
        ...(entry !== 'Work route' ? {
            subPath: undefined, launchInput: { artifactId: 'work', revision: artifact.revision, frameId, panelRunId,
                ...(entry === 'Saved improvement' ? { round: { runId: panelRunId, round: 2 } } : {}) },
        } : {}),
        hostApi: { executeAction, readSession },
    }));
    expect(readSession).not.toHaveBeenCalled();
    // Keep improving is the first item of the foot's "…", never a fourth button beside Implement.
    expect([...root.querySelectorAll('.dce-dfoot > button')].map(button => button.textContent?.trim())).not.toContain('Keep improving');
    await act(async () => root.querySelector<HTMLButtonElement>('.dce-dfoot [aria-label=More]')?.click());
    const actions = [...root.querySelectorAll('[role=menuitem]')];
    expect(actions.some(item => item.textContent?.trim().startsWith('Regenerate'))).toBe(entry === 'Panel launch');
    const keep = actions.find(item => item.textContent?.startsWith('Keep improving'));
    expect(keep?.textContent).toContain('Judged rounds on any model');
    await act(async () => (keep as HTMLButtonElement | undefined)?.click());
    const sheet = root.querySelector('[role=dialog][aria-modal=true]');
    expect(sheet?.textContent).toContain('Your session stays on Codex · glm-5.3-flash');
    expect(readSession).toHaveBeenCalledOnce();
    await act(async () => sheet?.querySelector<HTMLButtonElement>('button[type=submit]')?.click());
    expect(starts).toEqual([expect.objectContaining({
        sessionId: 'session', engines: [sessionEngine], judgeEngine: sessionEngine,
        ...(entry === 'Work route' ? { brief: expect.stringMatching(/^Improve /) }
            : { previous: { runId: panelRunId, round: entry === 'Saved improvement' ? 2 : 1 } }),
        improve: { ref: { serverId: 'home', artifactId: 'work' }, revision: artifact.revision, frameId, rounds: 3 },
    })]);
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
        if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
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
        if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        if (id === DESIGN_ACTION_IDS.edit) return runEdit(input);
        throw new Error(id);
    });
    await act(() => mountDesignPageFixture({
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request }),
        },
        surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope },
        launchInput: STUDIO_PROJECT, subPath: 'work/work', signal: lifetime.signal, hostApi: { executeAction },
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

it.each(['saved', 'refused', 'needs approval', 'approved before retry', 'changed by someone else', 'closed'] as const)(
    'Implement waits for an edit that ends %s, and sends only a saved revision, once', async outcome => {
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
    const textId = frame.layerTree.nodes[frame.layerTree.roots[0]!]!.children[0]!;
    const ref = { serverId: 'home', artifactId: 'work' };
    const opened = { headerVersion: 1, bodyVersion: 2 };
    let body = JSON.stringify(work);
    let revision = opened;
    const artifact = () => ({ artifactId: 'work', header: { kind: work.kind, title: 'Pricing' },
        ownerAccountId: 'owner', access: 'owner', body, revision, seq: 1, createdAt: 1, updatedAt: 1 });
    const accountScope = { serverId: 'home', accountId: 'owner' };
    const runEdit = (input: unknown) => designActions[DESIGN_ACTION_IDS.edit].run(input, {
        accountScope, signal: new AbortController().signal, services: { actions: { async execute(action: string, value: unknown) {
            if (action === 'artifact.get') return { artifact: artifact() };
            const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
            if (!('body' in update) || typeof update.body !== 'string') throw new Error(action);
            body = update.body;
            revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
            return { artifactId: 'work', revision };
        } } },
    } as unknown as PluginAccountActionContext);
    const handoffs: unknown[] = [];
    let release!: () => void;
    const saving = new Promise<void>(resolve => { release = resolve; });
    let authorizedEdit: unknown;
    const executeAction = async (id: string, input: unknown) => {
        if (id === 'artifact.get') return { artifact: artifact() };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        if (id === DESIGN_ACTION_IDS.mixHandoff) { handoffs.push(input); return {}; }
        if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
        await saving;
        if (outcome === 'refused') throw new PluginError({ code: 'unavailable', message: 'The Home could not be reached.' });
        if (outcome === 'needs approval' || outcome === 'approved before retry') {
            authorizedEdit = input;
            return { kind: 'approval_request_created', artifactId: 'edit-approval', actionId: id };
        }
        return runEdit(input);
    };
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'session', sessionId: 'session' }, accountScope },
        launchInput: { artifactId: 'work', frameId: frame.frameId }, signal: lifetime.signal, hostApi: { executeAction },
    }));
    const layer = root.querySelector(`[data-dce-placement^="${frame.frameId}:"]`)!.shadowRoot!.querySelector<HTMLElement>('[data-sc-layer]')!;
    await act(async () => {
        layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        layer.textContent = 'Edited';
        layer.dispatchEvent(new FocusEvent('blur'));
    });
    const implement = () => [...root.querySelectorAll('button')].find(button => button.textContent?.startsWith('Build this'))!;
    const status = root.querySelector('#status')!;
    const reason = { saved: '', closed: '', refused: 'The Home could not be reached.', 'changed by someone else': 'The Design work changed.',
        'needs approval': 'Approve the request to finish adding the layer edit.',
        'approved before retry': 'Approve the request to finish adding the layer edit.' }[outcome];
    await act(async () => implement().click());
    await act(async () => implement().click());
    expect(handoffs).toEqual([]);
    if (outcome === 'changed by someone else') await runEdit({ ref, expectedRevision: opened, frameId: frame.frameId,
        expectedFrameRevision: frame.frameRevision, mutationId: 'other', operations: [{ op: 'set_text', nodeId: textId, text: 'Theirs' }] });
    if (outcome === 'closed') await act(async () => lifetime.abort());
    await act(async () => release());
    await vi.waitFor(() => expect(outcome === 'closed' || implement().disabled === false).toBe(true));
    if (outcome !== 'saved') {
        expect(handoffs).toEqual([]);
        expect(status.textContent).toContain(reason);
        if (outcome === 'closed') return;
        if (outcome === 'approved before retry') {
            expect(authorizedEdit).toBeDefined();
            await runEdit(authorizedEdit);
            expect(revision).not.toEqual(opened);
            await act(async () => lifetime.abort());
            const reopened = new AbortController();
            onTestFinished(async () => { await act(async () => reopened.abort()); });
            await act(() => mountDesignPageFixture({
                surface: { mount: { kind: 'page' }, target: { kind: 'session', sessionId: 'session' }, accountScope },
                launchInput: { artifactId: 'work', frameId: frame.frameId }, signal: reopened.signal, hostApi: { executeAction },
            }));
        }
        // The editor shows the saved design again; a new press sends that.
        await act(async () => implement().click());
        await vi.waitFor(() => expect(handoffs).toHaveLength(1));
        const shown = DesignWorkV1Schema.parse(JSON.parse(body)).frames[frame.frameId]!;
        expect(handoffs).toEqual([expect.objectContaining({ destination: {
            ref, revision, frameId: frame.frameId, frameRevision: shown.frameRevision,
        } })]);
        return;
    }
    const saved = DesignWorkV1Schema.parse(JSON.parse(body)).frames[frame.frameId]!;
    expect(saved.frameRevision).toBeGreaterThan(frame.frameRevision);
    expect(handoffs).toEqual([expect.objectContaining({ sessionId: 'session', destination: {
        ref, revision: { headerVersion: 1, bodyVersion: 3 }, frameId: frame.frameId, frameRevision: saved.frameRevision,
    } })]);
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
        if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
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
    expect(executeAction.mock.calls.slice(0, 3).map(([id]) => id)).toEqual(['artifact.list', 'artifact.get', 'artifact.get']);
    const followUps = executeAction.mock.calls.slice(3);
    expect(followUps).toHaveLength(2);
    expect(followUps.map(([id]) => id)).toEqual(expect.arrayContaining([DESIGN_ACTION_IDS.settings, 'discussion.list']));
    expect(followUps.find(([id]) => id === 'discussion.list')?.[1]).toEqual({ state: 'active', anchorCanvasArtifactId: 'Second' });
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
        if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        throw new Error(id);
    });
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'app' },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        launchInput: STUDIO_PROJECT, subPath: 'work/original', signal: lifetime.signal,
        hostApi: { executeAction, replacePageLocation: async (subPath: string) => ({ subPath }) },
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

it('H-R4-1 inserts a PNG and its new layer through one own-Account Design edit', async () => {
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
        if (id === 'discussion.list') return discussions;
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
    const imageInput = (await openInsertPanel(root, 'uploads')).querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
    const file = new File([png], 'hero.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => png.buffer });
    Object.defineProperty(imageInput, 'files', { value: [file], configurable: true });
    await act(async () => imageInput.dispatchEvent(new Event('change', { bubbles: true })));
    expect(request.mock.calls.some(([op]) => op.operation === 'artifact.blob.stage')).toBe(false);
    expect(executeAction.mock.calls.some(([id]) => id === 'artifact.update')).toBe(false);
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.edit, expect.objectContaining({
        ref: expect.objectContaining({ artifactId: 'work' }), image: { mime: 'image/png', data: expect.any(String) },
    }), expect.anything());
    expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.assetsAdd)).toBe(false);
});

it.each([true, false])('opens revoked link review in Studio with retained stickers (pack readable: %s)', async (packReadable) => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const content = {
        v: 1,
        parts: buildDesignCommentParts({ text: packReadable ? '' : 'Tighten hero spacing', expressions: [
            { kind: 'pack_asset', packId: 'old-review', version: '1', assetId: 'party-cat', label: 'Party cat' },
        ] }),
        publicReview: { name: 'Samira' },
    };
    const contentBase64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
        if (id === 'artifact.get') return { artifact };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list' && 'anchorCanvasArtifactId' in input) return discussions;
        if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: 'preview-1', frozenAt: 1 }] };
        if (id === 'artifact.public_link.list') return { publicShares: [] };
        if (id === 'discussion.list') {
            return {
                v: 1,
                serverId: 'home',
                nextCursor: null,
                incomplete: false,
                discussions: [
                    {
                        id: 'disc-revoked-1',
                        ownerAccountId: 'owner',
                        encryptionMode: 'plain',
                        anchor: null,
                        access: 'owner',
                        keyReadiness: true,
                        dataEncryptionKey: null,
                        creationLocalId: null,
                        title: 'Public review',
                        latestMessage: {
                            id: 'm1',
                            localId: null,
                            seq: 1,
                            authorAccountId: null,
                            accountActor: null,
                            producerV1: { v: 1, kind: 'public_share_guest', shareId: 'share-old' },
                            content,
                            createdAt: 1_700_000_000_000,
                        },
                        messageSeq: 1,
                        lastReadSeq: 0,
                        unreadCount: 1,
                        unreadMentionCount: 0,
                        recentAuthorAccountIds: [],
                        archivedAt: null,
                        capabilities: {
                            postMessages: true,
                            rename: true,
                            archive: true,
                            restore: false,
                            askAgent: false,
                            sendToSession: false,
                            manageAccess: true,
                            leave: false,
                        },
                    },
                ],
            };
        }
        if (id === 'discussion.read' && input.discussionId === 'disc-revoked-1') {
            return {
                v: 1,
                serverId: 'home',
                discussionId: 'disc-revoked-1',
                messageSeq: 1,
                hasMoreOlder: false,
                incomplete: false,
                messages: [
                    {
                        id: 'm1',
                        discussionId: 'disc-revoked-1',
                        localId: null,
                        seq: 1,
                        authorAccountId: null,
                        accountActor: null,
                        producerV1: { v: 1, kind: 'public_share_guest', shareId: 'share-old' },
                        mentionedAccountIds: [],
                        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'disc-revoked-1' }, messageId: 'm1' },
                        content,
                        createdAt: 1_700_000_000_000,
                    },
                ],
            };
        }
        throw new Error(`unexpected action: ${id} (${JSON.stringify(input)})`);
    });
    await act(() => mountDesignPageFixture({ ...context, hostApi: {
        executeAction,
        version: () => ({ methods: ['resolveExpression'] }),
        resolveExpression: async () => packReadable
            ? { kind: 'pack_asset', mediaType: 'image/gif', contentBase64, alt: 'Party cat' }
            : { kind: 'unavailable', label: 'Party cat' },
    } }));
    const commentsTab = [...root.querySelectorAll<HTMLButtonElement>('button[role="tab"]')]
        .find(btn => btn.textContent?.includes('Comments'));
    expect(commentsTab).toBeTruthy();
    await act(async () => { commentsTab!.click(); });
    const threadSelector = '[aria-label="Previous link reviews"] button[data-previous-link-thread]';
    await vi.waitFor(() => expect(root.querySelector(threadSelector)).not.toBeNull());
    await act(async () => root.querySelector<HTMLButtonElement>(threadSelector)!.click());
    await vi.waitFor(() => {
        expect(root.textContent).toContain('Previous link reviews');
        const reply = root.querySelector('.dce-prev-replies');
        expect(reply).not.toBeNull();
        if (packReadable) {
            expect(reply?.querySelector<HTMLImageElement>('img[alt=":Party cat:"]')?.src).toBe(`data:image/gif;base64,${contentBase64}`);
        } else {
            expect(reply?.textContent).toContain('Tighten hero spacing :Party cat:');
            expect(reply?.querySelector('img[alt=":Party cat:"]')).toBeNull();
        }
    });
    expect(executeAction).toHaveBeenCalledWith('discussion.list', expect.objectContaining({ state: 'active' }), expect.anything());
    expect(executeAction).toHaveBeenCalledWith('discussion.read', expect.objectContaining({ discussionId: 'disc-revoked-1' }), expect.anything());
});

it.each(['internal note', 'guest post'] as const)('shows only outward messages for the revoked link of Work A when the latest message is a %s', async (latest) => {
    const { root, artifact, context, discussions } = studioFixture(1440);
    const makeDiscussion = (id: string, shareId: string, text: string, reviewer: string) => ({
        id,
        ownerAccountId: 'owner',
        encryptionMode: 'plain' as const,
        anchor: null,
        access: 'owner' as const,
        keyReadiness: true,
        dataEncryptionKey: null,
        creationLocalId: null,
        title: 'Public review',
        latestMessage: {
            id: `msg-${id}`,
            localId: null,
            seq: 1,
            authorAccountId: null,
            accountActor: null,
            producerV1: { v: 1 as const, kind: 'public_share_guest' as const, shareId },
            content: { v: 1 as const, parts: [{ t: 'text' as const, text }], publicReview: { name: reviewer } },
            createdAt: 1_700_000_000_000,
        },
        messageSeq: 1,
        lastReadSeq: 0,
        unreadCount: 1,
        unreadMentionCount: 0,
        recentAuthorAccountIds: [],
        archivedAt: null,
        capabilities: {
            postMessages: true,
            rename: true,
            archive: true,
            restore: false,
            askAgent: false,
            sendToSession: false,
            manageAccess: true,
            leave: false,
        },
    });
    const workABase = makeDiscussion('disc-work-a', 'share-a', 'Work A feedback', 'Alice');
    const guest = workABase.latestMessage;
    const outward = {
        ...guest, id: 'public-answer', seq: 2, producerV1: null, authorAccountId: 'owner',
        createdAt: guest.createdAt + 1,
        content: { v: 1, parts: [{ t: 'text', text: 'Public answer from the owner' }], publicReview: { name: 'Owner' } },
    };
    const internal = {
        ...outward, id: 'private-note', seq: 3, createdAt: guest.createdAt + 2,
        content: { v: 1, parts: [{ t: 'text', text: 'Private note from the owner' }] },
    };
    const otherGuest = {
        ...guest, id: 'second-guest', seq: 4, createdAt: guest.createdAt + 3,
        content: { v: 1, parts: [{ t: 'text', text: 'Last guest feedback' }], publicReview: { name: 'Chris' } },
    };
    const latestMessage = latest === 'internal note' ? internal : otherGuest;
    const workADiscussion = { ...workABase, latestMessage, messageSeq: latestMessage.seq };
    const workBDiscussion = makeDiscussion('disc-work-b', 'share-b', 'Work B feedback', 'Bob');
    const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
        if (id === 'artifact.get') return { artifact };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'discussion.list' && 'anchorCanvasArtifactId' in input) return discussions;
        if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: 'preview-work-a', frozenAt: 1 }] };
        if (id === 'artifact.public_link.list') return { publicShares: [] };
        if (id === 'discussion.list') {
            const scoped = input.publicReviewArtifactId === 'preview-work-a'
                ? [workADiscussion]
                : input.publicReviewArtifactId === 'preview-work-b'
                    ? [workBDiscussion]
                    : [workADiscussion, workBDiscussion];
            return {
                v: 1,
                serverId: 'home',
                nextCursor: null,
                incomplete: false,
                discussions: scoped,
            };
        }
        if (id === 'discussion.read' && (input.discussionId === 'disc-work-a' || input.discussionId === 'disc-work-b')) {
            const isWorkA = input.discussionId === 'disc-work-a';
            if (isWorkA) {
                const readPage = input.beforeSeq === undefined
                    ? (latest === 'internal note' ? [outward, internal] : [outward, internal, otherGuest])
                    : [guest];
                return {
                    v: 1, serverId: 'home', discussionId: workADiscussion.id, messageSeq: latestMessage.seq,
                    hasMoreOlder: input.beforeSeq === undefined, incomplete: false,
                    messages: readPage.map(row => ({
                        ...row, discussionId: workADiscussion.id, mentionedAccountIds: [],
                        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: workADiscussion.id }, messageId: row.id },
                        ...(row.authorAccountId ? { replyTarget: { kind: 'message', messageId: guest.id } } : {}),
                    })),
                };
            }
            return {
                v: 1,
                serverId: 'home',
                discussionId: input.discussionId,
                messageSeq: 1,
                hasMoreOlder: false,
                incomplete: false,
                messages: [
                    {
                        id: isWorkA ? 'msg-disc-work-a' : 'msg-disc-work-b',
                        discussionId: input.discussionId,
                        localId: null,
                        seq: 1,
                        authorAccountId: null,
                        accountActor: null,
                        producerV1: { v: 1, kind: 'public_share_guest', shareId: isWorkA ? 'share-a' : 'share-b' },
                        mentionedAccountIds: [],
                        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: input.discussionId }, messageId: isWorkA ? 'msg-disc-work-a' : 'msg-disc-work-b' },
                        content: { v: 1, parts: [{ t: 'text', text: isWorkA ? 'Work A feedback' : 'Work B feedback' }], publicReview: { name: isWorkA ? 'Alice' : 'Bob' } },
                        createdAt: 1_700_000_000_000,
                    },
                ],
            };
        }
        throw new Error(`unexpected action: ${id} (${JSON.stringify(input)})`);
    });
    await act(() => mountDesignPageFixture({ ...context, hostApi: { executeAction } }));
    const commentsTab = [...root.querySelectorAll<HTMLButtonElement>('button[role="tab"]')]
        .find(btn => btn.textContent?.includes('Comments'));
    expect(commentsTab).toBeTruthy();
    await act(async () => { commentsTab!.click(); });
    await vi.waitFor(() => {
        expect(root.textContent).toContain('Work A feedback');
    });
    const previousReview = [...root.querySelectorAll<HTMLButtonElement>('[data-previous-link-thread]')]
        .find(button => button.textContent?.includes('Work A feedback'))!;
    await act(async () => previousReview.click());
    expect(root.textContent).toContain('Public answer from the owner');
    expect(root.textContent).not.toContain('Private note from the owner');
    expect(root.textContent).not.toContain('Work B feedback');
    expect(executeAction).toHaveBeenCalledWith(
        'discussion.list',
        expect.objectContaining({ state: 'active', publicReviewArtifactId: 'preview-work-a' }),
        expect.anything(),
    );
    expect(executeAction).not.toHaveBeenCalledWith(
        'discussion.read',
        expect.objectContaining({ discussionId: 'disc-work-b' }),
        expect.anything(),
    );
});

async function chooseFile(root: HTMLElement, name: string, text: () => Promise<string>) {
    const file = new File([], name);
    Object.defineProperty(file, 'text', { value: text });
    await pickFile(root, file);
}
async function pickFile(root: HTMLElement, file: File) {
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
}
const pressText = (root: HTMLElement, text: string) =>
    act(async () => [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === text)!.click());

it.each([1440, 390])('returns from Project system setup to the open Save to library draft at %ipx', async width => {
    const { root, lifetime, context, artifact, discussions } = studioFixture(width);
    const dialog = HTMLDialogElement.prototype;
    if (typeof dialog.showModal !== 'function') {
        // This DOM fixture lacks the browser's native dialog methods.
        const methods = Object.getOwnPropertyDescriptors(dialog);
        Object.defineProperties(dialog, {
            showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
            close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
        });
        onTestFinished(async () => {
            await act(async () => lifetime.abort());
            for (const method of ['showModal', 'close'] as const) {
                if (methods[method]) Object.defineProperty(dialog, method, methods[method]);
                else Reflect.deleteProperty(dialog, method);
            }
        });
    }
    const project = { ...STUDIO_PROJECT.project, sourceId: 'source' };
    const source = { id: project.sourceId, revision: 1, name: project.name,
        owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner' };
    const artifactId = 'project-system';
    const revision = { headerVersion: 1, bodyVersion: 2 };
    let written: ReturnType<typeof ArtifactActionInputSchemasV1['artifact.create']['parse']> | undefined;
    let attached = false;
    const attach = vi.fn();
    await act(() => mountDesignPageFixture({
        ...context, launchInput: { project },
        hostApi: { async executeAction(id: string, value: unknown) {
            if (id === 'artifact.get') {
                const read = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
                return { artifact: read.artifactId === artifactId
                    ? { ...artifact, ...written, artifactId, revision }
                    : { ...artifact, provenance: { projectKey: project.projectKey, projectSourceId: source.id } } };
            }
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return discussions;
            if (id === 'projects.sources.read') return { ok: true, source, canManage: true };
            if (id === 'artifact.list') return { items: attached ? [{ artifactId, access: 'owner', header: written?.header }] : [], nextCursor: null };
            if (id === DESIGN_ACTION_IDS.extract) return { evidence: extractDesignEvidence({ source: 'screenshot', locator: 'screen.png',
                revision: 'r1', palette: ['#112233'] }) };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(value as never);
            if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [] };
            if (id === 'artifact.create') {
                written = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
                return { artifactId, revision };
            }
            if (id === DESIGN_ACTION_IDS.attach) {
                attached = true;
                attach(value);
                return { source: { ...source, revision: 2, attachments: [{ purpose: 'design_system',
                    ref: { kind: 'design_system', artifactId }, revision: { kind: 'published', bodyVersion: revision.bodyVersion } }] } };
            }
            throw new Error(id);
        } },
    }));
    const heroActions = () => root.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]');
    if (!heroActions()) await pressText(root, 'Layers');
    expect(heroActions()).not.toBeNull();
    await act(async () => heroActions()!.click());
    await pressText(root, 'Save to library…');
    const draft = root.querySelector<HTMLElement>('[data-testid="design-save-to-library"]')!;
    const name = draft.querySelector<HTMLInputElement>('input[aria-label="Name"]') ?? draft.querySelector('input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'My component');
        name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const destination = () => draft.querySelector<HTMLButtonElement>('button[aria-label^="Save to:"]');
    await act(async () => destination()!.click());
    const setup = [...draft.querySelectorAll('button')].find(button => button.textContent?.includes('Create or attach a system for Project'));
    expect(setup).toBeDefined();
    await act(async () => setup!.click());
    expect(root.querySelector('[data-testid="design-save-to-library"]')).toBe(draft);
    const setupDialog = root.querySelector<HTMLDialogElement>('dialog[aria-label^="Create or attach a system"]')!;
    expect(setupDialog.open).toBe(true);
    const projected = setupDialog.querySelector('[aria-label="Drop or paste references"]')!;
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
    const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0));
    Object.defineProperty(event, 'clipboardData', { value: { files: [new File([bytes.buffer], 'screen.png', { type: 'image/png' })], getData: () => '' } });
    await act(async () => projected.dispatchEvent(event));
    await vi.waitFor(() => expect(projected.textContent).toContain('screen.png'));
    await pressText(setupDialog, 'Extract');
    const save = [...setupDialog.querySelectorAll<HTMLButtonElement>('button')].find(button =>
        button.getAttribute('aria-label') === 'Save to Project' || button.textContent?.trim() === 'Save to Project' || button.textContent?.trim() === 'Save')!;
    expect(save).toBeDefined();
    await act(async () => save.click());
    expect(attach).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sourceId: source.id, artifactId, expectedRevision: 1 }));
    expect(root.querySelector('[data-testid="design-save-to-library"]')).toBe(draft);
    expect(destination()?.getAttribute('aria-label')).toBe('Save to: Project design system');
    expect(name.value).toBe('My component');
    expect([...draft.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save to library')?.disabled).toBe(false);
});

it.each([
    [390, 'direct'],
    [390, 'team launch'],
    [1440, 'team'],
    [1440, 'cancelled'],
] as const)('saves imported design systems to the displayed destination at %ipx (%s)', async (width, choice) => {
    const { root, context, artifact } = studioFixture(width);
    const owner = { kind: 'team', teamId: 'team' } as const;
    const selectActionInput = vi.fn(async () => choice === 'cancelled'
        ? { kind: 'cancelled' as const }
        : { kind: 'artifactOwner' as const, label: 'Platform', owner });
    const writes: Array<ReturnType<typeof ArtifactActionInputSchemasV1['artifact.create']['parse']>> = [];
    const replacePageLocation = vi.fn(async (subPath: string) => ({ subPath }));
    await act(() => mountDesignPageFixture({
        ...context, subPath: 'import',
        ...(choice === 'team launch' ? { launchInput: { owner, ownerLabel: 'Platform' } } : {}),
        hostApi: {
            selectActionInput, replacePageLocation,
            executeAction: async (id: string, input: unknown) => {
                if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
                if (id === 'artifact.create') {
                    writes.push(ArtifactActionInputSchemasV1['artifact.create'].parse(input));
                    return { artifactId: 'harbor', revision: artifact.revision };
                }
                if (id === 'artifact.get') {
                    const written = writes[0];
                    return { artifact: { ...artifact, ...written, artifactId: 'harbor' } };
                }
                throw new Error(id);
            },
        },
    }));
    await chooseFile(root, 'DESIGN.md', async () => '# Harbor\n\n## Voice\nCalm.');
    const ownerRow = [...root.querySelectorAll<HTMLElement>('.dss-owner button, .dss-owner [role="button"]')]
        .find(row => row.textContent?.startsWith('Owner'));
    const initialLabel = ownerRow?.textContent;
    expect(selectActionInput).not.toHaveBeenCalled();
    if (choice === 'team' || choice === 'cancelled') {
        expect(ownerRow).toBeDefined();
        await act(async () => ownerRow!.click());
        expect(selectActionInput).toHaveBeenCalledExactlyOnceWith({
            hostAction: { action: 'artifact.create', projection: 'artifactOwner' }, purpose: 'create',
        }, { signal: expect.anything() });
        expect(ownerRow?.textContent).toContain(choice === 'team' ? 'Platform' : 'Yours');
        expect(writes).toEqual([]);
    }
    await pressText(root, width === 390 ? 'Save' : 'Save design system');
    expect(selectActionInput).toHaveBeenCalledTimes(choice === 'team' || choice === 'cancelled' ? 1 : 0);
    expect(initialLabel).toContain(choice === 'team launch' ? 'Platform' : 'Yours');
    const savesToTeam = choice === 'team' || choice === 'team launch';
    expect(writes).toEqual([expect.objectContaining({
        header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: expect.any(String) },
        ...(savesToTeam ? { owner } : {}),
    })]);
    if (!savesToTeam) expect(writes[0]).not.toHaveProperty('owner');
    expect(replacePageLocation).toHaveBeenCalledWith('system/harbor', expect.anything());
});

it.each(['opening a system', 'importing a Figma file', 'finding a checkout', 'saving an imported system'] as const)(
    'says in the host’s words why %s was refused', async (step) => {
    const presentActionFailure = vi.fn(async (_failure: unknown) => ({
        reason: 'No machine could run this.', nextStep: 'Choose an online machine, or add one first.', technicalDetails: [],
    }));
    const { root, context } = studioFixture(1440);
    await act(() => mountDesignPageFixture({
        ...context,
        subPath: step === 'opening a system' ? 'system/harbor' : 'import',
        ...(step === 'importing a Figma file' ? { launchInput: { starter: 'figma' } } : {}),
        hostApi: {
            version: () => ({ methods: ['presentActionFailure'] }), presentActionFailure,
            executeAction: async (id: string, input: unknown) => {
                if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
                throw new PluginError({ code: 'target_unavailable' });
            },
        },
    }));
    if (step === 'importing a Figma file') await chooseFile(root, 'design.json', async () => '{"document":{}}');
    if (step === 'finding a checkout') await pressText(root, 'Choose Project checkout');
    if (step === 'saving an imported system') {
        await chooseFile(root, 'DESIGN.md', async () => '# Harbor\n\n## Voice\nCalm.');
        await pressText(root, 'Save design system');
    }
    await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent)
        .toBe('No machine could run this. Choose an online machine, or add one first.'));
    expect(presentActionFailure).toHaveBeenCalledWith({ ok: false, errorCode: 'target_unavailable' }, expect.anything());
});

it.each([
    ['figma', 'refusal'], ['DESIGN.md', 'refusal'], ['assets', 'refusal'], ['figma', 'approval'], ['assets', 'approval'],
] as const)('handles the selected %s file after %s', async (origin, outcome) => {
    const { root, context, artifact, discussions } = studioFixture(1440);
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII='), char => char.charCodeAt(0));
    const createFile = (name: string) => {
        const read = origin === 'assets'
            ? vi.fn(async () => png.buffer)
            : vi.fn(async () => origin === 'figma' ? '{"document":{}}' : `# ${name}\n\n## Voice\nCalm.`);
        const file = origin === 'assets'
            ? new File([png], `${name}.png`, { type: 'image/png' })
            : new File([], `${name}.${origin === 'figma' ? 'json' : 'md'}`);
        Object.defineProperty(file, origin === 'assets' ? 'arrayBuffer' : 'text', { value: read });
        return { file, read };
    };
    const actionId = origin === 'figma' ? DESIGN_ACTION_IDS.importFigma : origin === 'assets' ? 'artifact.create' : DESIGN_ACTION_IDS.blend;
    const attempts = vi.fn();
    await act(() => mountDesignPageFixture({
        ...context, subPath: 'import',
        ...(origin === 'DESIGN.md' ? {} : { launchInput: { starter: origin } }),
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request: async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
                if (operation.operation === 'artifact.blob.stage') return { kind: 'data', value: operation.arguments[0].uploadHandle };
                if (operation.operation === 'artifact.blob.release') return { kind: 'data', value: null };
                throw new Error(operation.operation);
            } }),
        },
        hostApi: {
            replacePageLocation: async (subPath: string) => ({ subPath }),
            executeAction: async (id: string, input: unknown) => {
                if (id === 'artifact.get') return { artifact };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions;
                if (id !== actionId) throw new Error(id);
                attempts(input);
                if (outcome === 'approval') return { kind: 'approval_request_created', artifactId: 'approval', actionId };
                if (attempts.mock.calls.length < 3) throw new PluginError({ code: 'target_unavailable' });
                return origin === 'DESIGN.md' ? blendDesignSystem(input as never)
                    : { artifactId: 'work', diagnostics: [], revision: artifact.revision };
            },
        },
    }));
    // Assets show what was picked first; the button that imports them is also the one to press again.
    const importAssets = origin === 'assets';
    const retry = () => [...root.querySelectorAll('button')].find(button => !button.hidden && button.textContent?.trim() === (importAssets ? 'Import into design' : 'Retry'));
    const pick = async (file: File) => {
        await pickFile(root, file);
        if (!importAssets) return;
        await vi.waitFor(() => expect(retry()).toBeDefined());
        await act(async () => retry()!.click());
    };
    const picked = createFile('first');
    await pick(picked.file);
    await vi.waitFor(() => expect(attempts).toHaveBeenCalledOnce());
    if (outcome === 'approval') {
        const role = origin === 'figma' ? 'status' : 'alert';
        const message = origin === 'figma'
            ? 'Approve the request to finish importing from Figma.' : 'Approve the request to finish importing assets.';
        await vi.waitFor(() => {
            expect([...root.querySelectorAll(`[role="${role}"]`)].map(notice => notice.textContent?.trim())).toContain(message);
        });
        if (!importAssets) expect(retry()).toBeUndefined();
        expect(root.querySelector('[aria-label="Design canvas"]')).toBeNull();
        return;
    }
    expect(retry()).toBeDefined();
    await act(async () => retry()!.click());
    // The picked assets are kept; a file is read again for every try.
    const reads = importAssets ? 1 : 2;
    expect(picked.read).toHaveBeenCalledTimes(reads);
    await vi.waitFor(() => expect(attempts).toHaveBeenCalledTimes(2));
    expect(retry()).toBeDefined();
    const replacement = createFile('replacement');
    await pick(replacement.file);
    expect(picked.read).toHaveBeenCalledTimes(reads);
    expect(replacement.read).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(attempts).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(retry()).toBeUndefined());
    if (origin === 'DESIGN.md') expect(root.textContent).toContain('Save design system');
    else expect(root.querySelector('[aria-label="Design canvas"]')).not.toBeNull();
});

it('never shows schema or runtime text for a deleted system or a file the browser can no longer read', async () => {
    const deleted = studioFixture(1440);
    await act(() => mountDesignPageFixture({ ...deleted.context, subPath: 'system/harbor',
        hostApi: { executeAction: async () => ({ artifact: null }) } }));
    await vi.waitFor(() => expect(deleted.root.querySelector('[role=alert]')?.textContent)
        .toBe('This design could not be found. It may have been deleted, or it is no longer shared with you.'));
    await act(async () => deleted.lifetime.abort());
    deleted.root.remove();

    const moved = studioFixture(1440);
    await act(() => mountDesignPageFixture({ ...moved.context, subPath: 'import', launchInput: { starter: 'figma' },
        hostApi: { executeAction: async () => undefined } }));
    await chooseFile(moved.root, 'design.json', async () => {
        throw new DOMException('A requested file or directory could not be found at the time an operation was processed.', 'NotFoundError');
    });
    await vi.waitFor(() => expect(moved.root.querySelector('[role=alert]')?.textContent).toBe('The Figma file could not be imported.'));
});

it.each(['page Retry', 'picker confirmation'])('places each asset once after partial Studio import via %s', async entry => {
    const { root, context, lifetime, work, artifact, discussions, retry } = studioFixture(1440);
    let bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [], fontFaces: [] });
    let head = artifact.revision;
    const readArtifact = () => ({ ...artifact, revision: head, body: { mime: DESIGN_PACKAGE_MIME_V1,
        blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf', sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) } });
    const attempts: string[][] = [];
    function placedAssets(packageBytes: Uint8Array) {
        const saved = DesignWorkV1Schema.parse(JSON.parse(decodeDesignPackageV1(packageBytes).snapshot));
        return Object.values(saved.frames).flatMap(frame => Object.values(frame.layerTree.nodes)
            .flatMap(node => node.kind === 'element' && node.tag === 'img' ? [node.attributes.alt] : []));
    }
    const actionContext = {
        accountScope: context.surface.accountScope, signal: lifetime.signal,
        services: { actions: { async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
            if (id === 'artifact.get') {
                options?.artifactBinaryTransfer?.opened?.(artifact.artifactId, bytes);
                return { artifact: readArtifact() };
            }
            if (id !== 'artifact.update') throw new Error(id);
            const destination = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
            if (!('uploadHandle' in destination)) throw new Error('Expected the staged package');
            const upload = options?.artifactBinaryTransfer?.consume?.(destination);
            if (!upload) throw new Error('The Artifact owner did not receive the package');
            attempts.push(placedAssets(upload.bytes));
            if (attempts.length === 2) throw new PluginError({ code: 'action_failed' });
            expect(destination.expectedRevision).toEqual(head);
            bytes = upload.bytes;
            head = { ...head, bodyVersion: head.bodyVersion + 1 };
            return { artifactId: artifact.artifactId, revision: head };
        } } },
    } as unknown as PluginAccountActionContext;
    await act(() => mountDesignPageFixture({
        ...context,
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request: async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
                if (operation.operation === 'artifact.blob.read') return { kind: 'data', value: encodeBase64(bytes) };
                if (operation.operation === 'artifact.blob.release') return { kind: 'data', value: null };
                throw new Error(operation.operation);
            } }),
        },
        hostApi: { async executeAction(id: string, input: unknown) {
            if (id === 'artifact.get') return { artifact: readArtifact() };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return discussions;
            if (id === DESIGN_ACTION_IDS.edit) return designActions[id].run(input, actionContext);
            throw new Error(id);
        } },
    }));
    const panel = await openInsertPanel(root, 'uploads');
    await act(async () => insertChoice(panel, 'Import assets').click());
    const names = ['circle.svg', 'rect.svg', 'ellipse.svg'];
    const files = names.map(name => {
        const svg = `<svg viewBox="0 0 10 10"><${name.split('.')[0]}/></svg>`;
        const file = new File([svg], name, { type: 'image/svg+xml' });
        Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
        return file;
    });
    const chooser = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
    Object.defineProperty(chooser, 'files', { value: files });
    await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
    const sheet = () => root.querySelector('[role="dialog"][aria-label="Import assets"]');
    const submit = [...sheet()!.querySelectorAll('button')].find(button => button.textContent === 'Import into design')!;
    await act(async () => submit.click());
    expect(placedAssets(bytes)).toEqual(names.slice(0, 1));
    expect(sheet()).not.toBeNull();
    expect(retry.hidden).toBe(false);

    await act(async () => (entry === 'page Retry' ? retry : submit).click());
    expect(attempts).toEqual([names.slice(0, 1), names.slice(0, 2), names.slice(0, 2), names]);
    expect(placedAssets(bytes)).toEqual(names);
    expect(sheet()).toBeNull();
});

it('retries a failed Projects read inside the Studio asset import sheet', async () => {
    const { root, context, artifact, discussions } = studioFixture(1440);
    const checkout = { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' };
    const readProjects = vi.fn()
        .mockRejectedValueOnce(new Error('Projects could not be reached.'))
        .mockResolvedValue({ coverage: 'complete', truncated: false, items: [{
            machineId: checkout.machineId, rootPath: checkout.rootPath, serverId: checkout.serverId,
            workspaceAddress: checkout, project: { serverId: 'home', projectKey: 'project' },
            projectKey: { serverId: 'home', id: 'workspace' },
            hidden: false, pinned: false, listed: true, reachable: true, worktrees: null,
        }] });
    await act(() => mountDesignPageFixture({ ...context, hostApi: {
        async executeAction(id: string) {
            if (id === 'artifact.get') return { artifact };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return discussions;
            if (id === 'projects.list') return readProjects();
            throw new Error(id);
        },
        selectActionInput: async () => ({ kind: 'projectCheckout', checkout }),
    } }));
    const panel = await openInsertPanel(root, 'uploads');
    await act(async () => insertChoice(panel, 'Import assets').click());
    const sheet = () => root.querySelector('[role=dialog][aria-label="Import assets"]')!;
    const alert = () => sheet().querySelector('[role=alert]');
    const button = (parent: ParentNode, name: string) => [...parent.querySelectorAll('button')]
        .find(item => item.textContent?.trim() === name);
    expect(readProjects).toHaveBeenCalledOnce();
    expect(alert()?.textContent).toBe('Projects could not be reached.');
    await act(async () => button(sheet(), 'Try again')!.click());
    expect(readProjects).toHaveBeenCalledTimes(2);
    expect(alert()).toBeNull();
    await act(async () => button(sheet(), 'Choose checkout')!.click());
    expect(sheet().querySelector('input[name=folder]')).not.toBeNull();
});

it('routes figma and assets starters to their respective intake views instead of the DESIGN.md importer', async () => {
    const executeAction = vi.fn(async (id: string) => {
        if (id === DESIGN_ACTION_IDS.importFigma) return { artifactId: 'imported-figma-1', diagnostics: [] };
        if (id === DESIGN_ACTION_IDS.create) return { artifactId: 'created-assets-1', revision: { headerVersion: 1, bodyVersion: 1 } };
        if (id === DESIGN_ACTION_IDS.assetsAdd) return { artifactId: 'created-assets-1', revision: { headerVersion: 1, bodyVersion: 2 }, assetIds: ['asset-1'] };
        throw new Error(`unexpected action: ${id}`);
    });

    const figmaFixture = studioFixture(1440);
    await act(() => mountDesignPageFixture({
        ...figmaFixture.context,
        subPath: 'import',
        launchInput: { starter: 'figma' },
        hostApi: { executeAction, replacePageLocation: vi.fn(async (subPath: string) => ({ subPath })) },
    }));
    expect(figmaFixture.root.textContent).toContain('Import from Figma');
    expect(figmaFixture.root.textContent).not.toContain('Import DESIGN.md');
    const figmaFileInput = figmaFixture.root.querySelector<HTMLInputElement>('input[type="file"]');
    expect(figmaFileInput?.accept).toContain('.fig');
    await act(async () => figmaFixture.lifetime.abort());
    figmaFixture.root.remove();

    const assetsFixture = studioFixture(1440);
    await act(() => mountDesignPageFixture({
        ...assetsFixture.context,
        subPath: 'import',
        launchInput: { starter: 'assets' },
        hostApi: { executeAction, replacePageLocation: vi.fn(async (subPath: string) => ({ subPath })) },
    }));
    expect(assetsFixture.root.textContent).toContain('Import assets');
    expect(assetsFixture.root.textContent).not.toContain('Import DESIGN.md');
    const assetsFileInput = assetsFixture.root.querySelector<HTMLInputElement>('input[type="file"]');
    expect(assetsFileInput?.accept).toContain('image/png');
});
