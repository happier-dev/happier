// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
import type { HostedMountedRenderGuestMessageV1, MountedRenderGuestTransport } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { mountDesignEditor } from './mountDesignEditor.js';

const emptyDiscussions = { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };

describe('hosted Design editor mounted observation', () => {
    it('updates only the presence stack on room pushes and disposes with the editor', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const signal = new AbortController().signal;
        const dispose = vi.fn();
        const executeAction = vi.fn(async () => emptyDiscussions);
        let push: Parameters<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchPresence']>>[1] | undefined;
        const watchPresence = vi.fn<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchPresence']>>(async (_location, listener) => {
            push = listener;
            return { dispose };
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            vi.unstubAllGlobals();
        });
        let editorProjections = 0;
        const work = createPricingWork();
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work },
            onStatus: () => {}, watchPresence, selfAccountId: 'self',
            editorOptions: { get showLevels() { editorProjections++; return true; } },
        }); });
        expect(watchPresence).toHaveBeenCalledExactlyOnceWith({ kind: 'artifact', artifactId: 'work' }, expect.any(Function), { signal: expect.any(AbortSignal) });
        const mountedProjectionCount = editorProjections;
        const self = { account: { accountId: 'self', name: 'Self' }, typing: false };
        const peer = { account: { accountId: 'peer', name: 'Mina Lee' }, typing: false };
        await act(async () => push?.({ state: 'active', viewers: [self, peer] }));
        expect(host.querySelector('[aria-label="Here now: Mina Lee"]')?.textContent).toBe('ML');
        await act(async () => push?.({ state: 'active', viewers: [self, { ...peer, typing: true }] }));
        await act(async () => push?.({ state: 'withdrawn', viewers: [] }));
        expect(host.querySelector('.dce-pres')).toBeNull();
        expect(editorProjections - mountedProjectionCount).toBe(0);
        expect(executeAction).toHaveBeenCalledTimes(1);
        await act(async () => detach?.());
        detach = undefined;
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(watchPresence.mock.calls[0]?.[2].signal.aborted).toBe(true);
    });

    it.each([false, true])('opens Studio Export and sends the selected node and viewport to the code Action (pinned: %s)', async (readOnly) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const executeAction = vi.fn(async (id: string) => {
            if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.exportCode || id === DESIGN_ACTION_IDS.exportTokens) return { code: 'Selected content' };
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work },
            editorOptions: { initialSelection: { frameId, layerId } }, onStatus: () => {}, readOnly,
        }); });
        await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Export / Code')!.click());
        const formats = host.querySelector<HTMLSelectElement>('select[aria-label="Export format"]');
        expect(formats).not.toBeNull();
        expect([...formats!.options]).toHaveLength(10);
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.exportCode,
            expect.objectContaining({ frameId, nodeId: layerId, viewportId: expect.any(String) }), expect.anything());
        await act(async () => {
            formats!.value = 'tokens-json';
            formats!.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.exportTokens,
            { ref: { serverId: 'home', artifactId: 'work' }, format: 'tokens-json',
                ...(readOnly ? { revision: { headerVersion: 1, bodyVersion: 1 } } : {}) }, expect.anything());
    });

    it('imports a Studio file through the Figma Action and gives the new work and diagnostics to the page', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const onImportedFigma = vi.fn(async () => {});
        const diagnostics = [{ code: 'unsupported_node', sourceNodeId: 'shape', feature: 'CONNECTOR' }];
        const executeAction = vi.fn(async (id: string) => {
            if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.importFigma) return { artifactId: 'figma-work', diagnostics };
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work: createPricingWork() },
            figmaImport: { projectKey: 'project', projectSourceId: 'project-source', onImported: onImportedFigma },
            onStatus: () => {},
        }); });
        const input = host.querySelector<HTMLInputElement>('input[type=file][aria-label="Import Figma"]');
        expect(input).not.toBeNull();
        const file = new File(['{"document":{}}'], 'design.json', { type: 'application/json' });
        Object.defineProperty(file, 'text', { value: async () => '{"document":{}}' });
        Object.defineProperty(input, 'files', { value: [file] });
        await act(async () => input!.dispatchEvent(new Event('change', { bubbles: true })));
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.importFigma, {
            source: { kind: 'figma-rest-json', text: '{"document":{}}' }, projectKey: 'project', projectSourceId: 'project-source',
        }, expect.anything());
        expect(onImportedFigma).toHaveBeenCalledWith('figma-work', diagnostics);
    });

    it('loads discussion history only on demand and applies local discussion results without rereading history', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const target = { v: 1, ref, baseRevision: revision, frameId: frame.frameId, frameRevision: frame.frameRevision,
            nodeId: layerIdByName(work, frame.frameId, 'Start a Team') };
        const discussionId = 'design-thread';
        const message = (id: string, seq: number, content: unknown) => ({
            id, seq, content, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: id },
        });
        const root = message('comment', 1, { kind: 'canvas_node_comment', node: target, content: { v: 1, parts: [{ t: 'text', text: 'Raise contrast here.' }] } });
        const proposal = { v: 1, target, operations: [{ op: 'set_styles', nodeId: target.nodeId, styles: { color: '#000000' } }] };
        const reply = message('reply', 2, { v: 1, parts: [{ t: 'text', text: 'Agreed.' }] });
        const open = { ...message('open', 4, { kind: 'canvas_edit_proposal', proposal: { ...proposal, rationale: 'Increase contrast' } }), docEditProposalDispositionV1: { state: 'open' } };
        const declined = { ...message('declined', 3, { kind: 'canvas_edit_proposal', proposal }),
            docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'designer', atMs: 1 } } };
        const remoteOpen = { ...declined, docEditProposalDispositionV1: { state: 'open' } };
        const remote = message('remote', 6, { v: 1, parts: [{ t: 'text', text: 'An answer from the thread.' }] });
        let pushDiscussion: (() => void) | undefined;
        const disposeDiscussion = vi.fn();
        const watchDiscussion = vi.fn<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchDiscussion']>>(async (_id, listener) => {
            pushDiscussion = listener;
            return { dispose: disposeDiscussion };
        });
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === DESIGN_ACTION_IDS.commentsList && input && typeof input === 'object' && 'cursor' in input) {
                return emptyDiscussions;
            }
            if (id === DESIGN_ACTION_IDS.commentsList) return {
                v: 1, serverId: 'home', nextCursor: 'later-page', incomplete: false, discussions: [{
                    firstMessage: root, id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                    anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                    creationLocalId: null, messageSeq: 4, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                    recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                        restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                    latestMessage: { id: 'open', seq: 4, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
                }],
            };
            if (id === 'discussion.read') {
                if (input && typeof input === 'object' && 'afterSeq' in input) {
                    const messages = input.afterSeq === 2 ? [declined, open, remote] : input.afterSeq === 5 ? [remote] : [];
                    return { v: 1, serverId: 'home', discussionId, messages,
                        hasMoreOlder: true, messageSeq: 6, incomplete: false };
                }
                const older = input && typeof input === 'object' && 'beforeSeq' in input;
                return { v: 1, serverId: 'home', discussionId, messages: older ? [root, reply] : [remoteOpen, open],
                    hasMoreOlder: !older, messageSeq: 4, incomplete: false };
            }
            if (id === DESIGN_ACTION_IDS.proposalsDecide) return { proposalRef: open.messageRef,
                docEditProposalDispositionV1: declined.docEditProposalDispositionV1 };
            if (id === DESIGN_ACTION_IDS.commentsReply) return { v: 1, serverId: 'home', messageSeq: 5,
                message: message('latest-reply', 5, { v: 1, parts: [{ t: 'text', text: 'Looks clearer now.' }] }) };
            if (id === 'discussion.archive') return {};
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            watchDiscussion,
            onStatus: message => { host.dataset.status = message; },
        }); });
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.commentsList]);
        const pin = host.querySelector<HTMLButtonElement>('.dce-pin');
        expect(pin, host.dataset.status).not.toBeNull();
        await act(async () => pin!.click());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Agreed.');
        const historyReads = () => executeAction.mock.calls.filter(([id]) => id === 'discussion.read').length;
        expect(historyReads()).toBe(2);
        const formatMessageTime = vi.spyOn(Date.prototype, 'toLocaleTimeString');
        onTestFinished(() => { formatMessageTime.mockRestore(); });
        const composer = host.querySelector<HTMLInputElement>('.dce-thread input')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(composer, 'Looks clearer now.');
            composer.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.commentsReply, expect.objectContaining({ parentMessageRef: root.messageRef }), expect.anything());
        expect(historyReads()).toBe(2);
        expect(formatMessageTime).toHaveBeenCalledTimes(1);
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Looks clearer now.');
        expect(watchDiscussion).toHaveBeenCalledTimes(1);
        await act(async () => pushDiscussion?.());
        expect(executeAction).toHaveBeenLastCalledWith('discussion.read', { discussionId, afterSeq: 2 }, expect.anything());
        expect(historyReads()).toBe(3);
        expect(host.querySelector('.dce-thread')?.textContent).toContain('An answer from the thread.');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        expect(disposeDiscussion).toHaveBeenCalledTimes(1);
        expect(watchDiscussion.mock.calls[0]?.[2].signal.aborted).toBe(true);
        await act(async () => pushDiscussion?.());
        expect(historyReads()).toBe(3);
        await act(async () => [...host.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Raise contrast here.');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        expect(host.querySelector('[aria-label="Proposal"]')?.textContent).toContain('proposes a change');
        expect(host.textContent).toContain('Increase contrast');
        const requestTweak = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Request tweak');
        await act(async () => requestTweak!.click());
        expect(host.querySelector('[aria-label="Proposal"]')).toBeNull();
        expect(host.querySelector('.dce-thread input')).not.toBeNull();
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Raise contrast here.');
        expect(watchDiscussion).toHaveBeenLastCalledWith(discussionId, expect.any(Function), expect.anything());
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        const readsBeforeReject = historyReads();
        const rejectProposal = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Reject');
        expect(rejectProposal).toBeDefined();
        await act(async () => rejectProposal!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.proposalsDecide, { decision: 'decline', proposalRef: open.messageRef }, expect.anything());
        expect(historyReads()).toBe(readsBeforeReject);
        expect(host.querySelector('.dce-propchip')).toBeNull();
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        expect(watchDiscussion).toHaveBeenCalledTimes(3);
        expect(executeAction).toHaveBeenLastCalledWith('discussion.read', { discussionId, afterSeq: 6 }, expect.anything());
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Resolve"]')!.click());
        expect(executeAction).toHaveBeenCalledWith('discussion.archive', { discussionId }, expect.anything());
        expect(disposeDiscussion).toHaveBeenCalledTimes(3);
    });

    it('a fresh Work gets its first page and frame, then a viewport, through the scene Actions', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const pricing = createPricingWork();
        const fresh = { ...pricing, roots: [], nodes: {}, frames: {} };
        let head = { revision: { headerVersion: 1, bodyVersion: 1 }, work: fresh as typeof pricing };
        const calls: Array<[string, Record<string, unknown>]> = [];
        const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
            if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read) return { artifactId: 'work', revision: head.revision, work: head.work };
            calls.push([id, input]);
            const bodyVersion = head.revision.bodyVersion + 1;
            if (id === DESIGN_ACTION_IDS.pages) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, roots: input.roots as string[], nodes: input.nodes as typeof pricing.nodes } };
            if (id === DESIGN_ACTION_IDS.frame) {
                const frame = input.frame as typeof pricing.frames[string];
                const parent = head.work.nodes[input.parentId as string]!;
                head = { revision: { headerVersion: 1, bodyVersion }, work: { ...head.work,
                    nodes: { ...head.work.nodes, [input.parentId as string]: { ...parent, children: [...parent.children, frame.frameId] },
                        [frame.frameId]: { kind: 'frame', title: input.title as string, children: [] } },
                    frames: { ...head.work.frames, [frame.frameId]: { ...frame, frameRevision: bodyVersion } } } };
            }
            if (id === DESIGN_ACTION_IDS.viewports) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, viewports: input.viewports as typeof pricing.viewports } };
            return { revision: head.revision };
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: head.revision, title: 'Untitled', work: fresh as typeof pricing }, canEdit: true,
            onStatus: message => { host.dataset.status = message; },
        }); });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-canvas-empty button')!.click());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(calls.map(([id]) => id), host.dataset.status).toEqual([DESIGN_ACTION_IDS.pages, DESIGN_ACTION_IDS.frame]);
        const page = (calls[0]![1].roots as string[])[0]!;
        expect(calls[0]![1]).toMatchObject({ ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: { bodyVersion: 1 } });
        expect(calls[1]![1]).toMatchObject({ parentId: page, expectedRevision: { bodyVersion: 2 }, title: 'Frame 1' });
        expect(host.querySelectorAll('[data-dce-placement]').length).toBeGreaterThan(0);
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-addvp')!.click());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(calls.at(-1)![0]).toBe(DESIGN_ACTION_IDS.viewports);
        expect((calls.at(-1)![1].viewports as Array<{ width: number }>).map(viewport => viewport.width)).toEqual([1440, 390, 768]);
    });

    it('publishes the pinned Work and opens the share sheet for the frozen copy', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const signal = new AbortController().signal;
        const openShare = vi.fn(async () => undefined);
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            vi.unstubAllGlobals();
        });
        const input = {
            element: host, executeAction: vi.fn(async (id: string) => id === DESIGN_ACTION_IDS.previewPublish
                ? { ref: { serverId: 'home', artifactId: 'immutable-preview' }, revision: { headerVersion: 1, bodyVersion: 1 } }
                : emptyDiscussions),
            signal, serverId: 'home', chrome: 'studio' as const, openShare, onStatus() {},
            opened: { artifactId: 'design-artifact', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work: createPricingWork() },
        };
        await act(async () => { detach = mountDesignEditor(input); });
        const share = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Share');
        expect(share).toBeDefined();
        await act(async () => share!.click());
        expect(input.executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.previewPublish, { ref: { serverId: 'home', artifactId: 'design-artifact' },
            expectedRevision: { headerVersion: 1, bodyVersion: 2 } }, expect.anything());
        expect(openShare).toHaveBeenCalledExactlyOnceWith('immutable-preview');
    });

    it('uses the editor’s opened image and font bytes for mounted styles, and refuses an incomplete Work', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('CSS', { supports: () => true });
        const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/617.1');
        const faces = Object.assign(new Set<{ family: string; status: string }>(), { status: 'loaded' });
        Object.defineProperty(document, 'fonts', { configurable: true, value: faces });
        vi.stubGlobal('FontFace', class {
            readonly status = 'loaded';
            constructor(readonly family: string) {}
            async load() { return this; }
        });
        const createUrl = vi.fn(() => 'blob:https://design.test/retained-image');
        const revokeUrl = vi.fn();
        vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }));
        Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => {} });
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        let detach: (() => void) | undefined;
        const computed = window.getComputedStyle;
        let observed: { source: string | null; fonts: string[] } | undefined;
        const inspector = vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
            if (element.localName === 'img' && !host.contains((element.getRootNode() as ShadowRoot).host)) {
                observed = { source: element.getAttribute('src'), fonts: [...faces].map(face => face.family) };
            }
            return computed(element);
        });
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            Reflect.deleteProperty(document, 'fonts');
            Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
            userAgent.mockRestore();
            inspector.mockRestore();
            vi.unstubAllGlobals();
        });
        let deliver: ((message: unknown) => void) | undefined;
        const messages: HostedMountedRenderGuestMessageV1[] = [];
        let reply = Promise.withResolvers<HostedMountedRenderGuestMessageV1>();
        const transport: MountedRenderGuestTransport = {
            send(message) {
                messages.push(message);
                if (message.kind === 'result') reply.resolve(message);
            },
            subscribe(listener) { deliver = listener; return () => { deliver = undefined; }; },
        };
        const mountedRender = connectMountedDesignRender({ context: { [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: transport },
            document, requesterAccountId: 'designer', signal: lifetime.signal });
        const image = createDesignPackageAssetV1('image/png', Uint8Array.of(1));
        const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50));
        const work = createPricingWork();
        work.assets = [image.assetId, font.assetId];
        const frame = work.frames['pricing-page']!;
        frame.layerTree = importDesignHtml('<img alt="Retained fixture" style="font-family: FixtureSerif">');
        const nodeId = frame.layerTree.roots[0]!;
        const layer = frame.layerTree.nodes[nodeId];
        if (layer?.kind !== 'element') throw new Error('Expected the imported image layer');
        layer.assetId = image.assetId;
        const media = decodeDesignPackageV1(encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image, font],
            fontFaces: [{ assetId: font.assetId, family: 'FixtureSerif' }] }));
        const executeAction = vi.fn(async (id: string) => id === DESIGN_ACTION_IDS.commentsList ? emptyDiscussions : undefined);
        async function mountAndObserve(openedMedia?: typeof media) {
            await act(async () => {
                detach?.();
                detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
                    opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work,
                        ...(openedMedia ? { media: openedMedia } : {}) },
                    ...(mountedRender ? { mountedRender } : {}), canEdit: true, onStatus() {},
                });
            });
            const ready = messages.at(-1);
            if (ready?.kind !== 'ready') throw new Error('Editor did not publish its committed scene.');
            const target = ready.targets.find(value => value.frameId === frame.frameId && value.viewportId === 'mobile');
            reply = Promise.withResolvers();
            deliver?.({ kind: 'capture', requestId: 'styles', request: { v: 1, requesterAccountId: 'designer', target,
                operation: { kind: 'styles', nodeIds: [nodeId], properties: ['font-family'] } } });
            return reply.promise;
        }
        await expect(mountAndObserve(media)).resolves.toMatchObject({ kind: 'result', response: { status: 'rendered', observation: {
            kind: 'styles', observation: { nodes: [{ nodeId, properties: { 'font-family': 'FixtureSerif' } }] },
        } } });
        expect(observed).toMatchObject({ source: 'blob:https://design.test/retained-image', fonts: expect.arrayContaining(['FixtureSerif']) });
        expect(createUrl).toHaveBeenCalledTimes(1);
        expect(faces.size).toBe(1);
        const oldFrameHosts = [...host.querySelectorAll('[data-dce-placement]')];
        await expect(mountAndObserve()).resolves.toMatchObject({ kind: 'result', response: { status: 'unavailable', reason: 'capture_unavailable' } });
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:https://design.test/retained-image');
        expect(faces.size).toBe(0);
        expect(oldFrameHosts.every(frameHost => frameHost.shadowRoot?.childElementCount === 0)).toBe(true);
        expect(executeAction.mock.calls.filter(([id]) => id !== DESIGN_ACTION_IDS.commentsList)).toEqual([]);
    });

    it('observes only the committed Design scene through mode changes and edits, and reports screenshots unavailable', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('CSS', { supports: (name: string) => name === 'color' });
        const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/617.1');
        const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
        Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new Set(), { status: 'loaded' }) });
        const host = document.createElement('div');
        document.body.append(host);
        let detach: (() => void) | undefined;
        const lifetime = new AbortController();
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
            else Reflect.deleteProperty(document, 'fonts');
            userAgent.mockRestore();
            vi.unstubAllGlobals();
        });
        const sent: HostedMountedRenderGuestMessageV1[] = [];
        let deliver: ((message: unknown) => void) | undefined;
        const transport: MountedRenderGuestTransport = {
            send: message => { sent.push(message); },
            subscribe(listener) {
                deliver = listener;
                return () => { deliver = undefined; };
            },
        };
        const mountedRender = connectMountedDesignRender({
            context: { [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: transport },
            document, requesterAccountId: 'designer', signal: lifetime.signal,
        });
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        frame.layerTree = importDesignHtml('<div style="color: rgb(1, 2, 3)">Hello</div>');
        const saved = Promise.withResolvers<unknown>();
        const executeAction = vi.fn(async (id: string) => id === DESIGN_ACTION_IDS.commentsList ? emptyDiscussions : saved.promise);
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 5, bodyVersion: 7 }, title: 'Pricing', work },
            ...(mountedRender ? { mountedRender } : {}), canEdit: true, onStatus() {},
        }); });
        const ready = sent.at(-1);
        expect(ready?.kind).toBe('ready');
        if (ready?.kind !== 'ready') throw new Error('Editor did not publish its committed scene.');
        const light = ready.targets.find(target => target.frameId === frame.frameId && target.viewportId === 'mobile')!;
        expect(light).toMatchObject({ revision: { headerVersion: 5, bodyVersion: 7 }, frameRevision: frame.frameRevision, modeId: 'light' });
        const request = { v: 1, requesterAccountId: 'designer', target: light,
            operation: { kind: 'styles', nodeIds: frame.layerTree.roots, properties: ['color', 'unknown-property'] } };
        deliver?.({ kind: 'capture', requestId: 'styles-light', request });
        await Promise.resolve();
        await Promise.resolve();
        expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'styles-light', response: {
            status: 'rendered', target: light, engine: 'webkit', viewport: { width: 390, height: 844 },
            observation: { kind: 'styles', observation: {
                nodes: [{ nodeId: frame.layerTree.roots[0], properties: { color: 'rgb(1, 2, 3)' } }],
                missingNodeIds: [], unsupportedProperties: ['unknown-property'],
            } },
        } });
        const beforeModeChange = sent.length;
        await act(async () => host.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Dark"]')!.click());
        expect(sent.slice(beforeModeChange)).toEqual([{ kind: 'ready', targets: ready.targets.map(target => ({ ...target, modeId: 'dark' })) }]);
        deliver?.({ kind: 'capture', requestId: 'stale-light', request });
        expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'stale-light', response: { status: 'unavailable', reason: 'stale_renderer' } });
        deliver?.({ kind: 'capture', requestId: 'image-dark', request: { ...request, target: { ...light, modeId: 'dark' }, operation: { kind: 'screenshot' } } });
        await Promise.resolve();
        expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'image-dark', response: { status: 'unavailable', reason: 'capture_unavailable' } });
        expect(executeAction.mock.calls.filter(([id]) => id !== DESIGN_ACTION_IDS.commentsList)).toEqual([]);
        const canvas = host.querySelector(`[data-dce-placement="${frame.frameId}:mobile"]`)!;
        const layer = canvas.shadowRoot!.querySelector<HTMLElement>('[data-sc-layer]')!;
        await act(async () => {
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
            layer.textContent = 'Edited';
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        expect(sent.at(-1)).toEqual({ kind: 'retired' });
        await act(async () => saved.resolve({ revision: { headerVersion: 5, bodyVersion: 8 }, rebased: false, frameRevision: 8 }));
        expect(sent.at(-1)).toMatchObject({ kind: 'ready', targets: expect.arrayContaining([{
            ...light, modeId: 'dark', revision: { headerVersion: 5, bodyVersion: 8 }, frameRevision: 8,
        }]) });
        expect(executeAction.mock.calls.filter(([id]) => id !== DESIGN_ACTION_IDS.commentsList)).toHaveLength(1);
        await act(async () => { detach?.(); detach = undefined; });
        expect(sent.at(-1)).toEqual({ kind: 'retired' });
    });

    it('opens a frozen public preview read-only and outside the live room: no presence, no comments, no edit tools', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const executeAction = vi.fn(async () => emptyDiscussions);
        const watchPresence = vi.fn(async () => ({ dispose() {} }));
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', readOnly: true, frozenPreview: true,
            opened: { artifactId: 'preview', revision: { headerVersion: 1, bodyVersion: 12 }, title: 'Pricing', work: createPricingWork() },
            watchPresence, onStatus() {},
        }); });
        expect(host.querySelector('.dce-frozen')?.textContent).toBe('Public preview · revision 12');
        expect([...host.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('Export / Code');
        expect([...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent?.trim())).not.toContain('Code');
        expect(watchPresence).not.toHaveBeenCalled();
        expect(executeAction).not.toHaveBeenCalled();
        expect([...host.querySelectorAll('.dce-tools .tb')].map(tool => tool.getAttribute('aria-label'))).toEqual(['Select', 'Hand']);
        expect(host.querySelector('.dce-addvp')).toBeNull();
    });
});
