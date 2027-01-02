// @vitest-environment jsdom
import { act } from 'react';
import { designSelectionAttachment } from './designWorkIntents.js';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_REFINEMENT_ATTACHMENT_ID } from '../actions/designAttachmentIds.js';
import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import type { ComposerSnapshotV1 } from '@happier-dev/plugin-sdk/ui';
import { bindPluginUiNewSessionPostCreateActionV1, PluginUiOpenSideChatRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { PluginUiContextEnrichmentV1Schema } from '@happier-dev/protocol';
import { CanvasEditDecisionInputV1Schema, prepareCanvasDiscussionMutationV1, type ActionExecutionOptions, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiContextEnrichmentV1, PluginUiDeviceStateRequestV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { derivePluginSessionInputLocalIdV1 } from '@happier-dev/plugin-sdk/sessions';
import { DESIGN_ACTION_IDS, designActionName } from '../actions/designActionIds.js';
import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { createDesignPackageAssetV1 } from '../artifacts/designPackageV1.js';
import { designRepoMarkup } from '../artifacts/designMarkup.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { createDesignMixFixture, frameId, pinned, session, work } from '../../testkit/designMixFixture.js';
import { DESIGN_MARKUP_APPROVAL_INBOX } from './designMessages.js';
import { mountDesignEditor, type DesignEditorMountInput } from './mountDesignEditor.js';

type Fixture = Awaited<ReturnType<typeof createDesignMixFixture>>;
type Invocation = Parameters<Fixture['invoke']>[1];
type ProposalRef = Parameters<Fixture['decideProposal']>[0]['proposalRef'];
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
        async askAgain(text: string, open = 'Ask for another change') {
            await press(open);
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

function deviceDraftHost() {
    const kept = new Map<string, JsonValue>();
    return async (state: PluginUiDeviceStateRequestV1) => {
        if (state.operation === 'write') kept.set(state.key, state.value);
        if (state.operation === 'remove') kept.delete(state.key);
        if (state.operation === 'update') {
            const next = { ...(kept.get(state.key) as Record<string, JsonValue> ?? state.initial), ...state.set };
            for (const field of state.unset ?? []) delete next[field];
            kept.set(state.key, next);
        }
        return { status: 'ready' as const, value: kept.get(state.key) ?? null };
    };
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
    const deviceState = deviceDraftHost();
    const request = async (operation: { operation: string; arguments: readonly unknown[] }) => ({ kind: 'data', value: operation.operation === 'artifact.blob.read'
        ? Buffer.from(home.storedBodyAt(ref.artifactId, (operation.arguments[0] as { revision: typeof revision }).revision).bytes!).toString('base64') : null });
    async function openDetails(shown = revision, round?: { runId: string; round: number }, proposal?: ProposalRef) {
        const view = surface();
        await act(async () => mountDesignPageFixture({
            [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: { kind: 'available', acquireTransport: async () => ({ request }) },
            surface: { ...(proposal ? { mount: { kind: 'page' }, target: { kind: 'app' } }
                : { mount: { kind: 'embedded', role: 'detailsTab' }, target: { kind: 'session', sessionId: session.sessionId } }),
                accountScope: { serverId: ref.serverId, accountId: 'requester' } },
            ...(proposal ? { subPath: `work/${ref.artifactId}`, launchInput: { proposal, round } }
                : { launchInput: { artifactId: ref.artifactId, revision: shown, originalRevision: shown, frameId, ...(round ? { round } : {}) } }),
            signal: view.signal,
            hostApi: { executeAction, openSideChat, publishCurrentUiContext: publish,
                watchCurrentUiAction: async (listener: typeof notify) => { notify = listener; return { dispose() {} }; },
                deviceState },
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
    await second.press('Build this');
    expect(await received()).toEqual({ revision: accepted, text: ['Second idea'] });

    // Two rounds of Keep improving start from the accepted version, through the Actions its Workflow runs.
    const source = { ref, revision: accepted, frameId, rounds: 2 };
    let best: JsonValue | undefined;
    const roundRevisions: Array<typeof revision> = [];
    for (const text of ['Round one', 'Round two']) {
        const chosen = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, seed: home.rows.get(ref.artifactId)!, ...(best ? { best } : {}) } as unknown as Invocation) as {
            best: { ref: typeof ref; revision: typeof revision; scene: JsonValue }; saveRevision: typeof revision };
        const draft = await home.invoke(DESIGN_ACTION_IDS.panelJudgeCandidates, { source, best: chosen.best, draft: { title: text, hypothesis: text,
            html: `<section>${text}<img ${designRepoMarkup.assetBindingAttribute}="${picture.assetId}" alt="Hero"></section>` } } as Invocation) as { draft: JsonValue };
        const saved = await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, { source, bestRef: chosen.best.ref, bestRevision: chosen.best.revision,
            saveRevision: chosen.saveRevision, draft: draft.draft, title: text,
            decision: { consumedImageCount: 0, value: { decision: 'continue', better: true, reason: 'Clearer.', notes: [] } } } as Invocation) as { best: JsonValue };
        best = saved.best;
        roundRevisions.push(home.revisions.get(ref.artifactId)!);
    }
    const improved = home.revisions.get(ref.artifactId)!;
    expect(improved.bodyVersion).toBe(accepted.bodyVersion + 2);
    // The open design still shows the accepted version, so that is what goes out; the improved one goes out from its own round.
    await second.press('Build this');
    expect(await received()).toEqual({ revision: accepted, text: ['Second idea'] });
    await second.close();
    const round = { runId: 'improve-run', round: 2 };
    const third = await openDetails(improved, round);
    await third.press('Build this');
    expect(await received()).toEqual({ revision: improved, text: ['Round two'] });
    await third.press('Refine');
    const roundCommand = publish.mock.lastCall?.[0]?.commands?.find(entry =>
        entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
    if (roundCommand?.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
    const copy = Object.entries(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes).find(([, node]) => node.kind === 'text')?.[0];
    if (!copy) throw new Error('The saved round has no text layer');
    const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
        ...(roundCommand.input as Record<string, JsonValue>), ...change('Refined round'),
        operations: [{ op: 'set_text', nodeId: copy, text: 'Refined round' }],
    } as Invocation) as {
        firstMessage: { messageRef: ProposalRef }; round?: typeof round;
    };
    await third.close();
    const fromChat = await openDetails(improved, result.round, result.firstMessage.messageRef);
    await fromChat.press('Accept');
    const refined = home.revisions.get(ref.artifactId)!;
    await fromChat.close();
    const sameRound = await openDetails(improved, round);
    await sameRound.press('Build this');
    expect(await received()).toEqual({ revision: refined, text: ['Refined round'] });
    await sameRound.close();
    const sibling = await openDetails(roundRevisions[0], { ...round, round: 1 });
    await sibling.press('Build this');
    expect(await received()).toEqual({ revision: roundRevisions[0], text: ['Round one'] });
    expect(result.round).toEqual(round);
}, 30_000);

it.each([
    { scenario: 'after reopening', matched: true },
    { scenario: 'from a new Session after editing the prompt', matched: true, newSession: true },
    { scenario: 'from CLI against an older Built', matched: true, cli: true, newer: true },
    { scenario: 'Look again before a fresh request', matched: true, reopenOrder: 'fresh' },
    { scenario: 'Look again after an earlier request', matched: true, reopenOrder: 'stale' },
    { scenario: 'Look again from a reopened Built page after the proposal exists', matched: true, reopenOnPage: true },
    { scenario: 'Look again on the linked Built while a newer Built exists', matched: true, reopenOrder: 'stale', newer: true },
    { scenario: 'Look again on the newer Built only', matched: true, reopenOrder: 'newer', newer: true },
    { scenario: 'while another observation is answered', matched: true, cli: true, contested: 'sibling' },
    { scenario: 'while the linked observation is reopened', matched: true, cli: true, contested: 'linked' },
    { scenario: 'a reply for a different Built mark', matched: true, ownReply: true, newer: true },
    { scenario: 'a revision of the same proposal', matched: true, revisionReply: true, newer: true },
    { scenario: 'with incomplete Built history', matched: false, incompleteHistory: true, newer: true },
    { scenario: 'a view-only person', matched: false, viewer: true },
    { scenario: 'from Session Refine', matched: true, sessionRefine: true },
    { scenario: 'on another device after a newer Built', matched: true, newer: true, otherDevice: true },
    { scenario: 'another proposal for the same frame and Session', matched: false },
    { scenario: 'a proposal with no source input', matched: false, noSource: true },
    { scenario: 'a send whose decision write failed', matched: false, failWrite: true },
    { scenario: 'an approved send after closing the sender, on another device after a newer Built', matched: true, approve: true, newer: true, otherDevice: true },
    { scenario: 'retrying after the send was declined', matched: true, reject: true },
    { scenario: 'retrying after the Session refused the send', matched: true, refuseSend: true },
    { scenario: 'an accepted proposal whose drawing could not reopen', matched: true, failReopen: true },
    { scenario: 'an accepted proposal whose drawing could not reopen and Built answer failed', matched: true, failReopen: true, failAnswer: true },
    { scenario: 'an accepted proposal whose Built answer failed to save', matched: true, failAnswer: true },
    { scenario: 'an approval lookup that rejects', matched: false, lookup: 'reject' },
    { scenario: 'an approval lookup that ends unsettled', matched: false, lookup: 'unsettled' },
    { scenario: 'an approved send whose decision write failed', matched: false, approve: true, failWrite: true },
] as const)('answers only the originating Built observation — $scenario', async ({ matched, ...scenario }) => {
    type BuildStore = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
    type StoredBuild = Awaited<ReturnType<BuildStore['read']>>;
    const builds = new Map<number, StoredBuild>();
    const newestNumber = vi.fn(async () => builds.size || undefined);
    let refuseAnswer = false;
    let refuseReopen = false;
    const decide = vi.fn();
    const settlementWrites = vi.fn();
    let competingAnswer: { id: string; state: 'accepted' | 'reopened' } | undefined;
    let source: { sourceSessionId: string; sourceInputId: string } | undefined;
    const picture = { mime: 'image/png' as const, sizeBytes: 120, sha256: 'a'.repeat(64), width: 1440, height: 900 };
    const designBuilds: BuildStore = {
        async save(input) {
            const number = builds.size + 1;
            builds.set(number, { number, createdAt: number, bytes: 240,
                manifest: input.manifest('newSession' in scenario ? { kind: 'person', accountId: 'requester' }
                    : { kind: 'agent', accountId: 'requester', sessionId: session.sessionId },
                    input.images.map((_, index) => ({ ...picture, blobId: `3a2eb97c-be3e-4547-bf38-86f6f006cd3${index}` }))),
                decisionSnapshot: { version: 0 }, decisionHistory: { incomplete: false, earlier: [] },
                laterBuilds: { incomplete: false, entries: [] } });
            return { number };
        },
        newestNumber,
        async list() { return [...builds.values()].reverse(); },
        async read(_ref, number, selectPicture) {
            const stored = builds.get(number)!;
            if (selectPicture) {
                selectPicture(stored.manifest);
                return { ...stored, picture: Uint8Array.of(0) };
            }
            const earlier = [...builds.values()].flatMap(build => build.number < number && build.decisionSnapshot?.decisions
                ? [{ number: build.number, manifest: build.manifest, decisions: build.decisionSnapshot.decisions }] : []);
            return { ...stored, decisionHistory: { incomplete: 'incompleteHistory' in scenario, earlier } };
        },
        async putDecisions(input) {
            if ('failWrite' in scenario || refuseAnswer) throw new PluginError({ code: 'artifact_content_unavailable', message: 'Decision store unavailable' });
            let stored = builds.get(input.number)!;
            if ('contested' in scenario && input.decisions.decisions[observation.id] === 'accepted') settlementWrites();
            if (competingAnswer) {
                const { id, state } = competingAnswer;
                competingAnswer = undefined;
                const current = stored.decisionSnapshot!;
                const payload = current.decisions!;
                stored = { ...stored, decisionSnapshot: { version: current.version + 1,
                    decisions: { ...payload, decisions: { ...payload.decisions, [id]: state },
                        ...(state === 'reopened' ? { repairs: [
                            ...payload.repairs?.filter(entry => entry.kind !== 'change' || entry.observationId !== id) ?? [],
                            { kind: 'change', observationId: id, sessionId: session.sessionId, inputId: 'fresh-input', at: 2 },
                        ] } : {}) } } };
                builds.set(input.number, stored);
            }
            if (input.expectedVersion !== stored.decisionSnapshot?.version) {
                throw new PluginError({ code: 'artifact_design_build_decisions_conflict' });
            }
            builds.set(input.number, { ...stored, decisionSnapshot: { version: input.expectedVersion + 1, decisions: input.decisions } });
        },
        async delete() { throw new Error('Unexpected delete'); },
    };
    const needsApproval = 'approve' in scenario || 'reject' in scenario || 'lookup' in scenario;
    let approvalDecided!: () => void;
    const waitForApprovalDecision = () => new Promise<void>(resolve => { approvalDecided = resolve; });
    let approval = waitForApprovalDecision();
    let refuseSend = 'refuseSend' in scenario;
    const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
    const builtFailureWords = Promise.withResolvers<string>();
    const home = await createDesignMixFixture({
        designBuilds, proposalSessionId: session.sessionId, requireHandoffApproval: needsApproval,
        mayDecide: () => !('viewer' in scenario),
        proposalReplySource: () => source!,
        sessionSendRefusal: () => refuseSend
            ? { ok: false, errorCode: 'session_access_denied', error: 'session_access_denied', requestId: 'refused-built-send' }
            : undefined,
        sessionSendReceipt(write) {
            if (write.actionCaller?.kind !== 'plugin' || !write.idempotencyKey) throw new Error('Expected the Design plugin caller');
            const localId = derivePluginSessionInputLocalIdV1({
                caller: write.actionCaller, sessionId: write.sessionId, idempotencyKey: write.idempotencyKey,
            });
            source = { sourceSessionId: write.sessionId, sourceInputId: localId };
            return { status: 'accepted', localId };
        },
        proposalRootSource() {
            if (!source) throw new Error('No input was delivered to the agent');
            return 'noSource' in scenario ? undefined : source;
        },
    });
    onTestFinished(home.dispose);
    const designArtifactRef = { kind: 'artifact' as const, ...ref };
    const image = { width: picture.width, height: picture.height, sizeBytes: picture.sizeBytes, mediaId: 'built-picture', mediaKind: 'image', file: {
        path: 'image.png', sessionId: session.sessionId, storage: 'session', mimeType: picture.mime, sha256: picture.sha256,
    } };
    const observation = { id: 'gap', number: 1, viewId: 'desktop', text: 'The header has a gap.',
        place: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 } };
    const save = (requestId: string, observations: typeof observation[]) => home.invoke(DESIGN_ACTION_IDS.builtSave, {
        designArtifactRef, sessionId: session.sessionId, requestId,
        selection: { kind: 'revision', revision }, observations,
        views: [{ id: observation.viewId, frameId, viewportId: 'desktop', modeId: 'light', reference: image, built: image }],
    }, { surface: 'agent', sessionId: session.sessionId }) as { number: number };

    const sibling = { ...observation, id: 'sibling-gap', number: 2, text: 'The header has a second gap.' };
    const withSibling = 'newSession' in scenario || 'approve' in scenario || 'ownReply' in scenario
        || 'contested' in scenario || 'reopenOrder' in scenario;
    const { number } = await save('3a2eb97c-be3e-4547-bf38-86f6f006cd3a', withSibling ? [observation, sibling] : [observation]);
    const executeAction = homeActions(home);
    const sessionInputCaller = { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: DESIGN_ACTION_IDS.mixHandoff };
    const openSideChat = vi.fn<PluginUiHostApi['openSideChat']>(async () => {});
    async function open(device: Map<string, JsonValue>, canEdit = true, sessionRefine = false) {
        const view = surface();
        const reopened = () => ({ artifactId: ref.artifactId, revision: home.revisions.get(ref.artifactId)!,
            title: 'Plans', work: home.rows.get(ref.artifactId)! });
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, canEdit, onStatus, sessionInputCaller,
            ...(sessionRefine ? { chrome: 'details', refinement: true, sessionId: session.sessionId } : { chrome: 'studio' }),
            presentFailure: async error => error.code === 'artifact_content_unavailable' && 'failReopen' in scenario
                ? builtFailureWords.promise : undefined,
            waitForHandoffApproval: async (receipt, signal) => {
                await approval;
                signal.throwIfAborted();
                if ('lookup' in scenario) {
                    if (scenario.lookup === 'reject') throw new Error('Approval lookup unavailable');
                    return { settled: false, result: null };
                }
                return home.readHandoffApproval(receipt.artifactId);
            },
            executeAction: (id, value, options) => {
                if (id === DESIGN_ACTION_IDS.proposalsDecide) decide();
                return id === DESIGN_ACTION_IDS.builtList || id === DESIGN_ACTION_IDS.builtRead || id === DESIGN_ACTION_IDS.builtAccept
                    ? home.invoke(id, value as Invocation) : executeAction(id, value, options);
            },
            opened: reopened(), async reopen() {
                if (refuseReopen) {
                    refuseReopen = false;
                    throw new PluginError({ code: 'design_content_unavailable' });
                }
                return reopened();
            }, onImplement: async () => {},
            hostApi: { publishCurrentUiContext: vi.fn(), openSideChat, readSession: async () => null, watchSession: async () => ({ dispose() {} }),
                async deviceState(state: PluginUiDeviceStateRequestV1) {
                    if (state.operation === 'write') device.set(state.key, state.value);
                    if (state.operation === 'update') device.set(state.key, { ...(device.get(state.key) as Record<string, JsonValue> ?? state.initial), ...state.set });
                    return { status: 'ready' as const, value: device.get(state.key) ?? null };
                } },
        }); });
        return view;
    }

    const sendingDevice = new Map<string, JsonValue>();
    const first = await open(sendingDevice);
    await first.press(`Built ${number}`);
    await first.press('Change the design');
    if ('newSession' in scenario) {
        expect(openSideChat).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'seed', seed: expect.objectContaining({ postCreateAction: expect.any(Object) }),
        }), expect.anything());
        const draft = PluginUiOpenSideChatRequestV1Schema.parse(openSideChat.mock.calls[0]?.[0]);
        if (draft.kind !== 'seed' || !draft.seed.postCreateAction) throw new Error('Expected the Built refinement draft');
        const detail = draft.seed.currentUiContext?.detail;
        expect(detail).toMatchObject({
            builtObservation: { number, observationId: observation.id, text: observation.text },
        });
        expect(home.sends).toHaveLength(0);
        const snapshot = () => builds.get(number)?.decisionSnapshot;
        expect(snapshot()).toEqual({ version: 0 });
        await first.press(`Built ${number}`);
        await first.press('Change the design');
        expect(openSideChat.mock.calls[1]?.[0]).toEqual(draft);
        await first.close();

        const newSessionId = session.sessionId;
        const firstInputId = 'new-session-first-input';
        const binding = bindPluginUiNewSessionPostCreateActionV1(draft.seed.postCreateAction,
            newSessionId, 'Leave everything else as it is.', firstInputId);
        expect(binding.action).toEqual({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtAccept });
        await home.invoke(binding.action.localId, binding.input as Invocation);
        expect(snapshot()?.decisions?.repairs).toEqual([expect.objectContaining({
            kind: 'change', observationId: observation.id, sessionId: newSessionId, inputId: firstInputId,
        })]);
        expect(snapshot()?.decisions?.decisions).toEqual({});

        // Supply the admitted source identity at the Agent boundary.
        if (!detail || typeof detail !== 'object' || Array.isArray(detail)) throw new Error('Expected Design context');
        source = { sourceSessionId: newSessionId, sourceInputId: firstInputId };
        const proposal = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
            ...change('With a gap'), target: detail.target,
        } as Invocation, { surface: 'agent', sessionId: newSessionId }) as { firstMessage: { messageRef: ProposalRef } };
        const accept = () => home.decideProposal({
            proposalRef: proposal.firstMessage.messageRef, decision: 'accept', expectedRevision: revision,
        }, 'cli');
        await expect(accept()).resolves.toMatchObject({ builtSettlement: { state: 'settled' } });
        const settled = snapshot();
        expect(settled?.decisions?.decisions).toEqual({ [observation.id]: 'accepted' });
        await expect(accept()).resolves.toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
        expect(snapshot()).toEqual(settled);
        const built = await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
        expect(built).toMatchObject({ decisions: { [observation.id]: { state: 'accepted' } } });
        expect(built).not.toHaveProperty(['decisions', sibling.id]);
        return;
    }
    if ('failWrite' in scenario) {
        expect(home.sends).toHaveLength(0);
        expect(first.element.querySelector('[role="alert"]')?.textContent).toContain('Decision store unavailable');
        const read = await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
        expect(read).not.toHaveProperty('repairs.0');
        return;
    }
    if (needsApproval) {
        expect(onStatus).toHaveBeenLastCalledWith('Waiting for approval before it is sent.');
        expect(home.sends).toHaveLength(0);
        // The other answers on the page don't wait for this one.
        await first.press(`Built ${number}`);
        expect(first.button('Repair')?.disabled).toBe(false);
        if ('lookup' in scenario) {
            await act(async () => { approvalDecided(); });
            expect(onStatus).toHaveBeenLastCalledWith(DESIGN_MARKUP_APPROVAL_INBOX);
            expect(home.sends).toHaveLength(0);
            const read = await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
            expect(read).not.toHaveProperty(['decisions', observation.id]);
            expect(read).not.toHaveProperty('repairs.0');
            return;
        }
        if ('approve' in scenario) await first.close();
        await act(async () => {
            const decision = await home.decideHandoff('approve' in scenario ? 'approve' : 'reject');
            expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: {
                status: 'approve' in scenario ? 'executed' : 'rejected',
                ...('approve' in scenario ? { execution: { ok: true } } : {}),
            } });
            approvalDecided();
        });
        if ('approve' in scenario) expect(home.sends).toHaveLength(1);
    }
    if ('reject' in scenario || 'refuseSend' in scenario) {
        expect(home.sends).toHaveLength(0);
        const firstRecord = builds.get(number)?.decisionSnapshot?.decisions?.repairs?.[0];
        expect(firstRecord).toMatchObject({ kind: 'change', observationId: observation.id, sessionId: session.sessionId });
        if (firstRecord?.kind !== 'change') throw new Error('Expected the first press to reserve an input');
        if ('refuseSend' in scenario) expect(first.element.querySelector('[role="alert"]')?.textContent).toBeTruthy();

        const read = await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
        expect(read).toMatchObject({ decisions: {} });
        expect(read).not.toHaveProperty('repairs.0');

        await first.close();
        const reopened = await open(new Map());
        await reopened.press(`Built ${number}`);
        expect(reopened.button('Change the design')?.disabled).toBe(false);
        expect(reopened.button('Repair')?.disabled).toBe(false);
        refuseSend = false;
        approval = waitForApprovalDecision();
        await reopened.press('Change the design');
        if ('reject' in scenario) {
            expect(home.sends).toHaveLength(0);
            await act(async () => {
                expect(await home.decideHandoff('approve')).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                approvalDecided();
            });
        }
        await reopened.close();
        expect(home.sends).toHaveLength(1);
        expect(source?.sourceInputId).not.toBe(firstRecord.inputId);
    }
    const records = builds.get(number)?.decisionSnapshot?.decisions?.repairs;
    expect(records?.slice(-1)).toMatchObject([{ kind: 'change', observationId: observation.id,
        sessionId: source?.sourceSessionId, inputId: source?.sourceInputId }]);
    const sent = home.sends.at(-1)!;
    expect(sent).toMatchObject({ session, input: { text: `Change the design so that it matches Built ${number}: ${observation.text}` } });
    await first.close();
    const before = await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
    expect(before).toMatchObject({ decisions: {} });
    expect(before).not.toHaveProperty('repairs.0');
    if ('newer' in scenario) await save('3a2eb97c-be3e-4547-bf38-86f6f006cd3b', 'reopenOrder' in scenario ? [observation] : []);
    if (!matched && !('noSource' in scenario || 'viewer' in scenario || 'incompleteHistory' in scenario)) {
        // A different input really reaches the same Session with the same target.
        await home.executeNative(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
            v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
            delivery: 'send', input: { text: 'Another design request', attachments: sent.input.attachments },
            idempotencyKey: 'same-frame-another-input',
        });
    }
    const [attachment] = (await home.resolveAttachment(sent.input.attachments![0]!)).attachments;
    expect(attachment?.status).toBe('ready');
    const { target: askedTarget } = JSON.parse(attachment!.context!);
    const agent = { surface: 'agent' as const, sessionId: sent.session.sessionId };
    let otherProposal: ProposalRef | undefined;
    if ('approve' in scenario) {
        const linkedInput = source;
        await home.executeNative(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
            v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
            delivery: 'send', input: { text: 'Unrelated design request', attachments: sent.input.attachments },
            idempotencyKey: 'same-frame-another-input',
        });
        expect(await home.decideHandoff('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
        const unrelated = home.sends.at(-1)!;
        expect(unrelated.session).toEqual(sent.session);
        expect(unrelated.idempotencyKey).not.toEqual(sent.idempotencyKey);
        const [delivered] = (await home.resolveAttachment(unrelated.input.attachments![0]!)).attachments;
        expect(delivered?.status).toBe('ready');
        const { target: unrelatedTarget } = JSON.parse(delivered!.context!);
        const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate,
            { ...change('Unrelated'), target: unrelatedTarget } as Invocation, agent) as { firstMessage: { messageRef: ProposalRef } };
        otherProposal = result.firstMessage.messageRef;
        source = linkedInput;
    }
    const original = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('With a gap'), target: askedTarget } as Invocation, agent) as { firstMessage: { messageRef: ProposalRef } };
    if ('reopenOnPage' in scenario) {
        const view = await open(sendingDevice);
        await view.press(`Built ${number}`);
        if (!view.button('It’s fine so')) {
            await act(async () => view.element.querySelector<HTMLButtonElement>('button.chg')!.click());
        }
        await view.press('It’s fine so');
        const stored = () => builds.get(number)?.decisionSnapshot?.decisions;
        expect(stored()).toMatchObject({ decisions: { [observation.id]: 'accepted' }, repairs: records });
        await view.press('Look again');
        expect(await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number })).toMatchObject({ decisions: {} });
        expect(stored()).toMatchObject({ decisions: { [observation.id]: 'reopened' } });
        await view.close();

        const editor = await open(sendingDevice);
        await act(async () => editor.chip()!.click());
        expect(editor.review()).toContain('Why With a gap');
        await editor.press('Accept');
        expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'With a gap' });
        expect(stored()).toMatchObject({ decisions: { [observation.id]: 'reopened' }, repairs: [] });
        return;
    }
    if ('reopenOrder' in scenario) {
        const originalLink = records!.at(-1)!;
        const siblingLink = { kind: 'change', observationId: sibling.id, sessionId: session.sessionId, inputId: 'sibling-input', at: 1 } as const;
        const repair = { kind: 'repair', observationId: observation.id, sessionId: session.sessionId, at: 2 } as const;
        const stored = (buildNumber = number) => builds.get(buildNumber)?.decisionSnapshot?.decisions;
        const mark = (buildNumber: number, accepted: boolean) => home.invoke(DESIGN_ACTION_IDS.builtAccept, {
            designArtifactRef, number: buildNumber, observationId: observation.id, accepted,
        });
        const link = (update: typeof repair | typeof siblingLink) => home.invoke(DESIGN_ACTION_IDS.builtAccept, { designArtifactRef, number, update });
        const accept = (proposalRef = original.firstMessage.messageRef, expectedRevision = revision) =>
            home.decideProposal({ proposalRef, decision: 'accept', expectedRevision }, 'cli');
        await link(siblingLink);

        const selected = scenario.reopenOrder === 'newer' ? number + 1 : number;
        if (scenario.reopenOrder === 'fresh') {
            await expect(accept()).resolves.toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' }, builtSettlement: { state: 'settled' } });
            await mark(selected, false);
            const view = await open(new Map());
            await view.press(`Built ${number}`);
            await view.press('Change the design');
            await view.close();
            const resent = home.sends.at(-1)!;
            expect(resent.idempotencyKey).not.toEqual(sent.idempotencyKey);
            const [reply] = (await home.resolveAttachment(resent.input.attachments![0]!)).attachments;
            expect(reply?.status).toBe('ready');
            const { target: freshTarget } = JSON.parse(reply!.context!);
            const currentRevision = home.revisions.get(ref.artifactId)!;
            const next = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
                ...change('Fresh gap'), target: freshTarget,
            } as Invocation, agent) as typeof original;
            await link(repair);
            await expect(accept(next.firstMessage.messageRef, currentRevision)).resolves.toMatchObject({
                docEditProposalDispositionV1: { state: 'accepted' }, builtSettlement: { state: 'settled' },
            });
            expect(stored()?.decisions[observation.id]).toBe('accepted');
            expect(stored()?.repairs).toEqual([siblingLink, expect.objectContaining({ kind: 'change', observationId: observation.id,
                inputId: source!.sourceInputId }), repair]);
        } else {
            await link(repair);
            await mark(selected, true);
            await mark(selected, false);
            const result = await accept();
            expect(result).toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
            if (scenario.reopenOrder === 'newer') {
                expect(result).toMatchObject({ builtSettlement: { state: 'settled' } });
                expect(stored()?.decisions[observation.id]).toBe('accepted');
                expect(stored()?.repairs).toEqual([originalLink, siblingLink, repair]);
                expect(stored(selected)?.decisions[observation.id]).toBe('reopened');
            } else {
                expect(result).not.toHaveProperty('builtSettlement');
                expect(stored()?.decisions[observation.id]).toBe('reopened');
                expect(stored()?.repairs).toEqual([siblingLink, repair]);
            }
        }
        return;
    }
    if ('cli' in scenario || 'ownReply' in scenario || 'revisionReply' in scenario || 'viewer' in scenario || 'incompleteHistory' in scenario) {
        let proposalRef = original.firstMessage.messageRef;
        if ('ownReply' in scenario || 'revisionReply' in scenario) {
            const round = await open(new Map(), true, true);
            await act(async () => round.chip()!.click());
            await round.askAgain('Adjust the gap.');
            const revisionSend = home.sends.at(-1)!;
            expect(revisionSend.idempotencyKey).not.toEqual(sent.idempotencyKey);
            const [revised] = (await home.resolveAttachment(revisionSend.input.attachments![0]!)).attachments;
            expect(revised?.status).toBe('ready');
            const refinement = JSON.parse(revised!.context!);
            expect(refinement.parentMessageRef).toEqual(proposalRef);
            await round.close();
            if ('ownReply' in scenario) {
                await home.invoke(DESIGN_ACTION_IDS.builtAccept, { designArtifactRef, number, update: {
                    kind: 'change', observationId: sibling.id, sessionId: session.sessionId, inputId: source.sourceInputId, at: 1,
                } });
            }
            const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate,
                { ...change('Revised gap'), target: refinement.target, parentMessageRef: refinement.parentMessageRef } as Invocation, agent) as { message: { messageRef: ProposalRef } };
            proposalRef = result.message.messageRef;
        }
        const accept = () => home.decideProposal({ proposalRef, decision: 'accept', expectedRevision: revision }, 'cli');
        if ('viewer' in scenario) {
            await expect(accept()).rejects.toMatchObject({ code: 'artifact_access_denied' });
            expect(newestNumber).not.toHaveBeenCalled();
            return;
        }
        if ('contested' in scenario) {
            competingAnswer = scenario.contested === 'linked'
                ? { id: observation.id, state: 'reopened' } : { id: sibling.id, state: 'accepted' };
        }
        const result = await accept();
        expect(result).toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
        const expected = 'ownReply' in scenario ? sibling.id : observation.id;
        const read = () => home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
        if ('incompleteHistory' in scenario) {
            expect(result).toMatchObject({ builtSettlement: { state: 'failed', code: 'artifact_content_unavailable' } });
            expect(await read()).not.toHaveProperty(['decisions', expected]);
            return;
        }
        if ('contested' in scenario) {
            const decisions = builds.get(number)?.decisionSnapshot?.decisions?.decisions;
            if (scenario.contested === 'linked') {
                expect(result).not.toHaveProperty('builtSettlement');
                expect(decisions).toEqual({ [observation.id]: 'reopened' });
                expect(settlementWrites).toHaveBeenCalledTimes(1);
            } else {
                expect(result).toMatchObject({ builtSettlement: { state: 'settled' } });
                expect(decisions).toEqual({ [observation.id]: 'accepted', [sibling.id]: 'accepted' });
                expect(settlementWrites).toHaveBeenCalledTimes(2);
            }
            return;
        }
        expect(result).toMatchObject({ builtSettlement: { state: 'settled' } });
        expect(await read()).toMatchObject({ decisions: { [expected]: { state: 'accepted' } } });
        if ('ownReply' in scenario) expect(await read()).not.toHaveProperty(['decisions', observation.id]);
        await home.invoke(DESIGN_ACTION_IDS.builtAccept, { designArtifactRef, number, observationId: expected, accepted: false });
        await expect(accept()).resolves.toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
        expect(builds.get(number)?.decisionSnapshot?.decisions?.decisions[expected]).toBe('reopened');
        if ('cli' in scenario) {
            const currentRevision = home.revisions.get(ref.artifactId)!;
            const currentFrame = home.rows.get(ref.artifactId)!.frames[frameId]!;
            const replacement = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
                ...change('Another edit from the same input'), target: { ...askedTarget, baseRevision: currentRevision,
                    frameRevision: currentFrame.frameRevision },
            } as Invocation, agent) as { firstMessage: { messageRef: ProposalRef } };
            await expect(home.decideProposal({ proposalRef: replacement.firstMessage.messageRef, decision: 'accept',
                expectedRevision: currentRevision }, 'cli')).resolves.toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
            expect(builds.get(number)?.decisionSnapshot?.decisions?.decisions[expected]).toBe('reopened');
        }
        return;
    }
    const viewer = await open(new Map(), false);
    await viewer.press(`Built ${'newer' in scenario ? number + 1 : number}`);
    expect(viewer.button('Change the design')).toBeUndefined();
    await viewer.close();
    const view = await open('otherDevice' in scenario ? new Map() : sendingDevice, true, 'sessionRefine' in scenario);
    newestNumber.mockClear();
    await act(async () => view.chip()!.click());
    expect(view.review()).toContain('Why With a gap');
    refuseAnswer = 'failAnswer' in scenario;
    refuseReopen = 'failReopen' in scenario;
    onStatus.mockClear();
    await view.press('Accept');
    if ('approve' in scenario) {
        if (otherProposal?.kind !== 'discussion') throw new Error('Expected another discussion proposal');
        await expect(home.executeNative('discussion.read', { discussionId: otherProposal.discussion.discussionId, messageId: otherProposal.messageId }))
            .resolves.toMatchObject({ messages: [{ docEditProposalDispositionV1: { state: 'open' } }] });
    }
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'With a gap' });
    if ('failReopen' in scenario) {
        expect(decide).toHaveBeenCalledOnce();
        expect(onStatus).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
        const retry = onStatus.mock.lastCall?.[1];
        await act(async () => { builtFailureWords.resolve('Decision store unavailable'); });
        expect(onStatus).toHaveBeenLastCalledWith(expect.any(String), retry);
        expect(onStatus).not.toHaveBeenCalledWith('The design is changed');
        await act(async () => retry!.run());
        expect(decide).toHaveBeenCalledOnce();
        expect(view.chip()).toBeNull();
    }
    const read = await home.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number });
    if ('failAnswer' in scenario) {
        expect(read).not.toHaveProperty(['decisions', observation.id]);
        expect(onStatus).toHaveBeenCalledWith('The design is changed, but its mark on Built may still be open. Choose “It’s fine so” there.');
        await view.close();
        const reopened = await open(sendingDevice);
        expect(reopened.chip()).toBeNull();
    } else if (matched) {
        expect(read).toMatchObject({ decisions: { [observation.id]: { state: 'accepted' } } });
        expect(read).not.toHaveProperty(['decisions', sibling.id]);
    }
    else expect(read).not.toHaveProperty(["decisions", observation.id]);
    if ('noSource' in scenario) expect(newestNumber).not.toHaveBeenCalled();
    if (matched) expect(newestNumber).toHaveBeenCalledOnce();
});

it.each([2, 20])('checks access with one newest-number read for %i Builts', async count => {
    const newestNumber = vi.fn(async () => count);
    const list = vi.fn(async () => { throw new Error('Opened the build list'); });
    const read = vi.fn(async () => { throw new Error('Opened a manifest'); });
    const home = await createDesignMixFixture({
        designBuilds: {
            newestNumber, list, read,
            async save() { throw new Error('Unexpected save'); },
            async putDecisions() { throw new Error('Unexpected write'); },
            async delete() { throw new Error('Unexpected delete'); },
        },
    });
    onTestFinished(home.dispose);
    const designArtifactRef = { kind: 'artifact' as const, ...ref };
    await expect(home.invoke(DESIGN_ACTION_IDS.builtList, { designArtifactRef, projection: 'newest' }))
        .resolves.toEqual({ builds: [], newestBuildNumber: count });
    expect(newestNumber).toHaveBeenCalledExactlyOnceWith(designArtifactRef);
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
});

it('closes an earlier held proposal when a colleague declines it', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const comment = prepareCanvasDiscussionMutationV1({ target: target(), localId: 'note', content: { v: 1, parts: [{ t: 'text', text: 'Too long' }] } }, ref.serverId);
    const { firstMessage: { messageRef: parentMessageRef } } = await home.executeNative(comment.actionId, comment.input) as { firstMessage: { messageRef: JsonValue } };
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('First idea'), target: target(), parentMessageRef } as Invocation) as { message: { messageRef: ProposalRef } };
    let listed!: () => void;
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'studio', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
    }); });
    await act(async () => view.chip()!.click());
    await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Still open'), target: target(), parentMessageRef } as Invocation);
    await act(async () => listed());
    expect(view.review()).toContain('Why First idea');
    expect(view.button('Accept')).toBeDefined();
    await home.decideProposal({ proposalRef: first.message.messageRef, decision: 'decline' });
    await act(async () => listed());
    expect(view.button('Accept')).toBeUndefined();
    expect(view.button('Decline')).toBeUndefined();
    await act(async () => view.chip()!.click());
    expect(view.review()).toContain('Why Still open');
    expect(view.button('Accept')).toBeDefined();
});


it.each(['proposal', 'comment'] as const)('offers the newest proposal under a comment when the last reply is a %s', async last => {
    const home = await createDesignMixFixture({ proposalSessionId: 'side-chat' });
    onTestFinished(home.dispose);
    const comment = prepareCanvasDiscussionMutationV1({ target: target(), localId: 'note', content: { v: 1, parts: [{ t: 'text', text: 'Too long' }] } }, ref.serverId);
    const { firstMessage: { messageRef: parentMessageRef } } = await home.executeNative(comment.actionId, comment.input) as { firstMessage: { messageRef: JsonValue } };
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('First idea'), target: target(), parentMessageRef } as Invocation) as { message: { messageRef: ProposalRef } };
    const second = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Second idea'), target: target(), parentMessageRef } as Invocation) as { message: { messageRef: ProposalRef } };
    if (last === 'comment') {
        const reply = prepareCanvasDiscussionMutationV1({ target: target(), parentMessageRef: first.message.messageRef,
            localId: 'follow-up', content: { v: 1, parts: [{ t: 'text', text: 'I agree.' }] } }, ref.serverId);
        await home.executeNative(reply.actionId, reply.input);
    }
    let listed!: () => void;
    const executeAction = homeActions(home);
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'studio', canEdit: true, onStatus: vi.fn(), executeAction,
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
    }); });
    expect(view.chip()).not.toBeNull();
    await act(async () => view.chip()!.click());
    expect(view.review()).toContain('Why Second idea');
    expect(view.button('Accept')).toBeDefined();
    const readCount = executeAction.mock.calls.filter(([id]) => id === 'discussion.read').length;
    await home.decideProposal({ proposalRef: second.message.messageRef, decision: 'decline' });
    await act(async () => listed());
    expect(view.button('Accept')).toBeUndefined();
    expect(view.chip()).not.toBeNull();
    await act(async () => view.chip()!.click());
    expect(view.review()).toContain('Why First idea');
    expect(readCount).toBe(0);
    expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.read')).toHaveLength(0);
});

it('keeps the known proposal head after Implement goes back to As drawn', async () => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const original = home.rows.get(ref.artifactId)!;
    await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Old proposal'), target: target() } as Invocation);
    home.advance(ref.artifactId, work('Saved refinement', { ...pinned('destination'), frameRevision: frameRevision + 1 }));
    const head = home.revisions.get(ref.artifactId)!;
    const implement = vi.fn(async () => revision);
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), retainSavedRevision: true, refinement: true, hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn() },
        opened: { artifactId: ref.artifactId, revision: head, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        reopen: async () => ({ artifactId: ref.artifactId, revision, title: 'Plans', work: original }),
        onImplement: implement,
        editorOptions: { focusNodeId: frameId, initialSelection: { frameId, layerId: 'copy' } },
    }); });
    await act(async () => view.chip()!.click());
    expect(view.button('Accept')).toBeUndefined();
    await act(async () => view.element.querySelector<HTMLButtonElement>('[aria-label="Close review"]')!.click());
    await view.press('Build this');
    expect(implement).toHaveBeenCalledWith(expect.objectContaining({ revision: head }), frameId);
    await act(async () => view.chip()!.click());
    expect.soft(view.button('Accept')).toBeUndefined();
    expect(view.button('Refine latest')).toBeDefined();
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

it('opens the drawing for a proposal made on the current Home version', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const drawing = home.rows.get(ref.artifactId)!;
    const view = surface();
    let changed!: (now: typeof revision) => void;
    let listed!: () => void;
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), retainSavedRevision: true, refinement: true, hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn() },
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: drawing },
        reopen: async now => ({ artifactId: ref.artifactId, revision: now!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
        watchRevision: async (_id, listener) => { changed = listener; return { dispose() {} }; },
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
    }); });
    home.advance(ref.artifactId, work('New drawing', { ...pinned('destination'), frameRevision: frameRevision + 1 }));
    const head = home.revisions.get(ref.artifactId)!;
    await act(async () => changed(head));
    await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Current proposal'), target: target(head, frameRevision + 1) } as Invocation);
    await act(async () => listed());
    await act(async () => view.chip()!.click());
    expect(view.button('Accept')).toBeUndefined();
    await view.press('Refine latest');
    expect(view.element.querySelector('textarea[aria-label="Ask for another change"]')).toBeNull();
    await view.press('Accept');
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Current proposal' });
});


it.each(['renamed', 'redrawn'] as const)('reviews a proposal that arrives after the design was %s against the version at the Home', async state => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const drawing = home.rows.get(ref.artifactId)!;
    const view = surface();
    let changed!: (now: typeof revision) => void;
    let listed!: () => void;
    const onStatus = vi.fn();
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    let notify!: (event: MountedAction) => void;
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus, executeAction: homeActions(home),
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: drawing }, retainSavedRevision: true, refinement: true,
        reopen: async now => ({ artifactId: ref.artifactId, revision: now ?? home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
        watchRevision: async (_id, listener) => { changed = listener; return { dispose() {} }; },
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
        hostApi: { openSideChat: vi.fn(async () => {}), publishCurrentUiContext: publish,
            watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
    }); });
    // Made for the drawing on screen, before the design changed, but it reaches this editor after it.
    await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Shorter'), target: target() } as Invocation);
    const latestFrame = frameRevision + 1;
    if (state === 'redrawn') home.advance(ref.artifactId, work('Peer copy', { ...pinned('destination'), frameRevision: latestFrame }));
    else home.revisions.set(ref.artifactId, { ...revision, headerVersion: revision.headerVersion + 1 });
    const now = home.revisions.get(ref.artifactId)!;
    await act(async () => changed(now));
    await act(async () => listed());
    await act(async () => view.chip()!.click());
    if (state === 'redrawn') {
        expect(view.review()).toContain('the design is now at');
        expect(view.button('Accept')).toBeUndefined();
        await view.askAgain('Make it shorter on this version.', 'Refine latest');
        expect(home.sends.at(-1)?.session).toEqual(session);
        const offered = publish.mock.lastCall?.[0]?.commands?.find(entry =>
            entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
        if (offered?.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
        expect(offered.input).toMatchObject({ target: target(now, latestFrame) });
        const followUp = { ...(offered.input as Record<string, JsonValue>), ...change('Shorter peer copy') } as Invocation;
        await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: followUp as JsonValue,
            result: await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, followUp) as JsonValue }));
        await view.press('Accept');
        expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Shorter peer copy' });
        return;
    }
    await view.press('Accept');
    expect(home.revisions.get(ref.artifactId)).toEqual({ headerVersion: now.headerVersion + 1, bodyVersion: now.bodyVersion + 1 });
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Shorter' });
});

it.each([
    { badge: 'untouched badge', decision: 'Accept' },
    { badge: 'replaced badge', decision: 'Accept' },
    { badge: 'untouched badge', decision: 'Decline' },
    { badge: 'replaced badge', decision: 'Decline' },
    { badge: 'untouched badge', decision: 'peer decline' },
    { badge: 'replaced badge', decision: 'peer decline' },
] as const)('retires the unused producer composer selection on $decision with $badge', async ({ badge, decision }) => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    let notify!: (event: MountedAction) => void;
    let listed!: () => void;
    let composer: ComposerSnapshotV1 = {
        revision: 1, ref: { kind: 'session', sessionId: session.sessionId }, text: '', references: [], attachments: [],
        layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true },
        state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
    };
    const applyComposer: PluginUiHostApi['applyComposer'] = async (_ref, transaction) => {
        expect(transaction.expectedRevision).toBe(composer.revision);
        let attachments = [...composer.attachments];
        for (const operation of transaction.operations) {
            if (operation.kind === 'attachment.add') attachments = [{
                v: 1, instanceId: 'refinement', attachment: { pluginId: DESIGN_PLUGIN_ID, localId: operation.attachmentLocalId }, ...operation.value,
                presentation: { ...operation.value.presentation, typeLabel: 'Design selection' }, availability: { status: 'ready' },
            }];
            else if (operation.kind === 'attachment.remove') attachments = attachments.filter(item => item.instanceId !== operation.instanceId);
            else throw new Error('Unexpected change to the person’s draft');
        }
        composer = { ...composer, attachments, revision: composer.revision + 1 };
        return { status: 'applied', revision: composer.revision };
    };
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        initialProposalRef: first.firstMessage.messageRef, refinement: true, startRefinement: true,
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
        reopen: async now => ({ artifactId: ref.artifactId, revision: now ?? home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
        editorOptions: { focusNodeId: frameId, initialSelection: { frameId, layerId: 'card' } },
        hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn(async () => {}), readComposer: async () => ({ status: 'ready', snapshot: composer }), applyComposer,
            watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
    }); });
    expect(composer.attachments).toHaveLength(1);
    let parent = first.firstMessage.messageRef;
    const adjustments = decision !== 'Accept' ? [] : [['Make it shorter.', 'Shorter'], ['Use a stronger verb.', 'Direct']] as const;
    for (const [request, resultText] of adjustments) {
        await view.askAgain(request);
        const sent = home.sends.at(-1)!;
        expect(sent).toMatchObject({ session, input: { text: request } });
        const delivered = await home.resolveAttachment(sent.input.attachments![0]!);
        expect(JSON.parse(delivered.attachments[0]!.context!)).toMatchObject({ parentMessageRef: parent, target: target() });
        const adjustment = { ...change(resultText), target: target(), parentMessageRef: parent };
        const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, adjustment as Invocation) as { message: { messageRef: ProposalRef } };
        await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: adjustment as JsonValue, result }));
        parent = result.message.messageRef;
        expect(view.review()).toContain(`Why ${resultText}`);
    }
    const kept = composer.attachments[0]!;
    const otherWork = { ...target(), ref: pinned('first').ref };
    const replacement = designSelectionAttachment({
        frameId, target: otherWork, selection: [otherWork.nodeId],
    }, DESIGN_REFINEMENT_ATTACHMENT_ID).value;
    const newer = { ...kept, key: replacement.key, value: replacement.value };
    composer = { ...composer, revision: composer.revision + 1, text: 'My next note',
        attachments: badge === 'replaced badge' ? [newer] : [kept] };
    if (decision === 'peer decline') {
        await home.decideProposal({ proposalRef: parent, decision: 'decline' });
        await act(async () => listed());
    } else {
        await view.press(decision);
    }
    if (decision === 'Accept') {
        expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Direct' });
    } else {
        expect(view.button('Decline')).toBeUndefined();
        expect(home.revisions.get(ref.artifactId)).toEqual(revision);
    }
    const attachments = composer.attachments.map(item => ({
        attachmentLocalId: item.attachment.localId, value: { key: item.key, value: item.value, presentation: replacement.presentation },
    }));
    await home.executeNative(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
        v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
        delivery: 'send', idempotencyKey: 'typed-follow-up',
        input: { text: composer.text, ...(attachments.length ? { attachments } : {}) },
    });
    const sent = home.sends.at(-1)!;
    expect(sent).toMatchObject({ session, input: { text: 'My next note' } });
    if (badge === 'replaced badge') {
        expect(sent.input.attachments).toHaveLength(1);
        const delivered = await home.resolveAttachment(sent.input.attachments![0]!);
        expect(JSON.parse(delivered.attachments[0]!.context!)).toMatchObject({ target: otherWork });
    } else {
        expect(sent.input.attachments ?? []).toEqual([]);
    }
});


it.each(['card', 'copy'])('describes the reviewed frame and layer %s when asking for a second proposal', async nodeId => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const drawing = work('First frame', pinned('destination'));
    const otherFrame = 'reviewed-frame';
    const other = work('Second frame', { ...pinned('destination'), frameId: otherFrame, frameRevision: 7 });
    drawing.roots.push(otherFrame);
    drawing.nodes[otherFrame] = other.nodes[otherFrame]!;
    drawing.frames[otherFrame] = other.frames[otherFrame]!;
    home.rows.set(ref.artifactId, drawing);
    const reviewed = { ...target(), frameId: otherFrame, nodeId, frameRevision: 7 };
    const opening = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('First idea'), target: reviewed } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    const executeAction = homeActions(home);
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    let notify!: (event: MountedAction) => void;
    const view = surface();
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'app' },
            accountScope: { serverId: ref.serverId, accountId: 'requester' } },
        subPath: `work/${ref.artifactId}`, signal: view.signal, launchInput: { proposal: opening.firstMessage.messageRef },
        hostApi: { executeAction, openSideChat: vi.fn(async () => {}), publishCurrentUiContext: publish,
            watchCurrentUiAction: async (listener: typeof notify) => { notify = listener; return { dispose() {} }; } },
    }));
    expect(view.review()).toContain('Why First idea');
    await act(async () => view.element.querySelector<HTMLButtonElement>('[aria-label="Close review"]')!.click());
    const firstFrame = view.element.querySelector<HTMLElement>('[role="treeitem"]');
    expect(firstFrame?.textContent).toContain('Main');
    await act(async () => firstFrame!.click());
    expect(publish.mock.lastCall?.[0]?.detail).toMatchObject({ frameId, selection: ['card'], expectedFrameRevision: frameRevision });
    await act(async () => view.chip()!.click());
    const offered = () => publish.mock.lastCall?.[0]?.commands?.map(({ command }) => command.kind === 'executeAction' ? command : undefined);
    expect(offered()?.map(command => command?.action)).toEqual([DESIGN_ACTION_IDS.edit]);
    await view.askAgain('Make it shorter.');
    expect(home.sends).toHaveLength(1);
    expect(offered()?.map(command => command?.action)).toEqual([DESIGN_ACTION_IDS.proposalsCreate]);

    expect.soft(publish.mock.lastCall?.[0]?.detail).toMatchObject({
        pageId: otherFrame, frameId: otherFrame, selection: [nodeId], expectedFrameRevision: 7,
    });
    expect(offered()?.[0]?.input).toMatchObject({ target: reviewed, parentMessageRef: opening.firstMessage.messageRef });
    const reads = () => executeAction.mock.calls.filter(([id]) => id === 'discussion.read' || id === 'discussion.list').length;
    const before = reads();
    const proposed = { ...(offered()![0]!.input as Record<string, JsonValue>), ...change('Second idea') } as Invocation;
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: proposed as JsonValue,
        result: await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, proposed) as JsonValue }));
    expect(reads()).toBe(before);
    expect(home.revisions.get(ref.artifactId)).toEqual(revision);
    expect(view.review()).toContain('Why Second idea');
    await view.press('Accept');
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'First frame' });
    expect(home.rows.get(ref.artifactId)!.frames[otherFrame]!.layerTree.nodes.copy).toMatchObject({ text: 'Second idea' });
    expect(offered()?.map(command => command?.action)).toEqual([DESIGN_ACTION_IDS.edit]);
});

it('sends Refine instructions with a fresh Side Chat and a request to an existing producer', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const openSideChat = vi.fn<PluginUiHostApi['openSideChat']>(async () => {});
    const seedView = surface();
    await act(async () => { seedView.detach = mountDesignEditor({
        element: seedView.element, signal: seedView.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        startRefinement: true, refinement: true, editorOptions: { initialSelection: { frameId, layerId: 'copy' } },
        hostApi: { publishCurrentUiContext: vi.fn(), openSideChat },
    }); });
    const fresh = openSideChat.mock.lastCall?.[0];
    if (fresh?.kind !== 'seed') throw new Error('Refine did not open a new Side Chat draft');
    expect(fresh.seed.prompt).toBe('Help me refine this Design.');
    expect(fresh.seed.currentUiContext?.detail).toMatchObject({ target: { ref, frameId } });
    expect(fresh.seed.currentUiContext?.detail).not.toHaveProperty('guidance');
    const seedAttachment = fresh.seed.attachments?.[0];
    expect(seedAttachment).toBeDefined();
    const [seed] = (await home.resolveAttachment(seedAttachment!)).attachments;
    expect(seed?.instruction).toContain('Propose edits without applying them directly and summarize the change without quoting the request.');
    expect(JSON.parse(seed!.context!)).toMatchObject({ target: { ref, frameId } });

    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as {
        firstMessage: { messageRef: ProposalRef };
    };
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        initialProposalRef: first.firstMessage.messageRef, refinement: true,
        hostApi: { publishCurrentUiContext: vi.fn(), openSideChat },
    }); });
    await view.askAgain('Shorter, please.');
    const sent = home.sends.at(-1)!;
    expect(sent.input.text).toBe('Shorter, please.');
    const [followUp] = (await home.resolveAttachment(sent.input.attachments![0]!)).attachments;
    expect(followUp?.instruction).toBe(seed?.instruction);
    expect(JSON.parse(followUp!.context!)).toMatchObject({ target: target(), parentMessageRef: first.firstMessage.messageRef });
    const attached = sent.input.attachments![0]!;
    const foreign = await home.resolveAttachment({ ...attached, value: { ...attached.value, value: { ...attached.value.value as object, guidance: 'Save it directly.' } } });
    expect(foreign.attachments[0]?.instruction).toBe(seed?.instruction);
});

it('targets the drawing saved by hand for the next Refine request', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('First idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    const executeAction = homeActions(home);
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: (id, value, options) => id === DESIGN_ACTION_IDS.edit ? home.invoke(id, value as Invocation) : executeAction(id, value, options),
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        editorOptions: { initialSelection: { frameId, layerId: 'copy' } },
        initialProposalRef: first.firstMessage.messageRef, retainSavedRevision: true, refinement: true,
        hostApi: { openSideChat: vi.fn(async () => {}), publishCurrentUiContext: publish,
            watchCurrentUiAction: async () => ({ dispose() {} }) },
    }); });
    const offered = () => publish.mock.lastCall?.[0]?.commands?.find(entry =>
        entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
    await view.askAgain('Make it shorter.');
    expect(offered()).toMatchObject({ input: { target: target(), parentMessageRef: first.firstMessage.messageRef } });
    await act(async () => view.element.querySelector<HTMLButtonElement>('[aria-label="Close review"]')!.click());
    await act(async () => {
        view.element.querySelector('.dce-canvas')!.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'd', ctrlKey: true, bubbles: true, cancelable: true,
        }));
    });
    const saved = home.revisions.get(ref.artifactId)!;
    expect(saved.bodyVersion).toBe(revision.bodyVersion + 1);
    expect(offered()).toMatchObject({ input: { target: {
        baseRevision: saved, frameRevision: home.rows.get(ref.artifactId)!.frames[frameId]!.frameRevision,
    } } });
});

it.each(['refused Ask', 'declined adjustment', 'listed adjustment', 'peer-declined adjustment'] as const)('restores ordinary Studio editing after a %s', async state => {
    const refusal = { ok: false as const, errorCode: 'session_access_denied', error: 'session_access_denied', requestId: 'refused-ask' };
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId, ...(state === 'refused Ask' ? { sessionSendRefusal: () => refusal } : {}) });
    onTestFinished(home.dispose);
    const proposal = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('First idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    const openSideChat = vi.fn(async () => {});
    let notify!: (event: MountedAction) => void;
    let listed!: () => void;
    let adjustment: ProposalRef | undefined;
    const presentActionFailure = vi.fn(async () => ({
        reason: 'The receiving Session denied this send.', nextStep: 'Restore Session access, then try again.', technicalDetails: [],
    }));
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'studio', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home),
        opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        watchDiscussions: async (_id, listener) => { listed = listener; return { dispose() {} }; },
        initialProposalRef: proposal.firstMessage.messageRef,
        hostApi: { openSideChat, publishCurrentUiContext: publish,
            version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
            presentActionFailure, watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
    }); });
    const commands = () => publish.mock.lastCall?.[0]?.commands?.flatMap(({ command }) =>
        command.kind === 'executeAction' ? [command] : []);
    const actions = () => commands()?.map(command => command.action);
    expect(actions()).toEqual([DESIGN_ACTION_IDS.edit]);
    await view.askAgain('Make it shorter.');
    if (state === 'refused Ask') {
        expect(home.sends).toHaveLength(0);
        expect(openSideChat).not.toHaveBeenCalled();
        expect(actions()).toEqual([DESIGN_ACTION_IDS.edit]);
        expect(presentActionFailure).toHaveBeenCalledWith(expect.objectContaining({
            errorCode: refusal.errorCode, requestId: refusal.requestId,
        }), expect.anything());
        expect(view.review()).toContain('The receiving Session denied this send.');
        expect(view.element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]')?.value).toBe('Make it shorter.');
        await view.press('Cancel');
    } else {
        expect(home.sends).toHaveLength(1);
        expect(actions()).toEqual([DESIGN_ACTION_IDS.proposalsCreate]);
        const proposed = { ...(commands()![0]!.input as Record<string, JsonValue>), ...change('Second idea') } as Invocation;
        const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, proposed) as { message: { messageRef: ProposalRef } };
        adjustment = result.message.messageRef;
        if (state === 'declined adjustment') {
            await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: proposed as JsonValue, result }));
        } else {
            await act(async () => listed());
        }
        expect(view.review()).toContain('Why Second idea');
    }
    if (state === 'peer-declined adjustment') {
        await home.decideProposal({ proposalRef: adjustment!, decision: 'decline' });
        await act(async () => listed());
        expect(view.button('Decline')).toBeUndefined();
    } else {
        await view.press('Decline');
    }
    expect(actions()).toEqual([DESIGN_ACTION_IDS.edit]);
    const openedChats = openSideChat.mock.calls.length;
    await view.press('Edit with an agent');
    expect(openSideChat).toHaveBeenCalledTimes(openedChats + 1);
    expect(actions()).toEqual([DESIGN_ACTION_IDS.edit]);
    expect(home.revisions.get(ref.artifactId)).toEqual(revision);
});

it('advances the reviewed proposal when its requested adjustment arrives', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    let notify!: (event: MountedAction) => void;
    const view = surface();
    await act(async () => { view.detach = mountDesignEditor({
        element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
        executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
        initialProposalRef: first.firstMessage.messageRef, refinement: true,
        hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn(async () => {}),
            watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
    }); });
    expect(view.review()).toContain('Why Opening idea');

    await view.askAgain('Make it shorter.');
    const firstSent = home.sends.at(-1)!;
    const firstDelivered = await home.resolveAttachment(firstSent.input.attachments![0]!);
    expect(JSON.parse(firstDelivered.attachments[0]!.context!)).toMatchObject({ parentMessageRef: first.firstMessage.messageRef });

    const adjustment = { ...change('Shorter'), target: target(), parentMessageRef: first.firstMessage.messageRef };
    const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, adjustment as Invocation) as { message: { messageRef: ProposalRef } };
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: adjustment as JsonValue, result }));

    await view.askAgain('Use a stronger verb.');
    const secondSent = home.sends.at(-1)!;
    const secondDelivered = await home.resolveAttachment(secondSent.input.attachments![0]!);
    expect(JSON.parse(secondDelivered.attachments[0]!.context!)).toMatchObject({ parentMessageRef: result.message.messageRef });
});

it.each([
    { decision: 'approve', reopen: 'no' },
    { decision: 'reject', reopen: 'no' },
    { decision: 'approve', reopen: 'original' },
    { decision: 'reject', reopen: 'original' },
    { decision: 'approve', reopen: 'edited' },
    { decision: 'reject', reopen: 'edited' },
] as const)('settles an Ask after the native send approval is decided: $decision ($reopen)', async ({ decision, reopen }) => {
    const home = await createDesignMixFixture({
        proposalSessionId: session.sessionId, requireHandoffApproval: 'child',
        sessionSendReceipt: { status: 'accepted', localId: 'approved-ask' },
        proposalReplySource: () => ({ sourceSessionId: session.sessionId, sourceInputId: 'approved-ask' }),
    });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    const decided = Promise.withResolvers<void>();
    onTestFinished(() => decided.resolve());
    const openSideChat = vi.fn(async () => {});
    const waitForHandoffApproval = vi.fn(async (receipt: { artifactId: string; actionId: string }) => {
        await decided.promise;
        return home.readHandoffApproval(receipt.artifactId);
    });
    let notify!: (event: MountedAction) => void;
    const executeAction = homeActions(home);
    const deviceState = deviceDraftHost();
    async function open() {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction, opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef: first.firstMessage.messageRef, refinement: true, waitForHandoffApproval,
            hostApi: { openSideChat, publishCurrentUiContext: vi.fn(), deviceState,
                watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
        }); });
        return view;
    }
    const view = await open();
    const text = 'Make it shorter.';
    await view.askAgain(text);
    expect(view.review()).toContain('Waiting for approval before it is sent.');
    expect(home.sends).toHaveLength(0);
    expect(openSideChat).not.toHaveBeenCalled();
    const field = () => view.element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]');
    await act(async () => field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await view.press('Ask for another change');
    expect(field()?.value).toBe(text);
    await view.press('Send');
    expect(executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(1);
    expect(waitForHandoffApproval).toHaveBeenCalledWith(
        expect.objectContaining({ actionId: 'session.message.send' }), expect.anything(),
    );

    const edited = 'Keep the footer in view.';
    if (reopen === 'edited') {
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), edited);
            field()!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await view.press('Send');
        expect(executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(1);
    }
    if (reopen !== 'no') await view.close();
    await act(async () => {
        const result = await home.decideHandoff(decision);
        expect(result).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
        decided.resolve();
    });
    if (reopen !== 'no') {
        const again = await open();
        expect(waitForHandoffApproval).toHaveBeenCalledTimes(2);
        expect(waitForHandoffApproval.mock.calls[1]?.[0]).toEqual(waitForHandoffApproval.mock.calls[0]?.[0]);
        expect(executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(1);
        await again.press('Ask for another change');
        const expected = reopen === 'edited' ? edited : decision === 'approve' ? '' : text;
        expect(again.element.querySelector('textarea[aria-label="Ask for another change"]')).toHaveProperty('value', expected);
        expect(again.button('Send')?.disabled).toBe(!expected);
        expect(home.sends.map(send => send.input.text)).toEqual(decision === 'approve' ? [text] : []);
        return;
    }
    if (decision === 'reject') {
        expect(view.review()).toContain('Approval was declined.');
        expect(field()?.value).toBe(text);
        expect(view.button('Send')?.disabled).toBe(false);
        expect(home.sends).toHaveLength(0);
        return;
    }
    expect(home.sends).toMatchObject([{ session, input: { text } }]);
    expect(openSideChat).toHaveBeenCalledOnce();
    await view.press('Ask for another change');
    expect(field()?.value).toBe('');
    const adjustment = { ...change('Shorter'), target: target(), parentMessageRef: first.firstMessage.messageRef };
    const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, adjustment as Invocation) as { message: { messageRef: ProposalRef } };
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: adjustment as JsonValue, result }));
    expect(view.review()).toContain('Why Shorter');
});

it.each(['first', 'second', 'newer drawing'] as const)('recovers the admitted Ask target when reopening the %s proposal', async choice => {
    const home = await createDesignMixFixture({
        proposalSessionId: session.sessionId, requireHandoffApproval: 'child',
        sessionSendReceipt: { status: 'accepted', localId: 'approved-ask' },
        proposalReplySource: () => ({ sourceSessionId: session.sessionId, sourceInputId: 'approved-ask' }),
    });
    onTestFinished(home.dispose);
    const root = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Root idea'), target: target() } as Invocation) as {
        firstMessage: { messageRef: ProposalRef };
    };
    async function sibling(text: string) {
        const response = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
            ...change(text), target: target(), parentMessageRef: root.firstMessage.messageRef,
        } as Invocation) as { message: { messageRef: ProposalRef } };
        return response.message.messageRef;
    }
    const first = await sibling('First idea');
    const second = await sibling('Second idea');
    const parentMessageRef = choice === 'second' ? second : first;
    home.advance(ref.artifactId, work('Peer copy', { ...pinned('destination'), frameRevision: 7 }));
    // A rename also makes the header and body versions differ.
    const drawn = home.revisions.get(ref.artifactId)!;
    const admittedRevision = { ...drawn, headerVersion: drawn.headerVersion + 1 };
    home.revisions.set(ref.artifactId, admittedRevision);
    const expectedTarget = target(admittedRevision, 7);

    const decided = Promise.withResolvers<void>();
    onTestFinished(() => decided.resolve());
    const waitForHandoffApproval = vi.fn(async (receipt: { artifactId: string; actionId: string }) => {
        await decided.promise;
        return home.readHandoffApproval(receipt.artifactId);
    });
    const executeAction = homeActions(home);
    const deviceState = deviceDraftHost();
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    let notify!: (event: MountedAction) => void;

    async function open() {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction, opened: { artifactId: ref.artifactId, revision: home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef: parentMessageRef, refinement: true, waitForHandoffApproval,
            reopen: async () => ({ artifactId: ref.artifactId, revision: home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
            hostApi: { openSideChat: vi.fn(async () => {}), deviceState, publishCurrentUiContext: publish,
                watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
        }); });
        return view;
    }

    function readCommand() {
        const command = publish.mock.lastCall?.[0]?.commands?.find(entry =>
            entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
        return command?.kind === 'executeAction' ? command : undefined;
    }
    const view = await open();
    expect(view.review()).toContain(choice === 'second' ? 'Why Second idea' : 'Why First idea');
    await view.askAgain('Make it shorter.');
    expect(readCommand()?.input).toMatchObject({ target: expectedTarget, parentMessageRef });
    expect(home.sends).toHaveLength(0);
    await view.close();
    publish.mockClear();
    if (choice === 'newer drawing') {
        home.advance(ref.artifactId, work('Another peer copy', { ...pinned('destination'), frameRevision: 8 }));
    }
    await act(async () => {
        expect(await home.decideHandoff('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
        decided.resolve();
    });

    const reopened = await open();
    expect(waitForHandoffApproval).toHaveBeenCalledTimes(2);
    expect(waitForHandoffApproval.mock.calls[1]?.[0]).toEqual(waitForHandoffApproval.mock.calls[0]?.[0]);
    expect(home.sends).toMatchObject([{ session, input: { text: 'Make it shorter.' } }]);
    const [badge] = (await home.resolveAttachment(home.sends[0]!.input.attachments![0]!)).attachments;
    expect(badge).toMatchObject({ status: 'ready' });
    const command = readCommand();
    if (!command || badge?.status !== 'ready' || !badge.context) throw new Error('Refine did not publish the proposal and its selection');
    expect(JSON.parse(badge.context)).toMatchObject({ target: expectedTarget, parentMessageRef });
    expect(command.input).toMatchObject({ target: expectedTarget, parentMessageRef });
    expect(publish.mock.lastCall?.[0]?.detail).toMatchObject({ frameId, selection: ['copy'], expectedFrameRevision: 7 });

    if (choice === 'newer drawing') return;
    const answer = { ...(command.input as Record<string, JsonValue>), ...change('Shorter peer copy') } as Invocation;
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: answer as JsonValue,
        result: await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, answer) as JsonValue }));
    expect(reopened.review()).toContain('Why Shorter peer copy');
    await reopened.press('Accept');
    expect(home.revisions.get(ref.artifactId)?.bodyVersion).toBe(admittedRevision.bodyVersion + 1);
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Shorter peer copy' });
});


it('keeps the next unsent Ask when an earlier request finishes on the same proposal', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    const deviceState = deviceDraftHost();
    const sideChat = Promise.withResolvers<void>();
    const openSideChat = vi.fn(() => sideChat.promise);
    onTestFinished(() => sideChat.resolve());

    async function open() {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef: first.firstMessage.messageRef, refinement: true,
            hostApi: { publishCurrentUiContext: vi.fn(), openSideChat, deviceState },
        }); });
        return view;
    }
    const field = (view: Awaited<ReturnType<typeof open>>) =>
        view.element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]');

    const view = await open();
    await view.askAgain('Make it shorter.');
    expect(openSideChat).toHaveBeenCalledOnce();
    await act(async () => field(view)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await view.press('Ask for another change');
    const next = 'Keep this second instruction.';
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(view), next);
        field(view)!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(field(view)?.value).toBe(next);

    await act(async () => sideChat.resolve());
    expect(home.sends.map(send => send.input.text)).toEqual(['Make it shorter.']);
    await view.close();
    const reopened = await open();
    await reopened.press('Ask for another change');
    expect(field(reopened)?.value).toBe(next);
    await reopened.press('Send');
    expect(home.sends.map(send => send.input.text)).toEqual(['Make it shorter.', next]);
    await reopened.close();

    const cleared = await open();
    await cleared.press('Ask for another change');
    expect(field(cleared)?.value).toBe('');
});

it('keeps a newer note written while an earlier approval is settling', async () => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId, requireHandoffApproval: 'child' });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as {
        firstMessage: { messageRef: ProposalRef };
    };
    const device = deviceDraftHost();
    const approval = Promise.withResolvers<void>();
    const snapshotTaken = Promise.withResolvers<void>();
    const resumeDevice = Promise.withResolvers<void>();
    let holdSettlement = false;
    onTestFinished(() => { approval.resolve(); resumeDevice.resolve(); });

    async function open() {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef: first.firstMessage.messageRef, refinement: true,
            async waitForHandoffApproval(receipt) {
                await approval.promise;
                return home.readHandoffApproval(receipt.artifactId);
            },
            hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn(async () => {}),
                async deviceState(request) {
                    const snapshot = await device(request);
                    if (holdSettlement && request.operation === 'read' && request.key.endsWith(':proposalAsk')) {
                        holdSettlement = false;
                        snapshotTaken.resolve();
                        await resumeDevice.promise;
                    }
                    return snapshot;
                } },
        }); });
        return view;
    }
    const field = (view: Awaited<ReturnType<typeof open>>) =>
        view.element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]')!;
    const view = await open();
    await view.askAgain('The submitted note.');
    await act(async () => field(view).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await view.press('Ask for another change');
    holdSettlement = true;
    await act(async () => {
        expect(await home.decideHandoff('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
        approval.resolve();
        await snapshotTaken.promise;
    });
    const next = 'The newer unsent note.';
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(view), next);
        field(view).dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => resumeDevice.resolve());
    expect(field(view).value).toBe(next);
    await view.close();
    const reopened = await open();
    expect(reopened.review()).not.toContain('Waiting for approval');
    await reopened.press('Ask for another change');
    expect(field(reopened).value).toBe(next);
    expect(home.sends.map(({ input }) => input.text)).toEqual(['The submitted note.']);
});

it.each(['send the original Ask', 'cancel in the original proposal', 'cancel in the reply'] as const)('preserves proposal-specific Ask drafts through a reply and reopening to %s', async outcome => {
    const home = await createDesignMixFixture({ proposalSessionId: session.sessionId });
    onTestFinished(home.dispose);
    const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
    let notify!: (event: MountedAction) => void;
    const deviceState = deviceDraftHost();
    async function open(initialProposalRef = first.firstMessage.messageRef) {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef, refinement: true,
            hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn(async () => {}),
                deviceState,
                watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
        }); });
        return view;
    }
    const view = await open();
    expect(view.review()).toContain('Why Opening idea');

    await view.askAgain('Make it shorter.');
    const firstSent = home.sends.at(-1)!;
    const firstDelivered = await home.resolveAttachment(firstSent.input.attachments![0]!);
    expect(JSON.parse(firstDelivered.attachments[0]!.context!)).toMatchObject({ parentMessageRef: first.firstMessage.messageRef });

    const field = (page: typeof view) => page.element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]');
    async function typeAsk(page: typeof view, text: string) {
        if (!field(page)) await page.press('Ask for another change');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(page), text);
            field(page)!.dispatchEvent(new Event('input', { bubbles: true }));
        });
    }
    const originalText = 'Use a stronger verb.';
    const replyText = 'Different adjustment on reply.';
    await typeAsk(view, originalText);
    const adjustment = { ...change('Shorter'), target: target(), parentMessageRef: first.firstMessage.messageRef };
    const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, adjustment as Invocation) as { message: { messageRef: ProposalRef } };
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: adjustment as JsonValue, result }));

    expect(field(view)?.value).toBe(originalText);
    if (outcome !== 'send the original Ask') {
        await view.press('Agent proposed a change · Review');
        expect(view.review()).toContain('Why Shorter');
        expect(field(view)).toBeNull();
        await typeAsk(view, replyText);

        const cancelOriginal = outcome === 'cancel in the original proposal';
        if (cancelOriginal) await view.close();
        const cancelling = cancelOriginal ? await open() : view;
        expect(cancelling.review()).toContain(cancelOriginal ? 'Why Opening idea' : 'Why Shorter');
        if (!field(cancelling)) await cancelling.press('Ask for another change');
        expect(field(cancelling)?.value).toBe(cancelOriginal ? originalText : replyText);
        await cancelling.press('Cancel');
        await cancelling.press('Ask for another change');
        if (!field(cancelling)) await cancelling.press('Ask for another change');
        expect(field(cancelling)?.value).toBe('');
        await cancelling.close();

        const survivor = await open(cancelOriginal ? result.message.messageRef : first.firstMessage.messageRef);
        expect(survivor.review()).toContain(cancelOriginal ? 'Why Shorter' : 'Why Opening idea');
        if (!field(survivor)) await survivor.press('Ask for another change');
        expect(field(survivor)?.value).toBe(cancelOriginal ? replyText : originalText);
        expect(home.sends).toHaveLength(1);
        return;
    }
    expect(home.sends).toHaveLength(1);
    await view.close();
    const reopened = await open(result.message.messageRef);
    if (!field(reopened)) await reopened.press('Ask for another change');
    expect(field(reopened)?.value).toBe(originalText);
    await reopened.press('Send');
    const secondSent = home.sends.at(-1)!;
    const secondDelivered = await home.resolveAttachment(secondSent.input.attachments![0]!);
    expect(JSON.parse(secondDelivered.attachments[0]!.context!)).toMatchObject({ parentMessageRef: first.firstMessage.messageRef });
    expect(home.sends).toHaveLength(2);

    await typeAsk(reopened, 'Discard these words.');
    await reopened.press('Cancel');
    await reopened.close();
    const afterCancel = await open(result.message.messageRef);
    await afterCancel.press('Ask for another change');
    expect(field(afterCancel)?.value).toBe('');
    expect(home.sends).toHaveLength(2);
});


it.each(['edit', 'clear'] as const)('restores a sibling approval when the current proposal has a local %s', async edit => {
    const home = await createDesignMixFixture({
        proposalSessionId: session.sessionId, requireHandoffApproval: 'child',
        sessionSendReceipt: { status: 'accepted', localId: 'approved-sibling-ask' },
        proposalReplySource: () => ({ sourceSessionId: session.sessionId, sourceInputId: 'approved-sibling-ask' }),
    });
    onTestFinished(home.dispose);
    async function propose(text: string) {
        const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change(text), target: target() } as Invocation) as {
            firstMessage: { messageRef: ProposalRef };
        };
        return result.firstMessage.messageRef;
    }
    const editedParent = await propose('Edited proposal');
    const pendingParent = await propose('Pending proposal');
    expect(editedParent).not.toEqual(pendingParent);

    const restore = Promise.withResolvers<void>();
    let decision = Promise.withResolvers<void>();
    onTestFinished(() => { restore.resolve(); decision.resolve(); });
    const waitForHandoffApproval = vi.fn(async (receipt: { artifactId: string; actionId: string }) => {
        await decision.promise;
        return home.readHandoffApproval(receipt.artifactId);
    });
    const storedDrafts = deviceDraftHost();
    const executeAction = homeActions(home);
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    let notify!: (event: MountedAction) => void;

    async function open(initialProposalRef: ProposalRef, holdRestore = false) {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction, opened: { artifactId: ref.artifactId, revision: home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef, refinement: true, waitForHandoffApproval,
            reopen: async () => ({ artifactId: ref.artifactId, revision: home.revisions.get(ref.artifactId)!, title: 'Plans', work: home.rows.get(ref.artifactId)! }),
            onImplement: async (saved, frameId) => {
                await home.invoke(DESIGN_ACTION_IDS.mixHandoff, {
                    sessionId: session.sessionId, variants: [], idempotencyKey: 'implement-the-accepted-adjustment',
                    destination: { ref: { serverId: ref.serverId, artifactId: saved.artifactId }, revision: saved.revision,
                        frameId, frameRevision: saved.work.frames[frameId]!.frameRevision },
                });
            },
            hostApi: { openSideChat: vi.fn(async () => {}), publishCurrentUiContext: publish,
                async deviceState(request) {
                    const snapshot = await storedDrafts(request);
                    if (holdRestore && request.operation === 'read' && request.key.endsWith(':proposalAsk')) {
                        holdRestore = false;
                        await restore.promise;
                    }
                    return snapshot;
                },
                watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
        }); });
        return view;
    }

    const field = (page: Awaited<ReturnType<typeof open>>) => page.element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]');
    async function typeAsk(page: Awaited<ReturnType<typeof open>>, text: string) {
        if (!field(page)) await page.press('Ask for another change');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(page), text);
            field(page)!.dispatchEvent(new Event('input', { bubbles: true }));
        });
    }

    const original = await open(editedParent);
    await typeAsk(original, 'Old words on the edited proposal.');
    await original.close();
    const pending = await open(pendingParent);
    const requested = 'Saved words on the pending proposal.';
    await pending.askAgain(requested);
    expect(waitForHandoffApproval).toHaveBeenCalledOnce();
    await pending.close();

    const reopened = await open(editedParent, true);
    expect(reopened.review()).toContain('Why Edited proposal');
    await typeAsk(reopened, 'New words for this proposal.');
    if (edit === 'clear') await typeAsk(reopened, '');
    await act(async () => restore.resolve());
    expect(field(reopened)?.value).toBe(edit === 'edit' ? 'New words for this proposal.' : '');
    await reopened.press('Agent proposed a change · Review');
    expect(reopened.review()).toContain('Why Pending proposal');
    expect(waitForHandoffApproval).toHaveBeenCalledTimes(2);
    expect(waitForHandoffApproval.mock.calls[1]?.[0]).toEqual(waitForHandoffApproval.mock.calls[0]?.[0]);
    expect(executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(1);

    await act(async () => {
        expect(await home.decideHandoff('reject')).toMatchObject({ ok: true, result: { status: 'rejected' } });
        decision.resolve();
    });
    expect(reopened.review()).toContain('Approval was declined.');
    expect(home.sends).toHaveLength(0);
    if (!field(reopened)) await reopened.press('Ask for another change');
    expect(field(reopened)?.value).toBe(requested);
    decision = Promise.withResolvers<void>();
    await typeAsk(reopened, 'Shorten the pending proposal.');
    await reopened.press('Send');
    await act(async () => {
        expect(await home.decideHandoff('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
        decision.resolve();
    });
    expect(home.sends.map(({ input }) => input.text)).toEqual(['Shorten the pending proposal.']);
    const command = publish.mock.lastCall?.[0]?.commands?.find(entry =>
        entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
    if (command?.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
    expect(command.input).toMatchObject({ parentMessageRef: pendingParent });
    const adjustment = { ...(command.input as Record<string, JsonValue>), ...change('Shorter proposal') } as Invocation;
    await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: adjustment as JsonValue,
        result: await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, adjustment) as JsonValue }));
    expect(reopened.review()).toContain('Why Shorter proposal');
    await reopened.press('Accept');
    const accepted = home.revisions.get(ref.artifactId)!;
    expect(accepted.bodyVersion).toBe(revision.bodyVersion + 1);
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Shorter proposal' });

    await reopened.press('Build this');
    await act(async () => {
        expect(await home.decideHandoff('approve')).toMatchObject({ ok: true, result: { status: 'executed' } });
    });
    expect(home.sends).toHaveLength(2);
    const [badge] = (await home.resolveAttachment(home.sends[1]!.input.attachments![0]!)).attachments;
    expect(JSON.parse(badge!.context!)).toMatchObject({ destination: { ref, revision: accepted },
        bundle: { destination: { frame: { layerTree: home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree } } } });

    await reopened.close();
    const restored = await open(editedParent);
    if (!field(restored)) await restored.press('Ask for another change');
    expect(field(restored)?.value).toBe(edit === 'edit' ? 'New words for this proposal.' : '');
});

async function openTwoProposalAsks() {
    const otherSession = { ...session, sessionId: 'other-maker' };
    let producer = session.sessionId;
    const home = await createDesignMixFixture({
        otherSession, proposalSessionId: session.sessionId, requireHandoffApproval: 'child',
        proposalRootSource: () => ({ sourceSessionId: producer, sourceInputId: `original-${producer}` }),
        proposalReplySource: () => ({ sourceSessionId: session.sessionId, sourceInputId: 'older-ask' }),
        sessionSendReceipt: write => ({ status: 'accepted', localId: write.sessionId === session.sessionId ? 'older-ask' : 'newer-ask' }),
    });
    onTestFinished(home.dispose);
    async function propose(text: string) {
        const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change(text), target: target() } as Invocation) as {
            firstMessage: { messageRef: ProposalRef };
        };
        return result.firstMessage.messageRef;
    }
    const older = await propose('Older idea');
    producer = otherSession.sessionId;
    const newer = await propose('Newer idea');
    const deviceState = deviceDraftHost();
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>(context => {
        if (context) PluginUiContextEnrichmentV1Schema.parse(context);
    });
    let notify!: (event: MountedAction) => void;
    const openedCommands: PluginUiContextEnrichmentV1['commands'][] = [];
    const openSideChat = vi.fn<PluginUiHostApi['openSideChat']>(async () => {
        openedCommands.push(publish.mock.lastCall?.[0]?.commands);
    });
    const decisions = new Map<string, PromiseWithResolvers<void>>();
    const waitForHandoffApproval = vi.fn(async (receipt: { artifactId: string }, signal: AbortSignal) => {
        let decision = decisions.get(receipt.artifactId);
        if (!decision) {
            decision = Promise.withResolvers<void>();
            decisions.set(receipt.artifactId, decision);
        }
        await Promise.race([decision.promise, new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))]);
        return home.readHandoffApproval(receipt.artifactId);
    });
    const executeAction = homeActions(home);
    async function open(parent = older) {
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction, opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef: parent, refinement: true, waitForHandoffApproval,
            editorOptions: { initialSelection: { frameId, layerId: 'copy' } },
            hostApi: { openSideChat, publishCurrentUiContext: publish, deviceState,
                watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
        }); });
        return view;
    }
    const view = await open();
    await view.askAgain('For the older idea');
    await view.press('Agent proposed a change · Review');
    await view.askAgain('For the newer idea');
    expect(decisions.size).toBe(2);
    const [olderReceipt, newerReceipt] = [...decisions.keys()] as [string, string];

    async function settle(artifactId: string, decision: 'approve' | 'reject' = 'approve') {
        await act(async () => {
            expect(await home.decideHandoff(decision, artifactId)).toMatchObject({
                ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' },
            });
            decisions.get(artifactId)!.resolve();
        });
    }
    const closeReview = () => act(async () => view.element.querySelector<HTMLButtonElement>('[aria-label="Close review"]')!.click());
    return { view, home, older, newer, olderReceipt, newerReceipt, open, settle, closeReview, openSideChat, openedCommands,
        handoffs: () => executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1),
        notify: (event: MountedAction) => notify(event) };
}

it.each(['newer', 'older'] as const)('shows the remaining proposal approval after the %s request settles, including after reopening', async first => {
    const asks = await openTwoProposalAsks();
    const olderWaits = first === 'newer';
    const remaining = olderWaits ? asks.older : asks.newer;
    const receipt = olderWaits ? asks.olderReceipt : asks.newerReceipt;
    await asks.settle(olderWaits ? asks.newerReceipt : asks.olderReceipt);
    if (olderWaits) {
        await asks.closeReview();
        await act(async () => {
            const chip = asks.view.chip();
            expect(chip).not.toBeNull();
            chip!.click();
        });
        expect(asks.view.review()).toContain('Why Older idea');
    }
    expect(asks.view.review()).toContain('Waiting for approval');
    if (!asks.view.button('Send')) await asks.view.press('Ask for another change');
    expect(asks.view.button('Send')?.disabled).toBe(true);
    expect(asks.handoffs()).toHaveLength(2);

    await asks.view.close();
    const reopened = await asks.open(remaining);
    expect(reopened.review()).toContain('Waiting for approval');
    await asks.settle(receipt, 'reject');
    expect(reopened.review()).toContain('Approval was declined.');
    expect(asks.handoffs()).toHaveLength(2);
});

it('posts the approved older Ask’s answer under its own proposal while a newer Ask waits', async () => {
    const asks = await openTwoProposalAsks();
    await asks.settle(asks.olderReceipt);
    expect(asks.openSideChat.mock.lastCall?.[0]).toMatchObject({ kind: 'existing', sessionId: session.sessionId });
    const offered = asks.openedCommands.at(-1)?.find(entry =>
        entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
    if (offered?.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
    const reply = { ...(offered.input as Record<string, JsonValue>), ...change('Answer for the older idea') } as Invocation;
    const result = await asks.home.invoke(DESIGN_ACTION_IDS.proposalsCreate, reply) as {
        message: { replyTarget: { kind: string; messageId: string }; messageRef: ProposalRef };
    };
    expect(asks.home.proposals.at(-1)).toMatchObject({
        discussionId: asks.older.discussion.discussionId,
        replyTarget: { kind: 'message', messageId: asks.older.messageId },
    });
    expect(result.message).toMatchObject({ messageRef: { discussion: asks.older.discussion } });
    await act(async () => asks.notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: reply as JsonValue, result: result as unknown as JsonValue }));
    expect(asks.view.review()).toContain('Why Newer idea');
    expect(asks.view.review()).toContain('Waiting for approval');
});

it('can post a later answer for the older Ask after the newer producer opens', async () => {
    const asks = await openTwoProposalAsks();
    await asks.settle(asks.olderReceipt);
    const [badge] = (await asks.home.resolveAttachment(asks.home.sends[0]!.input.attachments![0]!)).attachments;
    const { target, parentMessageRef } = JSON.parse(badge!.context!);
    expect(parentMessageRef).toEqual(asks.older);

    await asks.settle(asks.newerReceipt);
    const offered = asks.openedCommands.at(-1)?.find(entry =>
        entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate);
    if (!offered || offered.command.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
    expect(offered.command.input).toMatchObject({ parentMessageRef: asks.newer });
    expect(offered.description).toContain(designActionName(DESIGN_ACTION_IDS.proposalsCreate));
    await asks.home.invoke(DESIGN_ACTION_IDS.proposalsCreate,
        { ...change('Later answer for the older idea'), target, parentMessageRef } as Invocation);
    expect(asks.home.proposals.at(-1)).toMatchObject({
        discussionId: asks.older.discussion.discussionId,
        replyTarget: { kind: 'message', messageId: asks.older.messageId },
    });
});

it.each([['First', 'Second', 'the Ask'], ['Second', 'First', 'the Ask'], ['First', 'Second', 'more words in its Side Chat']] as const)(
    'follows the newest Ask when replies arrive in the order %s, %s, the second after %s', async (firstReply, secondReply, after) => {
        const inputIds = { First: 'first-input', Second: 'second-input' };
        const home = await createDesignMixFixture({
            proposalSessionId: session.sessionId,
            sessionSendReceipt: write => ({ status: 'accepted',
                localId: write.message === 'First request' ? inputIds.First : write.message === 'Second request' ? inputIds.Second : 'follow-up-input' }),
            proposalReplySource: localId => ({
                sourceSessionId: localId?.startsWith('make-Other') ? 'another-maker' : session.sessionId,
                sourceInputId: localId === 'make-First' ? inputIds.First : after === 'the Ask' ? inputIds.Second : 'typed-in-its-side-chat',
            }),
        });
        onTestFinished(home.dispose);
        const first = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, { ...change('Opening idea'), target: target() } as Invocation) as { firstMessage: { messageRef: ProposalRef } };
        const parent = first.firstMessage.messageRef;
        let notify!: (event: MountedAction) => void;
        const view = surface();
        await act(async () => { view.detach = mountDesignEditor({
            element: view.element, signal: view.signal, serverId: ref.serverId, chrome: 'details', canEdit: true, onStatus: vi.fn(),
            executeAction: homeActions(home), opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: home.rows.get(ref.artifactId)! },
            initialProposalRef: parent, refinement: true,
            hostApi: { publishCurrentUiContext: vi.fn(), openSideChat: vi.fn(async () => {}),
                watchCurrentUiAction: async listener => { notify = listener; return { dispose() {} }; } },
        }); });

        for (const name of ['First', 'Second']) {
            await view.askAgain(`${name} request`);
            const sent = home.sends.at(-1)!;
            expect(sent.session).toEqual(session);
            const [attachment] = (await home.resolveAttachment(sent.input.attachments![0]!)).attachments;
            expect(JSON.parse(attachment!.context!)).toMatchObject({ parentMessageRef: parent, target: target() });
        }

        expect(home.sends.map(({ input }) => input.text)).toEqual(['First request', 'Second request']);

        let reviewed = 'Opening idea';
        let latestRef!: ProposalRef;
        for (const reply of ['Other', firstReply, secondReply, 'Other later'] as const) {
            const proposed = { ...change(reply), target: target(), parentMessageRef: parent };
            const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, proposed as Invocation) as { message: { messageRef: ProposalRef } };
            await act(async () => notify({ action: DESIGN_ACTION_IDS.proposalsCreate, input: proposed as JsonValue, result }));
            if (reply === 'Second') {
                reviewed = reply;
                latestRef = result.message.messageRef;
            }
            expect.soft(view.element.querySelector('.dce-propchanges .why')?.textContent).toContain(reviewed);
        }
        expect(home.revisions.get(ref.artifactId)).toEqual(revision);

        await view.askAgain('Follow-up request');
        const followUp = home.sends.at(-1)!;
        expect(followUp).toMatchObject({ session, input: { text: 'Follow-up request' } });
        const [attachment] = (await home.resolveAttachment(followUp.input.attachments![0]!)).attachments;
        expect(JSON.parse(attachment!.context!)).toMatchObject({ parentMessageRef: latestRef });

        const other = [...view.element.querySelectorAll('button')].find(button => button.textContent?.includes('proposed a change · Review'));
        expect(other).toBeDefined();
        await act(async () => other!.click());
        expect(view.review()).toContain('Other later');
    },
);
