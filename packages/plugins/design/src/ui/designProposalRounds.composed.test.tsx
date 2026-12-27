// @vitest-environment jsdom
import { act } from 'react';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { CanvasEditDecisionInputV1Schema, prepareCanvasDiscussionMutationV1, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiDeviceStateRequestV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { createDesignPackageAssetV1 } from '../artifacts/designPackageV1.js';
import { designRepoMarkup } from '../artifacts/designMarkup.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { createDesignMixFixture, frameId, pinned, session, work } from '../../testkit/designMixFixture.js';
import { mountDesignEditor } from './mountDesignEditor.js';

type Fixture = Awaited<ReturnType<typeof createDesignMixFixture>>;
type Invocation = Parameters<Fixture['invoke']>[1];
type MountedAction = Parameters<Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0]>[0];
const { ref, revision, frameRevision } = pinned('destination');

beforeAll(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:design-picture', revokeObjectURL() {} }));
});
afterAll(() => vi.unstubAllGlobals());

/** One place the design is open in, and everything a person can press there. */
function surface() {
    const element = document.createElement('main');
    element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(element);
    const lifetime = new AbortController();
    let detach: (() => void) | undefined;
    const close = () => act(async () => { detach?.(); detach = undefined; lifetime.abort(); element.remove(); });
    onTestFinished(close);
    const button = (name: string) => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
    const press = (name: string) => act(async () => {
        const found = button(name);
        expect(found, `${name}: ${element.querySelector('#status')?.textContent}`).toBeDefined();
        found!.click();
    });
    return {
        element, signal: lifetime.signal, close, button, press,
        set detach(dispose: () => void) { detach = dispose; },
        chip: () => element.querySelector<HTMLButtonElement>('.dce-propchip'),
        review: () => element.querySelector('[aria-label="Proposal"]')?.textContent,
        async askAgain(text: string) {
            await press('Ask for another change');
            const field = element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await press('Send');
        },
    };
}

const target = (baseRevision = revision, seen = frameRevision) => ({ v: 1, ref, baseRevision, frameId, frameRevision: seen, nodeId: 'copy' });
const change = (text: string) => ({ operations: [{ op: 'set_text', nodeId: 'copy', text }], localId: `make-${text}`, rationale: `Why ${text}` });

/** Everything an open editor asks its Home for. */
function homeActions(home: Fixture) {
    return vi.fn(async (id: string, value: unknown, options?: ActionExecutionOptions): Promise<unknown> => {
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.proposalsDecide) return home.decideProposal(CanvasEditDecisionInputV1Schema.parse(value));
        if (id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, value as Invocation);
        if (id === 'ui.side_chat.list') return { status: 'ready', sessions: [], nextCursor: null };
        return home.executeNative(id, value, options);
    });
}

it('accepts the second proposal that came while the design was closed, and hands over exactly the chosen version', async () => {
    const picture = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
    const home = await createDesignMixFixture({ pictures: [picture] });
    onTestFinished(home.dispose);
    const original = work('As drawn', pinned('destination'));
    original.assets.push(picture.assetId);
    const { nodes } = original.frames[frameId]!.layerTree;
    nodes.hero = { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Hero' }, styles: {}, assetId: picture.assetId };
    (nodes.card as { children: string[] }).children.push('hero');
    home.rows.set(ref.artifactId, original);

    const executeAction = homeActions(home);
    const openSideChat = vi.fn(async (_request: unknown) => {});
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    let notify: ((event: MountedAction) => void) | undefined;
    const kept = new Map<string, JsonValue>();
    const request = async (operation: { operation: string; arguments: readonly unknown[] }) => ({ kind: 'data', value: operation.operation === 'artifact.blob.read'
        ? Buffer.from(home.storedBodyAt(ref.artifactId, (operation.arguments[0] as { revision: typeof revision }).revision).bytes!).toString('base64') : null });
    async function openDetails(shown = revision, round?: { runId: string; round: number }) {
        const view = surface();
        await act(async () => mountDesignPageFixture({
            [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: { kind: 'available', acquireTransport: async () => ({ request }) },
            surface: { mount: { kind: 'embedded', role: 'detailsTab' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: ref.serverId, accountId: 'requester' } },
            launchInput: { artifactId: ref.artifactId, revision: shown, originalRevision: shown, frameId, ...(round ? { round } : {}) }, signal: view.signal,
            hostApi: { executeAction, openSideChat, publishCurrentUiContext: publish,
                watchCurrentUiAction: async (listener: typeof notify) => { notify = listener; return { dispose() {} }; },
                async deviceState(state: PluginUiDeviceStateRequestV1) {
                    if (state.operation === 'write') kept.set(state.key, state.value);
                    return { status: 'ready' as const, value: kept.get(state.key) ?? null };
                } },
        }));
        return view;
    }
    /** What the agent's Session gets, read as that Session reads it. */
    async function received() {
        const sent = home.sends.at(-1)!;
        expect(sent.session).toEqual(session);
        const [resolved] = (await home.resolveAttachment(sent.input.attachments![0]!)).attachments;
        if (resolved?.status !== 'ready' || !resolved.context) throw new Error('The agent could not open the design');
        const { destination, bundle } = JSON.parse(resolved.context);
        const { body, bytes } = home.storedBodyAt(destination.ref.artifactId, destination.revision);
        const opened = decodeDesignWorkContent({ header: { kind: original.kind }, body }, bytes);
        const saved = opened.work.frames[frameId]!;
        expect(bundle.destination.frame.layerTree).toEqual(saved.layerTree);
        expect(destination.frameRevision).toBe(saved.frameRevision);
        expect(Object.values(saved.layerTree.nodes)).toContainEqual(expect.objectContaining({ tag: 'img', assetId: picture.assetId }));
        expect(opened.media?.assets.get(picture.assetId)?.bytes).toEqual(picture.bytes);
        return { revision: destination.revision, text: Object.values(saved.layerTree.nodes).flatMap(node => node.kind === 'text' ? [node.text] : []) };
    }

    const first = await openDetails();
    await first.press('Refine');
    const command = publish.mock.lastCall?.[0]?.commands?.find(entry =>
        entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
    if (command?.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
    const proposed = { ...(command.input as Record<string, JsonValue>), ...change('First idea') } as Invocation;
    await act(async () => notify!({ action: DESIGN_ACTION_IDS.proposalsCreate, input: proposed as JsonValue,
        result: await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, proposed) as JsonValue }));
    await act(async () => first.chip()!.click());
    expect(first.review()).toContain('Why First idea');
    await first.askAgain('Make it shorter.');
    const asked = openSideChat.mock.lastCall![0] as { seed: { prompt: string; currentUiContext: { detail: Record<string, JsonValue> } } };
    expect(asked.seed.prompt).toBe('Make it shorter.');
    await first.close();

    // The agent answers what it was asked, in the thread it was given, while nobody has the design open.
    const { target: askedTarget, parentMessageRef } = asked.seed.currentUiContext.detail;
    await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Second idea'), target: askedTarget, parentMessageRef } as Invocation);

    const second = await openDetails();
    await second.press('Refine');
    await act(async () => second.chip()!.click());
    expect(second.review()).toContain('Why Second idea');
    await second.press('Accept');
    const accepted = home.revisions.get(ref.artifactId)!;
    expect(accepted.bodyVersion).toBe(revision.bodyVersion + 1);
    await second.press('Implement');
    expect(await received()).toEqual({ revision: accepted, text: ['Second idea'] });

    // Two rounds of Keep improving start from the accepted version, through the Actions its Workflow runs.
    const source = { ref, revision: accepted, frameId, rounds: 2 };
    let best: JsonValue | undefined;
    for (const text of ['Round one', 'Round two']) {
        const chosen = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, seed: home.rows.get(ref.artifactId)!, ...(best ? { best } : {}) } as unknown as Invocation) as {
            best: { ref: typeof ref; revision: typeof revision; scene: JsonValue }; saveRevision: typeof revision };
        const draft = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, best: chosen.best, draft: { title: text, hypothesis: text,
            html: `<section>${text}<img ${designRepoMarkup.assetBindingAttribute}="${picture.assetId}" alt="Hero"></section>` } } as Invocation) as { draft: JsonValue };
        const saved = await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, { source, bestRef: chosen.best.ref, bestRevision: chosen.best.revision,
            saveRevision: chosen.saveRevision, draft: draft.draft, title: text,
            decision: { consumedImageCount: 0, value: { decision: 'continue', better: true, reason: 'Clearer.', notes: [] } } } as Invocation) as { best: JsonValue };
        best = saved.best;
    }
    const improved = home.revisions.get(ref.artifactId)!;
    expect(improved.bodyVersion).toBe(accepted.bodyVersion + 2);
    // The open design still shows the accepted version, so that is what goes out; the improved one goes out from its own round.
    await second.press('Implement');
    expect(await received()).toEqual({ revision: accepted, text: ['Second idea'] });
    await second.close();
    const third = await openDetails(improved, { runId: 'improve-run', round: 2 });
    await third.press('Implement');
    expect(await received()).toEqual({ revision: improved, text: ['Round two'] });
});

it('offers the newest proposal an agent added below a comment while the design was closed', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: 'side-chat' });
    onTestFinished(home.dispose);
    const comment = prepareCanvasDiscussionMutationV1({ target: target(), localId: 'note', content: { v: 1, parts: [{ t: 'text', text: 'Too long' }] } }, ref.serverId);
    const { firstMessage: { messageRef: parentMessageRef } } = await home.executeNative(comment.actionId, comment.input) as { firstMessage: { messageRef: JsonValue } };
    for (const text of ['First idea', 'Second idea']) {
        await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change(text), target: target(), parentMessageRef } as Invocation);
    }
    const executeAction = homeActions(home);
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'studio', canEdit: true, onStatus: vi.fn(), executeAction,
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
    }); });
    await act(async () => view.chip()!.click());
    expect(view.review()).toContain('Why Second idea');
    // One read for the thread, however many replies it has.
    expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.read')).toHaveLength(1);
});

it('reads no replies for a comment thread people wrote', async () => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const note = (localId: string, parentMessageRef?: JsonValue) => prepareCanvasDiscussionMutationV1({ target: target(), localId,
        content: { v: 1, parts: [{ t: 'text', text: localId }] }, ...(parentMessageRef ? { parentMessageRef } : {}) }, ref.serverId);
    const root = note('Too long');
    const { firstMessage } = await home.executeNative(root.actionId, root.input) as { firstMessage: { messageRef: JsonValue } };
    const reply = note('I agree', firstMessage.messageRef);
    await home.executeNative(reply.actionId, reply.input);
    const executeAction = homeActions(home);
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'studio', canEdit: true, onStatus: vi.fn(), executeAction,
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
    }); });
    expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.read')).toHaveLength(0);
});

it.each(['renamed', 'redrawn'] as const)('reviews a proposal that arrives after the design was %s against the version at the Home', async state => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const drawing = home.rows.get(ref.artifactId)!;
    const view = surface();
    let changed!: (now: typeof revision) => void;
    let listed!: () => void;
    const onStatus = vi.fn();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus, executeAction: homeActions(home),
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: drawing }, retainSavedRevision: true, refinement: true,
        reopen: async now => ({ artifactId: ref.artifactId, revision: now ?? home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
        watchRevision: async (_id, listener) => { changed = listener; return { dispose() {} }; },
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
    }); });
    // Made for the drawing on screen, before the design changed, but it reaches this editor after it.
    await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Shorter'), target: target() } as Invocation);
    if (state === 'redrawn') home.advance(ref.artifactId, work('Peer copy', pinned('destination')));
    else home.revisions.set(ref.artifactId, { ...revision, headerVersion: revision.headerVersion + 1 });
    const now = home.revisions.get(ref.artifactId)!;
    await act(async () => changed(now));
    await act(async () => listed());
    await act(async () => view.chip()!.click());
    if (state === 'redrawn') {
        expect(view.review()).toContain('the design is now at');
        expect(view.button('Accept')).toBeUndefined();
        return;
    }
    await view.press('Accept');
    expect(home.revisions.get(ref.artifactId)).toEqual({ headerVersion: now.headerVersion + 1, bodyVersion: now.bodyVersion + 1 });
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Shorter' });
});

it('offers proposing after Ask for another change on a proposal opened from the chat, and editing again once one is accepted', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const opening = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('First idea'), target: target() } as Invocation) as { firstMessage: { messageRef: { messageId: string } } };
    const executeAction = homeActions(home);
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    let notify!: (event: MountedAction) => void;
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'studio', canEdit: true, onStatus: vi.fn(), executeAction,
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        reopen: async () => ({ artifactId: ref.artifactId, revision: home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
        initialProposalRef: opening.firstMessage.messageRef as never,
        hostApi: { openSideChat: vi.fn(async () => {}), publishCurrentUiContext: publish,
            watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
    }); });
    const offered = () => publish.mock.lastCall?.[0]?.commands?.map(({ command }) => command.kind === 'executeAction' ? command : undefined);
    expect(offered()?.map(command => command?.action)).toEqual([DESIGN_ACTION_IDS.edit]);
    await view.askAgain('Make it shorter.');
    expect(home.sends).toHaveLength(1);
    expect(offered()?.map(command => command?.action)).toEqual([DESIGN_ACTION_IDS.proposalsCreate]);

    const reads = () => executeAction.mock.calls.filter(([id]) => id === 'discussion.read' || id === 'discussion.list').length;
    const before = reads();
    const proposed = { ...(offered()![0]!.input as Record<string, JsonValue>), ...change('Second idea') } as Invocation;
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: proposed as JsonValue,
        result: await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, proposed) as JsonValue }));
    expect(reads()).toBe(before);
    expect(home.revisions.get(ref.artifactId)).toEqual(revision);
    const next = [...view.element.querySelectorAll<HTMLButtonElement>('[aria-label="Proposal"] button')].find(item => item.textContent?.includes('proposed a change'));
    expect(next).toBeDefined();
    await act(async () => next!.click());
    expect(view.review()).toContain('Why Second idea');
    await view.press('Accept');
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Second idea' });
    expect(offered()?.map(command => command?.action)).toEqual([DESIGN_ACTION_IDS.edit]);
});
