// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { formatWorkflowDefinitionRefV1, parseWorkflowLiteralEngineSelectionV1 } from '@happier-dev/plugin-sdk/automations';
import { CanvasEditDecisionInputV1Schema, WORKFLOW_RUN_GET_ACTION_ID_V1, WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import type { JsonValue } from '@happier-dev/plugin-sdk';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DesignProposalCreateResultSchema } from '../actions/designProposalContracts.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_PANEL_WORKFLOW, designPanelPublication } from '../workflows/designPanel.js';
import type { DesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';
import { DESIGN_PANEL_IMPROVE_DRAFT_ID, DESIGN_PANEL_IMPROVE_JUDGE_ID, DESIGN_PANEL_IMPROVE_LOOP_ID, DESIGN_PANEL_IMPROVE_SEED_ID, DESIGN_PANEL_KEEP_BEST_ID, DESIGN_PANEL_PREPARE_DRAFT_ID } from '../workflows/designPanelResults.js';
import { resolveConfiguredWidgetInputs } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { designDisplayedRevision } from './designDisplayedRevision.js';
import { designPanelEngineList } from './designImproveResults.js';
import { DESIGN_PANEL_CARD_ID, designPlacements } from './designPage.js';
import { mountDesignPanelWidget, type DesignPanelCandidateSelection } from './mountDesignPanelWidget.js';
import type { DesignArtifactEditorOpened } from './mountDesignEditor.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const disposers: (() => void)[] = [];
afterEach(() => act(async () => { for (const dispose of disposers.splice(0)) dispose(); }));

const runId = '7d1c6f0e-5f6b-4f43-9a51-2b7f3d8a9c11';
const session = { serverId: 'home', sessionId: 'target-session' };
const at = '2026-12-17T10:00:00Z';
const placement = designPlacements.find(entry => entry.id === DESIGN_PANEL_CARD_ID);
if (placement?.container !== 'widget') throw new Error('Expected the Design Panel widget placement');
const widget = resolveConfiguredWidgetInputs({
    instance: designPanelPublication(runId, session).source.instance,
    descriptor: { inputs: placement.inputs, inputSchema: placement.inputSchema }, providedContext: {}, viewerValues: {},
});
if (widget.status !== 'ready') throw new Error('Expected configured Design Panel launch input');

const CODEX = 'agent:happier.agent.codex/codex';
const CLAUDE = 'agent:happier.agent.claude/claude';

/** A finished Keep improving run, as `workflow.run.get` returns it. */
function finishedRun(improve: Record<string, unknown>, engineLabels?: { improve: string; judge: string }, state: 'succeeded' | 'interrupted' | 'cancelled' = 'succeeded', visitorTest?: DesignPanelVisitorTest) {
    return WorkflowRunGetResultV1Schema.parse({
        run: {
            id: runId, sourceArtifactId: null, ownerAccountId: 'account-a', visibleTeamId: null,
            origin: { kind: 'direct', originSessionId: session.sessionId }, state, revision: 2, machineId: 'machine-a',
            workflowCustodyState: 'settled', originDeliveryAckRevision: null,
            availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: false, disabledReasons: [] },
            attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null,
            createdAt: at, updatedAt: at, finishedAt: state === 'interrupted' ? null : at,
        },
        callerAccess: { canEdit: true },
        definition: DESIGN_PANEL_WORKFLOW.definition, authoredDefinition: DESIGN_PANEL_WORKFLOW.definition,
        acceptedContext: {
            startedBy: 'user',
            source: { kind: 'catalog', ref: formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id } }), version: '0.0.0' },
            inputs: { improve, rounds: improve.rounds, brief: 'Make Team the obvious choice',
                engines: [parseWorkflowLiteralEngineSelectionV1(CODEX).data], judgeEngine: parseWorkflowLiteralEngineSelectionV1(CLAUDE).data,
                ...(engineLabels ? { engineLabels } : {}), ...(visitorTest ? { visitorTest } : {}) }, machineId: 'machine-a', executionTarget: { kind: 'session' },
            materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', originSessionId: session.sessionId },
        },
        checkpoint: null,
    });
}

/** The retained rows of one round, in the shape the Workflow Invocation List carries them. */
function roundRows(round: number, rows: readonly Readonly<{ blockId: string; result: unknown }>[]) {
    return rows.map(({ blockId, result }, at) => {
        const id = `round-${round}-${at}`;
        return {
            index: { id, runId, sequence: String(round * 10 + at), parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '1',
                lifecycle: 'completed', createdAt: at === 0 ? '2026-12-17T10:01:00Z' : '2026-12-17T10:02:00Z', updatedAt: '2026-12-17T10:02:00Z' },
            parentRevision: 1,
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: id,
                invocationPath: { blockId, scope: [{ kind: 'iteration', blockId: DESIGN_PANEL_IMPROVE_LOOP_ID, index: round - 1 }] }, result },
        };
    });
}

/** One round the review rejected: its draft, and the review that kept the design as drawn. */
function rejectedRound(round: number, headline: string, scene: unknown, revision: unknown, last: boolean, draft = work(headline, pinned('destination'))) {
    return roundRows(round, [
        { blockId: DESIGN_PANEL_PREPARE_DRAFT_ID, result: { draft } },
        { blockId: DESIGN_PANEL_KEEP_BEST_ID, result: {
            decision: last ? 'done' : 'continue', better: false, reason: 'The first version still reads more clearly.', basis: 'rendered',
            notes: [{ text: 'The new headline wraps to three lines.', anchor: { frameId, nodeId: 'card' } }],
            best: { revision, scene },
        } },
    ]);
}

/** A photo the Work carries as an asset, and a Work that draws it under its headline. */
const photo = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
function withPhoto(design: ReturnType<typeof work>) {
    const frame = design.frames[frameId]!;
    return DesignWorkV1Schema.parse({ ...design, assets: [photo.assetId], frames: { [frameId]: { ...frame, layerTree: {
        roots: frame.layerTree.roots, nodes: { ...frame.layerTree.nodes,
            card: { ...frame.layerTree.nodes.card!, children: ['copy', 'photo'] },
            photo: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Team' }, styles: {}, assetId: photo.assetId } },
    } } } });
}
/** The image sources the card's previews drew, read inside each preview's shadow root. */
const drawnImages = (element: HTMLElement) => [...element.querySelectorAll('*')]
    .flatMap(node => node.shadowRoot ? [...node.shadowRoot.querySelectorAll('img')].map(img => img.getAttribute('src') ?? '') : []);

async function mountImprovement(listed: readonly Readonly<{ value: string; label: string }>[], options: Readonly<{
    home?: Awaited<ReturnType<typeof createDesignMixFixture>>;
    rounds?: number;
    themePreview?: true;
    admittedSaveRevision?: ReturnType<typeof pinned>['revision'];
    presentFailure?: (error: unknown) => Promise<string | undefined>;
    /** Round 1 is rejected with a photo on the as-drawn revision, which opens with its media and a Personal width; round 2 is saved as a later best. */
    laterBest?: boolean;
    engineLabels?: { improve: string; judge: string };
    displayedRound?: ReturnType<typeof designDisplayedRevision>;
    readDisplayedRevision?: Parameters<typeof mountDesignPanelWidget>[0]['readDisplayedRevision'];
    visitorTest?: DesignPanelVisitorTest;
    onBuildVersions?: Parameters<typeof mountDesignPanelWidget>[0]['onBuildVersions'];
    onRestoreTurn?: Parameters<typeof mountDesignPanelWidget>[0]['onRestoreTurn'];
    onShowDrawn?: Parameters<typeof mountDesignPanelWidget>[0]['onShowDrawn'];
    prepareMix?: Parameters<typeof mountDesignPanelWidget>[0]['prepareMix'];
    openedWorks?: Map<number, ReturnType<typeof work>>;
    onActivity?: Parameters<typeof mountDesignPanelWidget>[0]['onActivity'];
    waitForPreview?: (revision: ReturnType<typeof pinned>['revision']) => Promise<void> | undefined;
    /** Round 2 fails with this typed cause after round 1 is rejected. */
    failedRound?: Readonly<{ code: string; message?: string; judge?: true }>;
    /** The Run waits for attention instead of finishing. */
    interrupted?: boolean;
    pausedRound?: 'needs_attention' | 'outcome_uncertain';
    captureFailed?: boolean;
    capturePaused?: boolean;
    noteFailure?: boolean;
    notePaused?: boolean;
    /** The person stopped the Run. */
    cancelled?: boolean;
    /** The size and theme the Run had its pictures taken at. */
    reviewScene?: Readonly<{ viewportId: string; modeId: string }>;
}> = {}) {
    const home = options.home ?? await createDesignMixFixture({ targetSession: session });
    if (!options.home) onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    const improve = { ref, revision, frameId, rounds: 3 };
    const scene = home.rows.get(ref.artifactId)!;
    if (options.themePreview) scene.themeModes = [
        { id: 'light', name: 'Light', kind: 'light', tokens: {} },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: {} },
    ];
    const headlines = (options.captureFailed || options.capturePaused) ? [] : ['Team, the obvious choice', 'Team, plainly the better plan', 'Team, and why'].slice(0, options.laterBest ? 2 : options.rounds ?? 1);
    const later = { headerVersion: revision.headerVersion, bodyVersion: revision.bodyVersion + 2 };
    const asDrawn = withPhoto(scene);
    const media = decodeDesignPackageV1(encodeDesignPackageV1({ snapshot: JSON.stringify(asDrawn), assets: [photo], fontFaces: [] }));
    const breakpointProjection = { breakpoints: [1440, 390], personalBreakpoints: [768] };
    const rejected = async (round: number, headline: string, last: boolean) => {
        const draftWork = { ...work(headline, pinned('destination')), themeModes: scene.themeModes, viewports: [...scene.viewports] };
        const basisFrame = scene.frames[frameId]!;
        if (basisFrame.viewportId) draftWork.frames[frameId]!.viewportId = basisFrame.viewportId;
        const rows = rejectedRound(round, headline, scene, revision, last, draftWork);
        if (!options.admittedSaveRevision) return rows;
        const draft = work(headline, pinned('destination'));
        const value = await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
            source: improve, bestRef: ref, bestRevision: revision, saveRevision: options.admittedSaveRevision,
            draft, title: headline, decision: { consumedImageCount: 0, value: {
                decision: last ? 'done' : 'continue', better: false, reason: 'Keep the earlier drawing.', notes: [],
            } },
        });
        return [rows[0]!, ...roundRows(round, [{ blockId: DESIGN_PANEL_KEEP_BEST_ID, result: value }]).map(row => ({
            ...row, index: rows[1]!.index, progress: { ...row.progress, logicalInvocationRecordId: rows[1]!.index.id },
        }))];
    };
    const paused = options.pausedRound;
    const pendingRound = paused ? roundRows(2, [
        { blockId: DESIGN_PANEL_IMPROVE_DRAFT_ID, result: undefined },
        { blockId: paused === 'needs_attention' ? DESIGN_PANEL_IMPROVE_JUDGE_ID : DESIGN_PANEL_KEEP_BEST_ID, result: undefined },
    ]).map((row, at) => at === 0 ? row : {
        ...row, index: { ...row.index, lifecycle: paused },
        progress: { ...row.progress, reason: { code: paused, message: 'This step needs attention.' } },
    }) : [];
    const rows = WorkflowInvocationListResultV1Schema.parse({
        invocations: [], parentRevision: 1,
        invocationDetails: (options.captureFailed || options.capturePaused) ? roundRows(1, [{ blockId: 'captureBase', result: undefined }]).map(row => ({
            ...row, index: { ...row.index, lifecycle: options.capturePaused ? 'needs_attention' : 'failed' }, progress: { ...row.progress, invocationPath: { blockId: 'captureBase', scope: [] },
                reason: { code: 'browser_media_unavailable', message: 'The starting picture could not be taken.' } },
        })) : options.laterBest ? [
            ...(options.reviewScene ? roundRows(1, [{ blockId: DESIGN_PANEL_IMPROVE_SEED_ID, result: {
                renderTarget: options.reviewScene, breakpointProjection } }]).map(row => ({
                ...row, index: { ...row.index, id: 'seed', sequence: '1' },
                progress: { ...row.progress, logicalInvocationRecordId: 'seed', invocationPath: { blockId: DESIGN_PANEL_IMPROVE_SEED_ID, scope: [] } },
            })) : []),
            ...rejectedRound(1, headlines[0]!, asDrawn, revision, false, withPhoto(work(headlines[0]!, pinned('destination')))),
            ...roundRows(2, [{ blockId: DESIGN_PANEL_KEEP_BEST_ID, result: {
                decision: 'done', better: true, reason: 'The plan names read faster.', basis: 'rendered',
                notes: options.noteFailure ? [{ text: 'Keep the pricing terms together.', anchor: { frameId, nodeId: 'card' } }] : [],
                best: { revision: later, scene: work(headlines[1]!, pinned('destination')) },
            } }, ...((options.noteFailure || options.notePaused) ? [{ blockId: 'publishJudgeNote', result: undefined }] : [])]).map(row =>
                row.progress.invocationPath.blockId !== 'publishJudgeNote' ? row : {
                    ...row, index: { ...row.index, lifecycle: options.notePaused ? 'outcome_uncertain' : 'failed' }, progress: { ...row.progress,
                        invocationPath: { ...row.progress.invocationPath, scope: [...row.progress.invocationPath.scope,
                            { kind: 'iteration', blockId: 'publishRoundNotes', index: 0 }] },
                        reason: { code: 'design_content_unavailable', message: 'A review note could not be saved.' },
                    },
                }),
        ] : [
            ...(await Promise.all(headlines.map((headline, at) => rejected(at + 1, headline, !options.failedRound && !paused && at === headlines.length - 1)))).flat(),
            ...pendingRound,
            ...(options.failedRound ? roundRows(2, [{ blockId: options.failedRound.judge ? 'improveJudge' : DESIGN_PANEL_PREPARE_DRAFT_ID, result: undefined }]).map(row => ({
                ...row, index: { ...row.index, lifecycle: 'failed' }, progress: { ...row.progress,
                    reason: { code: options.failedRound!.code, ...(options.failedRound!.message ? { message: options.failedRound!.message } : {}) } } })) : []),
        ],
    });
    let publishInvocations: ((value: unknown) => void) | undefined;
    let modelReads = 0;
    const element = document.createElement('div');
    document.body.append(element);
    const lifetime = new AbortController();
    const onImplement = vi.fn<(candidate: DesignPanelCandidateSelection) => void>();
    const onRefine = vi.fn<(candidate: DesignPanelCandidateSelection) => void>();
    const onPreviewDraft = vi.fn<(opened: DesignArtifactEditorOpened, frameId: string) => void>();
    const saves: unknown[] = [];
    const starts: Record<string, unknown>[] = [];
    await act(async () => {
        const dispose = mountDesignPanelWidget({
            element, signal: lifetime.signal, session, launchInput: widget.input,
            async executeAction(id: string, value: JsonValue) {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return finishedRun(improve, options.engineLabels, options.cancelled ? 'cancelled' : options.interrupted ? 'interrupted' : 'succeeded', options.visitorTest);
                if (id === 'workflow.run.wait') return new Promise(() => {});
                if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
                if (id === 'action.options.resolve') {
                    modelReads += 1;
                    return { optionsSourceId: 'execution.backends.enabled', options: listed };
                }
                if (id === DESIGN_ACTION_IDS.frame) {
                    saves.push(value);
                    const receipt = await home.invoke(id, value);
                    options.openedWorks?.set(home.revisions.get(ref.artifactId)!.bodyVersion, home.rows.get(ref.artifactId)!);
                    return receipt;
                }
                if (id === DESIGN_ACTION_IDS.panelStart) {
                    starts.push(value as Record<string, unknown>);
                    return { runId: 'next-run' };
                }
                throw new Error(`Unexpected Action ${id}`);
            },
            readInvocations: async () => rows,
            // An unfinished Run is followed through its live rows.
            ...(options.interrupted ? { observeInvocations: async (_runId, listener) => {
                publishInvocations = listener;
                listener(rows);
                return { dispose() {} };
            } } : {}),
            async readCandidate(target) {
                await options.waitForPreview?.(target.revision);
                const retainedWork = options.openedWorks?.get(target.revision.bodyVersion);
                if (retainedWork) {
                    return { artifactId: target.artifactId, revision: target.revision, title: 'Pricing hero', work: retainedWork };
                }
                if (options.laterBest && target.revision.bodyVersion === later.bodyVersion) {
                    return { artifactId: target.artifactId, revision: target.revision, title: 'Pricing hero', work: work(headlines[1]!, pinned('destination')) };
                }
                return { artifactId: target.artifactId, revision: target.revision, title: 'Pricing hero', work: options.laterBest ? asDrawn : home.rows.get(target.artifactId)!,
                    ...(options.laterBest ? { media, breakpointProjection } : {}) };
            },
            onOpenInDetails: vi.fn(), onImplement, onPreviewDraft, onRefine, onBuildVersions: options.onBuildVersions,
            readDisplayedRevision: options.readDisplayedRevision,
            onActivity: options.onActivity,
            onRestoreTurn: options.onRestoreTurn,
            onShowDrawn: options.onShowDrawn,
            prepareMix: options.prepareMix,
            ...(options.displayedRound ? { displayedRound: options.displayedRound } : {}),
            ...(options.presentFailure ? { presentFailure: options.presentFailure } : {}),
        });
        disposers.push(() => { lifetime.abort(); dispose(); element.remove(); });
    });
    const tabs = () => [...element.querySelectorAll<HTMLButtonElement>('[role=tab]')];
    const button = (name: string) => [...element.querySelectorAll('button')].find(node => node.textContent?.trim() === name);
    await vi.waitFor(() => expect(tabs().map(tab => tab.getAttribute('aria-label'))).toEqual(['As drawn', ...headlines.map((_, at) => `Round ${at + 1}`),
        ...(options.failedRound ? [expect.stringMatching(/^Round \d+, couldn’t be (drawn|reviewed)$/)] : []),
        ...(paused ? [expect.stringMatching(/^Round 2/)] : [])]));
    return { home, ref, revision, later, media, breakpointProjection, element, tabs, button, onImplement, onRefine, onPreviewDraft, saves, starts, close: disposers.at(-1)!,
        async resumeRound() {
            if (!publishInvocations || !pendingRound.length) throw new Error('Expected to be following a paused round');
            const pending = pendingRound[1]!;
            const draft = work('The resumed drawing', pinned('destination'));
            const value = await home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
                source: improve, bestRef: ref, bestRevision: revision, draft, title: 'Reviewed',
                decision: { consumedImageCount: 0, value: { decision: 'done', better: true, reason: 'Easier to scan.', notes: [] } },
            });
            const resumed = { ...pending, index: { ...pending.index, lifecycle: 'completed', contentRevision: '2' },
                progress: { ...pending.progress, reason: undefined, result: value } };
            const evaluated = resumed.progress.invocationPath.blockId === DESIGN_PANEL_KEEP_BEST_ID ? [resumed] : [
                resumed, roundRows(2, [
                    { blockId: DESIGN_PANEL_IMPROVE_DRAFT_ID, result: undefined },
                    { blockId: DESIGN_PANEL_IMPROVE_JUDGE_ID, result: undefined },
                    { blockId: DESIGN_PANEL_KEEP_BEST_ID, result: value },
                ])[2]!,
            ];
            await act(async () => publishInvocations?.({ ...rows, invocationDetails: evaluated }));
        },
        async resumePublication() {
            const pending = rows.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'publishJudgeNote');
            if (!pending || !publishInvocations) throw new Error('Expected to be following publication');
            await act(async () => publishInvocations?.({ ...rows, invocationDetails: [{
                ...pending, index: { ...pending.index, lifecycle: 'completed', contentRevision: '2' },
                progress: { ...pending.progress, reason: undefined },
            }] }));
        },
        modelReads: () => modelReads };
}

it('offers the Session’s model once when the run already used it', async () => {
    const { agentTarget } = parseWorkflowLiteralEngineSelectionV1(CLAUDE).data as { agentTarget: unknown };
    const model = { agentTargetKey: CLAUDE, providerConnectionId: 'pc_own-key', modelId: 'glm-5.3-flash' };
    const list = designPanelEngineList(async () => ({ options: [{ value: CLAUDE, label: 'Claude' }] }), { sessionId: session.sessionId },
        new AbortController().signal, {
            used: [{ agentTarget, modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', ...model } } }],
            readSessionEngine: async () => ({ agentTarget, modelSelection: { v: 1, updatedAt: 9, ref: model } }),
        });
    expect((await list(new AbortController().signal)).map(({ label, session: own }) => [label, own])).toEqual([
        ['Claude · glm-5.3-flash', true], ['Claude', undefined],
    ]);
});

it('hands the selected rejected round to Implement with its notes and without advancing the original Work', async () => {
    const { home, ref, revision, element, tabs, button, onImplement, saves } = await mountImprovement([
        { value: CODEX, label: 'Codex · GPT-5.5' }, { value: CLAUDE, label: 'Claude Code · Opus 5.5' },
    ]);
    // The head stays on the best round, which here is the design as drawn.
    expect(tabs().find(tab => tab.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label')).toBe('As drawn');
    expect(element.textContent).toContain('Keep improving finished after 1 of 3 rounds');

    await act(async () => tabs()[1]!.click());
    expect(element.querySelector('[role=group][aria-label="Design review"]')?.textContent).toContain('The new headline wraps to three lines.');
    await act(async () => button('Build this')!.click());
    await vi.waitFor(() => expect(onImplement).toHaveBeenCalledTimes(1));
    expect(home.revisions.get(ref.artifactId)).toEqual(revision);
    expect(saves).toEqual([]);
    const handoff = onImplement.mock.calls[0]![0];
    expect(handoff.opened.work.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Team, the obvious choice' });
});

it('builds only the selected saved improvement for a visitor test', async () => {
    const visitorTest = { key: 'pricing', environment: { serverId: session.serverId,
        projectSourceId: 'storefront', environmentId: 'staging' } };
    const onBuildVersions = vi.fn();
    const { later, tabs, button, saves, onImplement } = await mountImprovement([], { visitorTest, onBuildVersions, laterBest: true });
    await act(async () => tabs()[1]!.click());
    expect(button('Build this')?.disabled).toBe(true);
    await act(async () => tabs()[2]!.click());
    await act(async () => button('Build this')!.click());
    expect(onBuildVersions).toHaveBeenCalledExactlyOnceWith(runId, visitorTest, [expect.objectContaining({
        ref: expect.objectContaining({ revision: later }),
        round: { runId, round: 2 },
    })]);
    expect(saves).toHaveLength(0);
    expect(onImplement).not.toHaveBeenCalled();
});

it('builds the selected round when an earlier preview finishes first', async () => {
    const earlier = { headerVersion: 10, bodyVersion: 10 };
    const latest = { headerVersion: 11, bodyVersion: 11 };
    const openedWorks = new Map([
        [earlier.bodyVersion, work('Earlier edit', pinned('destination'))],
        [latest.bodyVersion, work('Latest edit', pinned('destination'))],
    ]);
    const waiting = new Map([[earlier.bodyVersion, Promise.withResolvers<void>()], [latest.bodyVersion, Promise.withResolvers<void>()]]);
    let active!: () => void;
    let chosen: typeof earlier | undefined;
    const panel = await mountImprovement([], {
        laterBest: true,
        openedWorks,
        readDisplayedRevision: async (target, options) => ({
            revision: options.round?.round === 2 ? chosen ?? target.revision : target.revision,
        }),
        onActivity: callback => { active = callback; return () => {}; },
        waitForPreview: revision => waiting.get(revision.bodyVersion)?.promise,
    });
    await act(async () => panel.tabs()[2]!.click());
    chosen = earlier;
    await act(async () => active());
    chosen = latest;
    await act(async () => panel.button('Build this')!.click());
    for (const preview of waiting.values()) await act(async () => preview.resolve());
    // The latest version wasn't shown yet when Build was pressed, so the person sees it first.
    expect(panel.onImplement).not.toHaveBeenCalled();
    expect(panel.element.textContent).toContain('This design changed since you reviewed it');
    await act(async () => panel.button('Build this')!.click());
    expect(panel.onImplement).toHaveBeenCalledOnce();
    expect(panel.onImplement.mock.calls[0]![0]).toMatchObject({ ref: { revision: latest }, round: { runId, round: 2 } });
    expect(panel.onImplement.mock.calls[0]![0].opened.work.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Latest edit' });
});

it('shows a capture failure before the first round and keeps the original design', async () => {
    const { element, tabs } = await mountImprovement([], { captureFailed: true, interrupted: true });
    expect(tabs()).toHaveLength(1);
    expect(element.textContent).toContain('Keep improving stopped');
    expect(element.textContent).toContain('The starting picture could not be taken.');
});

it('keeps a saved round and shows the review notes that could not be published', async () => {
    const { element, tabs } = await mountImprovement([], { laterBest: true, noteFailure: true, interrupted: true });
    await act(async () => tabs()[2]!.click());
    await vi.waitFor(() => expect(element.textContent).toContain('Keep the pricing terms together.'));
    expect(element.textContent).toContain('A review note could not be saved.');
    expect(tabs()[2]!.getAttribute('aria-label')).toBe('Round 2');
});

it('explains why Keep improving paused before the first round without inventing a round', async () => {
    const { element, tabs, starts } = await mountImprovement([], { interrupted: true, capturePaused: true });
    expect(tabs()).toHaveLength(1);
    expect(element.textContent).toContain('The starting picture could not be taken.');
    expect(element.textContent).not.toContain('Keep improving stopped');
    expect(element.querySelector('button.keep')).toBeNull();
    expect(starts).toEqual([]);
});

it('shows why review publication paused, keeps the saved round, and clears the reason when publication resumes', async () => {
    const { element, tabs, resumePublication, starts } = await mountImprovement([], { laterBest: true, interrupted: true, notePaused: true });
    await act(async () => tabs()[2]!.click());
    expect(tabs()[2]!.getAttribute('aria-label')).toBe('Round 2');
    expect.soft(element.textContent).toContain('A review note could not be saved.');
    expect.soft(element.textContent).not.toMatch(/Round 2 of 3 · Improving|Keep improving stopped/);
    expect.soft(element.querySelector('button.keep')).toBeNull();
    await resumePublication();
    expect(element.textContent).not.toContain('A review note could not be saved.');
    expect(tabs()[2]!.getAttribute('aria-label')).toBe('Round 2');
    expect(starts).toEqual([]);
});

it('says why a round failed in the host’s words for its typed cause, never as a bare code', async () => {
    const presentFailure = vi.fn(async (error: unknown) => (error as { code?: string }).code === 'provider_unavailable'
        ? 'The model for this round is not available right now.' : undefined);
    const { element, tabs } = await mountImprovement([], { presentFailure, failedRound: { code: 'provider_unavailable' } });
    // The host is told it reads a step's failure, so the Agent's own causes have words.
    await vi.waitFor(() => expect(presentFailure).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
        failureCause: expect.objectContaining({ phase: 'workflow.step', errorCode: 'provider_unavailable' }) }) }), expect.anything()));
    await act(async () => tabs()[2]!.click());
    await vi.waitFor(() => expect(element.textContent).toContain('The model for this round is not available right now.'));
    expect(element.textContent).not.toContain('provider_unavailable');
});

it('says Keep improving stopped once a round failed, also while its Run still waits for attention', async () => {
    const { element, tabs } = await mountImprovement([], { interrupted: true, engineLabels: { improve: 'DeepSeek', judge: 'Gemini' },
        failedRound: { code: 'browser_media_unavailable', message: 'The selected model does not accept image attachments.', judge: true } });
    await vi.waitFor(() => expect(element.textContent).toContain('Keep improving stopped'));
    expect(element.textContent).toContain('couldn’t be reviewed by Gemini');
    await act(async () => tabs().at(-1)!.click());
    await vi.waitFor(() => expect(element.textContent).toContain('The selected model does not accept image attachments.'));
    expect(element.textContent).not.toMatch(/Round \d of 3 · Improving/);
});

it.each(['needs_attention', 'outcome_uncertain'] as const)('keeps the same improving run while a round is %s', async pausedRound => {
    const { element, tabs, starts, resumeRound } = await mountImprovement([], { interrupted: true, pausedRound });
    await act(async () => tabs()[2]!.click());
    expect.soft(element.textContent).toContain('This step needs attention.');
    expect.soft(element.textContent).not.toContain('Keep improving stopped');
    expect.soft(tabs()[2]!.getAttribute('aria-label')).toBe('Round 2');
    expect.soft(element.textContent).not.toContain('Keep improving from round 1');
    await act(async () => tabs()[1]!.click());
    expect.soft(element.querySelector('button.keep')).toBeNull();

    await resumeRound();
    await act(async () => tabs()[2]!.click());
    await vi.waitFor(() => expect(element.querySelector('[aria-label="Design review"]')?.textContent).toContain('Easier to scan.'));
    expect(tabs()).toHaveLength(3);
    expect(starts).toEqual([]);
});

it('still says a round failed after the person puts its waiting Run away', async () => {
    const { element, tabs } = await mountImprovement([], { cancelled: true,
        failedRound: { code: 'browser_media_unavailable', message: 'The selected model does not accept image attachments.' } });
    await vi.waitFor(() => expect(element.textContent).toContain('round 2 couldn’t be drawn'));
    expect(element.textContent).not.toContain('You stopped');
    await act(async () => tabs().at(-1)!.click());
    await vi.waitFor(() => expect(element.textContent).toContain('The selected model does not accept image attachments.'));
});

it('names no round past the last one when the person stops after it', async () => {
    const { element } = await mountImprovement([], { cancelled: true, rounds: 3 });
    await vi.waitFor(() => expect(element.textContent).toContain('You stopped Keep improving during round 3'));
});

it('keeps the owner’s refusal when the rejected round can no longer be saved on the best revision', async () => {
    const presentFailure = vi.fn(async () => 'This design changed since the run. Open it again to keep improving it.');
    const { home, ref, element, tabs, button, onRefine } = await mountImprovement([], { presentFailure });
    home.advance(ref.artifactId, work('Someone else changed it', pinned('destination')));
    const moved = home.revisions.get(ref.artifactId);
    await act(async () => tabs()[1]!.click());
    await act(async () => button('Refine')!.click());
    // The refusal reads as the host's words for it, not as the raw error.
    await vi.waitFor(() => expect(element.querySelector('[role=alert]')?.textContent).toBe('This design changed since the run. Open it again to keep improving it.'));
    expect(presentFailure).toHaveBeenCalledTimes(1);
    expect(onRefine).not.toHaveBeenCalled();
    expect(home.revisions.get(ref.artifactId)).toEqual(moved);
});

it('only a committed action saves a rejected round: Details shows its draft and a closed setup leaves nothing', async () => {
    const { home, ref, revision, element, tabs, button, onPreviewDraft, saves, starts } = await mountImprovement([
        { value: CODEX, label: 'Codex · GPT-5.5' }, { value: CLAUDE, label: 'Claude Code · Opus 5.5' },
    ]);
    await act(async () => tabs()[1]!.click());

    // Details looks at the draft the review rejected, read-only, on the best revision.
    await act(async () => button('Open in Details')!.click());
    expect(onPreviewDraft).toHaveBeenCalledTimes(1);
    const [opened, shownFrame] = onPreviewDraft.mock.calls[0]!;
    expect(opened).toMatchObject({ artifactId: ref.artifactId, revision, canEdit: false });
    expect(opened.work.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Team, the obvious choice' });
    expect(shownFrame).toBe(frameId);

    // Keep improving opens the setup; closing it saves nothing.
    const keep = () => element.querySelector<HTMLButtonElement>('[aria-label="Design review"] button.keep');
    const dialog = () => element.querySelector('[role=dialog]');
    expect(keep()).not.toBeNull();
    await act(async () => keep()!.click());
    expect(dialog()).not.toBeNull();
    await act(async () => dialog()!.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click());
    expect(dialog()).toBeNull();
    expect(saves).toEqual([]);
    expect(home.revisions.get(ref.artifactId)).toEqual(revision);

    // Start is the commitment: the round is saved once and the next run goes on from what that save returned.
    await act(async () => keep()!.click());
    await vi.waitFor(() => expect(button('Start 3 rounds')?.disabled).toBe(false));
    await act(async () => button('Start 3 rounds')!.click());
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect(saves).toHaveLength(1);
    expect(starts[0]!.engineLabels).toEqual({ improve: 'Codex · GPT-5.5', judge: 'Codex · GPT-5.5' });
    expect(starts[0]!.improve).toMatchObject({ ref, revision: home.revisions.get(ref.artifactId), frameId });
});

/** The review stays readable in every view; its pins are drawn only on the design as the review saw it. */
const reviewView = (element: HTMLElement) => {
    const review = element.querySelector('[aria-label="Design review"]');
    return {
        verdict: review?.textContent?.includes('The first version still reads more clearly.'),
        reason: review?.textContent?.includes('The new headline wraps to three lines.'),
        pins: review?.querySelectorAll('.dpc-note.pin').length,
    };
};

it.each(['Light', 'Dark'] as const)('keeps the review of a promoted draft readable in %s and pins it only where it was judged', async theme => {
    const { displayedRound } = improvementDeviceState();
    const { home, ref, element, tabs, button, onRefine, saves } = await mountImprovement([], {
        themePreview: true, displayedRound,
        readDisplayedRevision: (ref, options) => displayedRound.read(ref, ref.revision, options),
    });
    await act(async () => tabs()[1]!.click());
    const review = () => element.querySelector('[aria-label="Design review"]');
    expect(review()?.textContent).toContain('The first version still reads more clearly.');
    const mode = element.querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${theme}"]`)!;
    expect(mode).toBeDefined();
    await act(async () => mode.click());
    expect(mode.getAttribute('aria-checked')).toBe('true');
    await act(async () => button('Refine')!.click());
    expect(onRefine).toHaveBeenCalledOnce();
    expect(saves).toHaveLength(1);
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Team, the obvious choice' });
    const readable = { verdict: true, reason: true };
    expect(reviewView(element)).toEqual({ ...readable, pins: theme === 'Light' ? 1 : 0 });
    if (theme === 'Light') {
        expect(button('Show this view')).toBeUndefined();
        return;
    }
    // The size and theme the review saw are one press away, and so is the way back.
    const checked = () => element.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('aria-label');
    await act(async () => button('Show this view')!.click());
    expect(reviewView(element)).toEqual({ ...readable, pins: 1 });
    expect(checked()).toBe('Light');
    await act(async () => button('Back to your view')!.click());
    expect(reviewView(element)).toEqual({ ...readable, pins: 0 });
    expect(checked()).toBe('Dark');
});

it('says that a promoted draft was reviewed before its theme changed', async () => {
    const { displayedRound } = improvementDeviceState();
    const { home, ref, element, tabs, button, onRefine } = await mountImprovement([], {
        themePreview: true, displayedRound,
        readDisplayedRevision: (ref, options) => displayedRound.read(ref, ref.revision, options),
    });
    await act(async () => tabs()[1]!.click());
    expect(reviewView(element).pins).toBe(1);
    // Promotion saves the layers onto the latest Work and keeps the Work's theme.
    const latest = home.rows.get(ref.artifactId)!;
    latest.themeModes = latest.themeModes.map(mode => ({ ...mode, tokens: { '--sc-primary': '#E2603A' } }));
    await act(async () => button('Refine')!.click());
    expect(onRefine).toHaveBeenCalledOnce();
    expect(reviewView(element)).toEqual({ verdict: true, reason: true, pins: 0 });
    expect(element.querySelector('[aria-label="Design review"]')?.textContent).toContain('Reviewed before its theme changed');
    await act(async () => button('Show this view')!.click());
    expect(reviewView(element).pins).toBe(1);
});

it('pins the notes of a saved round only at the size it was judged at', async () => {
    const { element, tabs, button } = await mountImprovement([], {
        laterBest: true, noteFailure: true, reviewScene: { viewportId: 'bp-390', modeId: 'default' },
    });
    await act(async () => tabs()[2]!.click());
    const review = () => element.querySelector('[aria-label="Design review"]');
    await vi.waitFor(() => expect(review()?.textContent).toContain('Keep the pricing terms together.'));
    expect(review()?.textContent).toContain('The plan names read faster.');
    expect(review()?.textContent).toContain('Reviewed at 390 × 844');
    expect(review()?.querySelector('.dpc-note.pin')).toBeNull();
    await act(async () => button('Show this view')!.click());
    expect(review()?.querySelector('.dpc-note.pin')).not.toBeNull();
});

it('keeps the promoted drawing at 412 pixels, and its 390-pixel review readable without the pins', async () => {
    const home = await createDesignMixFixture({ targetSession: session });
    onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    const original = home.rows.get(ref.artifactId)!;
    original.viewports = [{ id: 'phone', name: 'Phone', width: 390, height: 844 }];
    original.frames[frameId]!.viewportId = 'phone';
    const openedWorks = new Map([[revision.bodyVersion, original]]);
    const { displayedRound } = improvementDeviceState();
    const card = await mountImprovement([], { home, openedWorks, displayedRound,
        readDisplayedRevision: (ref, options) => displayedRound.read(ref, ref.revision, options),
    });
    await act(async () => card.tabs()[1]!.click());
    const review = () => card.element.querySelector('[aria-label="Design review"]');
    expect(review()?.textContent).toContain('The new headline wraps to three lines.');

    // Promotion saves the layers onto the latest Work and keeps the Work's viewport.
    original.viewports = [{ id: 'phone', name: 'Phone', width: 412, height: 844 }];
    await act(async () => card.button('Refine')!.click());
    expect(card.onRefine).toHaveBeenCalledOnce();
    expect(home.rows.get(ref.artifactId)!.viewports[0]?.width).toBe(412);
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Team, the obvious choice' });
    expect(reviewView(card.element)).toEqual({ verdict: true, reason: true, pins: 0 });
    expect(review()?.textContent).toContain('Reviewed at 390 × 844');
    await act(async () => card.button('Show this view')!.click());
    expect(reviewView(card.element).pins).toBe(1);
});

it('saves a second rejected round on the revision the first save returned', async () => {
    const { home, ref, revision, tabs, button, onRefine, saves } = await mountImprovement([
        { value: CODEX, label: 'Codex · GPT-5.5' }, { value: CLAUDE, label: 'Claude Code · Opus 5.5' },
    ], { rounds: 2 });
    await act(async () => tabs()[1]!.click());
    await act(async () => button('Refine')!.click());
    await vi.waitFor(() => expect(onRefine).toHaveBeenCalledTimes(1));
    const first = home.revisions.get(ref.artifactId)!;

    await act(async () => tabs()[2]!.click());
    await act(async () => button('Refine')!.click());
    await vi.waitFor(() => expect(onRefine).toHaveBeenCalledTimes(2));
    const second = home.revisions.get(ref.artifactId)!;
    expect(saves).toEqual([
        expect.objectContaining({ expectedRevision: revision }),
        expect.objectContaining({ expectedRevision: first }),
    ]);
    expect(second.bodyVersion).toBe(first.bodyVersion + 1);
    expect(home.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Team, plainly the better plan' });
    expect(onRefine.mock.calls[1]![0].ref).toEqual({ ...ref, revision: second });
});

it.each([false, true])('uses the admitted save revision for a rejected older drawing after reopening (peer edit: %s)', async peerEdit => {
    const home = await createDesignMixFixture({ targetSession: session });
    onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    home.advance(ref.artifactId, work('Already newer at admission', pinned('destination')));
    const admittedSaveRevision = home.revisions.get(ref.artifactId)!;
    const openedWorks = new Map([
        [revision.bodyVersion, work('Original drawing', pinned('destination'))],
        [admittedSaveRevision.bodyVersion, home.rows.get(ref.artifactId)!],
    ]);
    const { displayedRound } = improvementDeviceState();
    const options: Parameters<typeof mountImprovement>[1] = {
        home, rounds: 2, admittedSaveRevision, openedWorks, displayedRound,
        readDisplayedRevision: (ref, options) => displayedRound.read(ref, ref.revision, options),
    };
    const first = await mountImprovement([], options);
    await act(async () => first.close());
    if (peerEdit) home.advance(ref.artifactId, work('Peer edit after admission', pinned('destination')));
    const head = home.revisions.get(ref.artifactId)!;
    const card = await mountImprovement([], options);
    await act(async () => card.tabs()[1]!.click());
    await act(async () => card.button('Refine')!.click());
    expect(card.saves).toEqual([expect.objectContaining({ expectedRevision: admittedSaveRevision })]);
    if (peerEdit) {
        expect(card.onRefine).not.toHaveBeenCalled();
        expect(home.revisions.get(ref.artifactId)).toEqual(head);
        return;
    }
    expect(card.onRefine).toHaveBeenCalledOnce();
    const firstSave = home.revisions.get(ref.artifactId)!;
    await act(async () => card.tabs()[2]!.click());
    await act(async () => card.button('Refine')!.click());
    expect(card.saves[1]).toMatchObject({ expectedRevision: firstSave });
    expect(card.onRefine).toHaveBeenCalledTimes(2);
});

it.each(['saved', 'initially refused'] as const)('saves the selected rejected round after reopening a card with an earlier promotion (%s)', async choice => {
    let refuse = choice === 'initially refused';
    const { displayedRound } = improvementDeviceState(() => false, () => refuse);
    const options: Parameters<typeof mountImprovement>[1] = {
        rounds: 2, displayedRound,
        readDisplayedRevision: (ref, options) => displayedRound.read(ref, ref.revision, options),
    };
    const first = await mountImprovement([], options);
    await act(async () => first.tabs()[1]!.click());
    await act(async () => first.button('Refine')!.click());
    expect(first.onRefine).toHaveBeenCalledOnce();
    const firstRevision = first.home.revisions.get(first.ref.artifactId)!;
    expect(firstRevision.bodyVersion).toBe(first.revision.bodyVersion + 1);
    if (refuse) {
        const retry = first.button('Retry');
        expect.soft(retry).toBeDefined();
        refuse = false;
        await act(async () => retry?.click());
        expect(first.saves).toHaveLength(1);
    }
    await act(async () => first.close());

    const reopened = await mountImprovement([], { ...options, home: first.home });
    await act(async () => reopened.tabs()[2]!.click());
    await act(async () => reopened.button('Refine')!.click());
    expect(reopened.saves).toEqual([expect.objectContaining({ expectedRevision: firstRevision })]);
    expect(reopened.onRefine).toHaveBeenCalledOnce();
    expect(reopened.home.rows.get(reopened.ref.artifactId)!.frames[frameId]!.layerTree.nodes.copy)
        .toMatchObject({ text: 'Team, plainly the better plan' });
});

it('shows a rejected round in the media and widths of the revision it was drawn from, inline and in Details, after a later best, saving nothing', async () => {
    const { ref, revision, later, media, breakpointProjection, element, tabs, button, onPreviewDraft, saves } = await mountImprovement([
        { value: CODEX, label: 'Codex · GPT-5.5' }, { value: CLAUDE, label: 'Claude Code · Opus 5.5' },
    ], { laterBest: true });
    // A later best does not take selection away from As drawn.
    expect(tabs().find(tab => tab.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label')).toBe('As drawn');
    await act(async () => tabs()[1]!.click());
    await vi.waitFor(() => expect(drawnImages(element).some(src => src.startsWith('data:image/png;base64,'))).toBe(true));

    await act(async () => button('Open in Details')!.click());
    expect(onPreviewDraft).toHaveBeenCalledTimes(1);
    const [opened, shownFrame] = onPreviewDraft.mock.calls[0]!;
    expect(opened).toMatchObject({ artifactId: ref.artifactId, revision, canEdit: false, breakpointProjection });
    expect(opened.revision).not.toEqual(later);
    expect(opened.media).toBe(media);
    expect(opened.work.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Team, the obvious choice' });
    expect(opened.work.frames[frameId]!.layerTree.nodes.photo).toMatchObject({ assetId: photo.assetId });
    expect(shownFrame).toBe(frameId);
    expect(saves).toEqual([]);
});

function improvementDeviceState(readUnavailable = () => false, writeUnavailable = () => false) {
    const values = new Map<string, JsonValue>();
    const reads: string[] = [];
    const deviceState: NonNullable<PluginUiHostApi['deviceState']> = async request => {
        if (request.operation === 'read') {
            reads.push(request.key);
            if (readUnavailable()) return { status: 'unavailable', reason: 'storage_unavailable' };
        }
        if (request.operation === 'write') values.set(request.key, request.value);
        if (request.operation === 'update') {
            if (Object.hasOwn(request.set, '1') && writeUnavailable()) return { status: 'unavailable', reason: 'storage_unavailable' };
            const previous = values.get(request.key);
            const current = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : request.initial;
            values.set(request.key, { ...current, ...request.set });
        }
        return { status: 'ready', value: values.get(request.key) ?? null };
    };
    return { reads, displayedRound: designDisplayedRevision({ deviceState }) };
}

it('reopens the selected round and its notes with one device-state read for the whole run', async () => {
    const { reads, displayedRound } = improvementDeviceState();
    const options: Parameters<typeof mountImprovement>[1] = {
        displayedRound,
        readDisplayedRevision: (ref, options) => displayedRound.read(ref, ref.revision, options),
    };
    const engines = [{ value: CODEX, label: 'Codex' }];
    const first = await mountImprovement(engines, options);
    await act(async () => first.tabs()[1]!.click());
    await act(async () => first.close());

    reads.length = 0;
    const reopened = await mountImprovement(engines, { ...options, laterBest: true });
    expect(reopened.tabs().find(tab => tab.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label')).toBe('Round 1');
    await vi.waitFor(() => expect(reopened.element.querySelector('[aria-label="Design review"]')?.textContent)
        .toContain('The new headline wraps to three lines.'));
    expect(reads).toHaveLength(1);
    expect(reopened.modelReads()).toBe(0);
});

it('reopens the committed Work for a retained round and uses its displayed revision for Implement and Restore', async () => {
    let unavailable = false;
    const { displayedRound } = improvementDeviceState(() => unavailable);
    const openedWorks = new Map<number, ReturnType<typeof work>>();
    const restored = { headerVersion: 20, bodyVersion: 20 };
    const onRestoreTurn = vi.fn(async (candidate: DesignPanelCandidateSelection) => {
        const original = candidate.original!;
        openedWorks.set(restored.bodyVersion, openedWorks.get(original.bodyVersion)!);
        await displayedRound.write(candidate.ref, restored, {
            signal: new AbortController().signal, round: { runId, round: 1 },
        }, 'refined', original);
        return restored;
    });
    const options = { displayedRound, openedWorks, onRestoreTurn,
        async onShowDrawn(candidate: DesignPanelCandidateSelection, drawn: boolean) {
            const readOptions = { signal: new AbortController().signal, round: candidate.round };
            await displayedRound.write(candidate.ref, candidate.refinement!.revision, readOptions,
                drawn ? 'drawn' : 'refined', candidate.original);
            return displayedRound.read(candidate.ref, candidate.original!, readOptions);
        },
        readDisplayedRevision: (ref: { serverId: string; artifactId: string; revision: typeof restored }, options: { signal: AbortSignal }) =>
            displayedRound.read(ref, ref.revision, options) };
    const first = await mountImprovement([], options);
    await act(async () => first.tabs()[1]!.click());
    await act(async () => first.button('Refine')!.click());
    await vi.waitFor(() => expect(first.onRefine).toHaveBeenCalledOnce());
    const original = first.onRefine.mock.calls[0]![0].ref.revision;
    const refined = { headerVersion: original.headerVersion + 1, bodyVersion: original.bodyVersion + 1 };
    openedWorks.set(refined.bodyVersion, work('Accepted edit', pinned('destination')));
    await displayedRound.write(first.ref, refined, {
        signal: new AbortController().signal, round: { runId, round: 1 },
    }, 'refined', original);
    await act(async () => first.close());
    const reopened = await mountImprovement([], options);
    const review = () => reopened.element.querySelector('[aria-label="Design review"]');
    const toggle = () => reopened.element.querySelector<HTMLButtonElement>('.dpc-below button.dpc-link.end');
    await vi.waitFor(() => expect(toggle()?.textContent).toBe('As drawn'));
    expect.soft(review()).toBeNull();
    await act(async () => toggle()!.click());
    await vi.waitFor(() => expect(toggle()?.textContent).toBe('Your refinement'));
    expect(review()?.textContent).toContain('The first version still reads more clearly.');
    expect(review()?.querySelector('button.pin')?.getAttribute('aria-label')).toContain('The new headline wraps to three lines.');
    await act(async () => toggle()!.click());
    await vi.waitFor(() => expect(toggle()?.textContent).toBe('As drawn'));
    const preview = () => reopened.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
    expect(preview()).toContain('Accepted edit');
    unavailable = true;
    await act(async () => reopened.button('Build this')!.click());
    expect.soft(reopened.onImplement).not.toHaveBeenCalled();
    expect.soft(preview()).toContain('Accepted edit');
    expect(reopened.element.querySelector('.dpc-below[role="alert"]')?.textContent).toBeTruthy();
    unavailable = false;
    await act(async () => reopened.button('Build this')!.click());
    await vi.waitFor(() => expect(reopened.onImplement).toHaveBeenCalledOnce());
    expect(reopened.onImplement.mock.calls[0]![0].ref.revision).toEqual(refined);
    expect(reopened.onImplement.mock.calls[0]![0].opened.work.frames[frameId]!.layerTree.nodes.copy).toMatchObject({ text: 'Accepted edit' });
    expect(reopened.saves).toEqual([]);
    await act(async () => reopened.element.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click());
    await act(async () => reopened.button('Restore turn')!.click());
    await vi.waitFor(() => expect(onRestoreTurn).toHaveBeenCalledOnce());
    expect(onRestoreTurn.mock.calls[0]![0]).toMatchObject({ original, ref: { revision: refined } });
    await act(async () => reopened.tabs()[0]!.click());
    await act(async () => reopened.button('Build this')!.click());
    await vi.waitFor(() => expect(reopened.onImplement).toHaveBeenCalledTimes(2));
    expect(reopened.onImplement.mock.calls[1]![0].ref.revision).toEqual(first.revision);
});

it('selects parts from two retained revisions of one Work and previews Mix without saving', async () => {
    const prepareMix = vi.fn<NonNullable<Parameters<typeof mountDesignPanelWidget>[0]['prepareMix']>>(async () => {});
    const panel = await mountImprovement([], { laterBest: true, prepareMix });
    const pick = async () => {
        const preview = panel.element.querySelector('[aria-label^="Parts of "]');
        expect(preview).not.toBeNull();
        for (const key of ['ArrowDown', ' ']) {
            await act(async () => preview!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
        }
    };
    await act(async () => panel.tabs()[2]!.click());
    expect(panel.button('Select parts')?.disabled).toBe(false);
    await act(async () => panel.button('Select parts')!.click());
    await pick();
    await act(async () => panel.tabs()[0]!.click());
    await pick();
    await act(async () => panel.button('Mix')!.click());
    await vi.waitFor(() => expect(prepareMix).toHaveBeenCalledOnce());
    expect(prepareMix.mock.calls[0]![0].map(part => part.source?.revision)).toEqual([panel.later, panel.revision]);
    expect(panel.saves).toEqual([]);
});

it('reads the Session’s models only on the first opening of the Keep improving setup', async () => {
    const { element, tabs, modelReads } = await mountImprovement([
        { value: CODEX, label: 'Codex · GPT-5.5' }, { value: CLAUDE, label: 'Claude Code · Opus 5.5' },
    ], { engineLabels: { improve: 'Codex at start', judge: 'Claude Code at start' } });
    expect(modelReads()).toBe(0);
    expect(element.textContent).toContain('up to 3 rounds with Codex at start, reviewed by Claude Code at start');
    await act(async () => tabs()[1]!.click());
    expect(modelReads()).toBe(0);
    const keep = () => element.querySelector<HTMLButtonElement>('[aria-label="Design review"] button.keep');
    const dialog = () => element.querySelector('[role=dialog]');
    for (let opening = 0; opening < 2; opening++) {
        await act(async () => keep()!.click());
        await vi.waitFor(() => expect(dialog()?.textContent).toContain('Codex · GPT-5.5'));
        expect(modelReads()).toBe(1);
        await act(async () => dialog()!.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click());
    }
    expect(element.textContent).toContain('up to 3 rounds with Codex at start, reviewed by Claude Code at start');
});

it.each(['transcript', 'card'] as const)('keeps the saved drawing of a rejected round after accepting from the %s', async entry => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref } = pinned('destination');
    const sibling = { headerVersion: 2, bodyVersion: 2 };
    const scene = home.rows.get(ref.artifactId)!;
    home.rows.set(ref.artifactId, work('Other round drawing', pinned('destination')));
    home.revisions.set(ref.artifactId, sibling);
    home.advance(ref.artifactId, scene);
    const basis = home.revisions.get(ref.artifactId)!;
    const run = finishedRun({ ref, revision: basis, frameId, rounds: 2 });
    const invocations = WorkflowInvocationListResultV1Schema.parse({
        invocations: [], parentRevision: 1, invocationDetails: [
            ...rejectedRound(1, 'Round drawing', scene, basis, false),
            ...rejectedRound(2, 'Other round draft', scene, basis, true),
        ],
    });
    const values = new Map<string, JsonValue>();
    const deviceState: NonNullable<PluginUiHostApi['deviceState']> = async request => {
        if (request.operation === 'update') {
            values.set(request.key, { ...(values.get(request.key) as Record<string, JsonValue> ?? request.initial), ...request.set });
        }
        if (request.operation === 'write') values.set(request.key, request.value);
        return { status: 'ready', value: values.get(request.key) ?? null };
    };
    await designDisplayedRevision({ deviceState }).write(ref, sibling, {
        signal: new AbortController().signal, round: { runId, round: 2 },
    }, 'drawn', sibling);
    const publish = vi.fn<NonNullable<PluginUiHostApi['publishCurrentUiContext']>>();
    type Listener = Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
    let notify: Listener | undefined;
    const executeAction = async (id: string, value: unknown) => {
        if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return run;
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === 'ui.side_chat.list') return { status: 'ready', sessions: [], nextCursor: null };
        if (id === DESIGN_ACTION_IDS.proposalsDecide) return home.decideProposal(CanvasEditDecisionInputV1Schema.parse(value));
        if (id === DESIGN_ACTION_IDS.frame || id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, value as Parameters<typeof home.invoke>[1]);
        return home.executeNative(id, value);
    };
    async function mount(proposal?: { proposal: unknown; round: unknown }) {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        const close = () => act(async () => { lifetime.abort(); element.remove(); });
        onTestFinished(close);
        await act(() => mountDesignPageFixture({
            surface: { ...(proposal ? { mount: { kind: 'page' }, target: { kind: 'app' } }
                : { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId } }),
                accountScope: { serverId: ref.serverId, accountId: 'requester' } },
            ...(proposal ? { subPath: `work/${ref.artifactId}`, launchInput: proposal } : { launchInput: widget.input }),
            signal: lifetime.signal,
            hostApi: { executeAction, deviceState, publishCurrentUiContext: publish, openSideChat: async () => {},
                watchCurrentUiAction: async (listener: Listener) => { notify = listener; return { dispose() {} }; },
                readResource: async () => ({ bytes: new TextEncoder().encode(JSON.stringify(invocations)) }) },
        }));
        const press = async (label: string, tab = false) => {
            const button = () => [...element.querySelectorAll('button')].find(item =>
                (item.getAttribute('role') === 'tab') === tab && (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
            await vi.waitFor(() => expect(button(), element.querySelector('#status')?.textContent ?? '').toBeDefined());
            await act(async () => button()!.click());
        };
        const preview = () => element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        return { element, press, preview, close };
    }

    const card = await mount();
    await card.press('Round 2', true);
    expect(card.preview()).toContain('Other round drawing');
    await card.press('Round 1', true);
    await card.press('Refine');
    const drawing = home.revisions.get(ref.artifactId)!;
    expect(drawing.bodyVersion).toBe(4);
    const command = publish.mock.lastCall?.[0]?.commands?.find(({ command }) =>
        command.kind === 'executeAction' && command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
    if (command?.kind !== 'executeAction') throw new Error('Refine did not offer Propose a change');
    const design = home.rows.get(ref.artifactId)!;
    const layer = Object.entries(design.frames[frameId]!.layerTree.nodes).find(([, node]) => node.kind === 'text')![0];
    const input = { ...command.input as Record<string, JsonValue>, localId: 'refine-round',
        rationale: 'Make the headline clearer.', operations: [{ op: 'set_text', nodeId: layer, text: 'Accepted refinement' }] };
    const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, input) as JsonValue;
    const proposal = DesignProposalCreateResultSchema.parse(result);
    if (!('firstMessage' in proposal)) throw new Error('Expected a new proposal thread');
    expect(proposal.round).toEqual({ runId, round: 1 });
    if (entry === 'transcript') {
        await card.close();
        const transcript = await mount({ proposal: proposal.firstMessage.messageRef, round: proposal.round });
        await transcript.press('Accept');
        await transcript.close();
    } else {
        await act(async () => notify?.({ action: DESIGN_ACTION_IDS.proposalsCreate, input, result }));
        await act(async () => card.element.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        await card.press('Accept');
        await card.close();
    }
    const accepted = home.revisions.get(ref.artifactId)!;
    expect(accepted.bodyVersion).toBe(5);

    const reopened = await mount();
    const implementsRevision = async (revision: typeof basis, text: string) => {
        const count = home.sends.length;
        await reopened.press('Build this');
        expect(home.sends).toHaveLength(count + 1);
        const [attachment] = (await home.resolveAttachment(home.sends.at(-1)!.input.attachments![0]!)).attachments;
        const { destination, bundle } = JSON.parse(attachment!.context!);
        expect.soft(destination).toMatchObject({ ref, revision, frameId });
        expect.soft(Object.values(bundle.destination.frame.layerTree.nodes)).toContainEqual(expect.objectContaining({ text }));
    };
    expect.soft(reopened.preview()).toContain('Accepted refinement');
    await implementsRevision(accepted, 'Accepted refinement');
    await reopened.press('As drawn');
    expect(reopened.preview()).toContain('Round drawing');
    await implementsRevision(drawing, 'Round drawing');
    await reopened.press('Round 2', true);
    expect(reopened.preview()).toContain('Other round drawing');
    expect(home.revisions.get(ref.artifactId)).toEqual(accepted);
});
