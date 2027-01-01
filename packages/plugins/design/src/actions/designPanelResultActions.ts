import { z } from 'zod';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { retainDesignLockedStylesheet } from '../artifacts/designCode.js';
import { collectDesignFontFaces } from '../artifacts/designFontClosure.js';
import { collectDesignSceneAssetIds, DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DesignBreakpointProjectionSchema, DesignBreakpointsV1Schema, resolveDesignBreakpoints, type DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import { prepareDesignRepoDraftCopy } from '../artifacts/designWorkCreation.js';
import { designFrameViewports, designViewports } from '../ui/editor/designWorkProjection.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { importDesignHtml, type DesignStylesV1 } from '../artifacts/designMarkup.js';
import {
    DesignPanelCandidateSchema,
    DesignPanelJudgeCandidatesResultSchema,
    DesignPanelJudgeCapturesSchema,
    DesignPanelJudgeImagesResultSchema,
    DesignPanelNoteSchema,
    DesignPanelJudgeOutcomesSchema,
    DesignPanelImproveAuthoringBestSchema,
    DesignPanelImproveBestSchema,
    DesignPanelImproveEvaluationSchema,
    DesignPanelImproveInputSchema,
    DesignPanelImproveReviewSchema,
    DesignPanelRenderTargetSchema,
    DesignPanelSummarySchema,
    DesignPanelVariantOutcomesSchema,
    DesignPanelVariantDraftSchema,
    DesignPanelVariantRefSchema,
    designPanelVariantRevisionKey,
    designImprovementMediaSource,
    designPanelReviewBasisDisclosure,
    type DesignPanelImproveReviewBasis,
    designPanelJsonSchema,
    type DesignPanelVariantRef,
} from '../workflows/designPanelResults.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { conflict, createDesignWork, defineDesignAccountAction, designArtifactRef, designArtifactRevision, emptyWork, openDesignArtifactRef, openDesignWorkRevision, readDesignCopyProject, readWorkBaseWidths, readWorkBreakpoints, writeDesignFrame } from './designActions.js';

import { DesignPanelTargetSchema } from './designPanelInput.js';
export { DesignPanelTargetSchema } from './designPanelInput.js';
export { DesignPanelVariantDraftSchema } from '../workflows/designPanelResults.js';

const variantSaveInput = DesignPanelVariantDraftSchema.extend({
    hypothesis: DesignPanelCandidateSchema.shape.hypothesis,
    target: DesignPanelTargetSchema,
    breakpoints: DesignBreakpointProjectionSchema.shape.breakpoints.optional(),
    sharedBreakpoints: z.optional(z.nullable(DesignBreakpointsV1Schema)),
});

function projectPanelImproveScene(work: DesignWorkV1, frameId: string): DesignWorkV1 {
    const frame = work.frames[frameId];
    if (!frame) throw new PluginError({ code: 'stale_renderer', message: 'The selected Design frame is unavailable.' });
    const scene = { ...work,
        roots: [frameId],
        nodes: { [frameId]: { ...work.nodes[frameId]!, children: [] } },
        frames: { [frameId]: frame },
        viewports: [...designFrameViewports(work, frameId, work.viewports)],
    };
    return { ...scene, assets: [...collectDesignSceneAssetIds(scene)] };
}

function panelImproveFrameEnvironment(work: DesignWorkV1, frameId: string, projection?: DesignBreakpointProjection) {
    const modeId = work.frames[frameId]?.modeId;
    return {
        viewports: designFrameViewports(work, frameId, designViewports(work, projection)).map(({ id, width, height }) => ({ id, width, height })),
        themeModes: modeId === undefined ? work.themeModes : work.themeModes.filter(mode => mode.id === modeId),
    };
}

const [completedVariant, failedVariant] = DesignPanelVariantOutcomesSchema.element.options;
// Strip the contributor draft from Workflow iteration results before publishing the summary.
const panelWorkflowVariantOutcomes = z.array(z.discriminatedUnion('status', [
    completedVariant.extend({ results: z.object(completedVariant.shape.results.shape) }),
    failedVariant,
]));

const improveBestInput = z.strictObject({
    source: DesignPanelImproveInputSchema,
    seed: DesignWorkV1Schema,
    best: DesignPanelImproveBestSchema.optional(),
    baseImage: DesignPanelVariantRefSchema.optional(),
});
const improveBestResult = z.strictObject({
    source: DesignPanelImproveInputSchema,
    best: DesignPanelImproveAuthoringBestSchema,
    saveRevision: designArtifactRevision,
});
const improveDraftInput = improveBestResult.omit({ saveRevision: true }).extend({
    draft: DesignPanelVariantDraftSchema,
});
const improveEvaluationInput = z.strictObject({
    source: DesignPanelImproveInputSchema,
    bestRef: DesignPanelVariantRefSchema.omit({ revision: true }),
    bestRevision: designArtifactRevision,
    /** The version this round is saved on top of. A Run accepted before it was named saves on its best version. */
    saveRevision: designArtifactRevision.optional(),
    bestImage: DesignPanelVariantRefSchema.optional(),
    reviewScene: DesignPanelRenderTargetSchema.pick({ viewportId: true, modeId: true }).extend({
        breakpoints: DesignBreakpointProjectionSchema,
    }).optional(),
    draft: DesignWorkV1Schema,
    title: z.string(),
    decision: z.strictObject({
        value: DesignPanelImproveReviewSchema,
        consumedImageCount: z.number().int().nonnegative(),
    }),
    draftImage: DesignPanelVariantRefSchema.optional(),
});
const improveDraftResult = z.strictObject({
    revision: designArtifactRevision,
    draft: DesignWorkV1Schema,
    title: z.string(),
    frameRevision: z.number().int().positive(),
});
const judgeCapturesInput = z.strictObject({
    captures: DesignPanelJudgeCapturesSchema,
    reviewFrames: DesignPanelJudgeCandidatesResultSchema.shape.reviewFrames,
});

type ReviewFrame = Pick<DesignWorkV1['frames'][string], 'frameId' | 'frameRevision' | 'layerTree'>;

function projectNotePublications({ revision: baseRevision, ...ref }: DesignPanelVariantRef,
    frames: readonly ReviewFrame[], notes: z.infer<typeof DesignPanelNoteSchema>[], basis: DesignPanelImproveReviewBasis) {
    const disclosure = basis === 'rendered' ? undefined : designPanelReviewBasisDisclosure[basis][1];
    return notes.map(({ text, anchor }) => {
        const frame = anchor && frames.find(candidate => candidate.frameId === anchor.frameId);
        const pin = frame && anchor && Object.hasOwn(frame.layerTree.nodes, anchor.nodeId)
            ? { ...anchor, frameRevision: frame.frameRevision } : undefined;
        return prepareCanvasDiscussionMutationV1({
            target: { v: 1, ref, baseRevision, ...pin },
            content: { v: 1, parts: [{ t: 'text', text: disclosure ? `${text}\n\n${disclosure}` : text }] },
        }, ref.serverId).input;
    });
}

function importPanelFrame(html: string, automaticLayerIds?: 'fresh') {
    let styles: DesignStylesV1 = {};
    const layerTree = importDesignHtml(html, { repo: { issue: () => undefined, frameStyles(value) { styles = value; },
        ...(automaticLayerIds ? { automaticLayerIds } : {}) } });
    if (!layerTree.roots.length) {
        throw new PluginError({ code: 'design_invalid_edit', message: 'The draft has no importable layers.' });
    }
    return { layerTree, styles };
}

export const designPanelResultActions = {
    [DESIGN_ACTION_IDS.panelSaveVariant]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelSaveVariant, { key: 'plugins.design.actions.panel.save-variant', fallback: 'Save a design' },
            z.union([variantSaveInput, improveEvaluationInput]), true, async (input, context) => {
                if ('decision' in input) {
                    const { source, bestRef, bestRevision, saveRevision, bestImage, reviewScene, draft, title, decision: { value: decision, consumedImageCount }, draftImage } = input;
                    const basis = consumedImageCount === 0 ? 'structure'
                        : bestImage && draftImage && consumedImageCount === 2 ? 'rendered'
                        : bestImage ? 'best-rendered' : draftImage ? 'draft-rendered' : 'structure';
                    const best = { ref: bestRef, revision: bestRevision, ...(bestImage ? { image: bestImage } : {}) };
                    if (!decision.better) return { ...decision, basis, best: { ...best, ...(saveRevision ? { saveRevision } : {}) } };
                    const { frameRevision: _frameRevision, ...frame } = draft.frames[source.frameId]!;
                    const expectedRevision = saveRevision ?? bestRevision;
                    const saved = await writeDesignFrame({
                        ref: source.ref, expectedRevision, frame, title,
                        ...designImprovementMediaSource(draft, source.frameId, { ref: bestRef, revision: bestRevision }),
                    }, context, async (work, readBreakpoints) => {
                        const { frameId } = source;
                        const savedBreakpoints = reviewScene && await readBreakpoints();
                        if (!pluginJsonValuesEqual(panelImproveFrameEnvironment(draft, frameId, reviewScene?.breakpoints),
                            panelImproveFrameEnvironment(work, frameId, savedBreakpoints))) {
                            conflict(bestRevision, expectedRevision);
                        }
                        if (reviewScene && savedBreakpoints) {
                            const { viewportId, modeId, breakpoints } = reviewScene;
                            const judged = resolveDesignRenderScene(draft, { frameId, frameRevision: _frameRevision, viewportId, modeId }, breakpoints);
                            const prospective = resolveDesignRenderScene(work,
                                { frameId, frameRevision: work.frames[frameId]!.frameRevision, viewportId, modeId }, savedBreakpoints);
                            if (!judged.ok || !prospective.ok || !pluginJsonValuesEqual(judged.viewport, prospective.viewport)) {
                                conflict(bestRevision, expectedRevision);
                            }
                        }
                    });
                    const { artifactId, revision, frameRevision } = z.object({ artifactId: designArtifactRef.shape.artifactId, revision: designArtifactRevision,
                        frameRevision: z.number().int().positive() }).parse(saved);
                    const ref = { serverId: source.ref.serverId, artifactId };
                    return { ...decision, basis, best: { ref, revision, ...(draftImage ? { image: draftImage } : {}) },
                        notePublications: projectNotePublications({ ...ref, revision }, [{ ...frame, frameRevision }], decision.notes, basis),
                    };
                }
                const { title, html, hypothesis, target } = input;
                const serverId = context.accountScope?.serverId;
                if (!serverId) throw new PluginError({ code: 'design_content_unavailable', message: 'The Design Home is unavailable.' });
                const { layerTree, styles } = importPanelFrame(html);
                const frameId = 'variant';
                // A draft follows the first requested frame's placement, including a linked frame's responsive viewports.
                const targetFrame = target.frames[0]!;
                const opened = await openDesignWorkRevision(context, target.ref, target.revision);
                const { work: seed } = opened;
                const sharedBreakpoints = input.sharedBreakpoints === undefined
                    ? await readWorkBaseWidths(context, serverId, opened) : input.sharedBreakpoints;
                const scene = resolveDesignRenderScene(seed, targetFrame, {
                    breakpoints: resolveDesignBreakpoints(sharedBreakpoints ?? undefined), personalBreakpoints: [],
                });
                if (!scene.ok) throw new PluginError({ code: scene.code, message: 'The Panel target frame is unavailable.' });
                const work: DesignWorkV1 = {
                    ...emptyWork,
                    roots: [frameId],
                    nodes: { [frameId]: { kind: 'frame', title, children: [] } },
                    frames: { [frameId]: { frameId, frameRevision: 1, layerTree, stylesheet: '', styles,
                        ...(scene.frame.viewportId ? { viewportId: scene.frame.viewportId } : {}),
                        ...(scene.frame.modeId ? { modeId: scene.frame.modeId } : {}) } },
                    viewports: seed.viewports,
                    themeModes: seed.themeModes,
                    ...(sharedBreakpoints ? { breakpoints: [...sharedBreakpoints] } : {}),
                    ...(seed.designSystem ? { designSystem: seed.designSystem } : {}),
                };
                const scenes = Object.values(work.frames);
                const tokens = work.themeModes.map(mode => mode.tokens);
                const imageIds = collectDesignSceneAssetIds(work);
                const fontFaces = collectDesignFontFaces(opened.media?.fontFaces, scenes, tokens);
                const assetIds = new Set([...imageIds, ...fontFaces.map(face => face.assetId)]);
                const media = assetIds.size ? {
                    assets: new Map([...(opened.media?.assets ?? [])].filter(([id]) => assetIds.has(id))), fontFaces,
                } : undefined;
                const prepared = prepareDesignRepoDraftCopy({ title, draft: { ...work, assets: [...assetIds] }, media });
                const { artifactId, revision } = await createDesignWork(context, {
                    ...prepared, ...await readDesignCopyProject(context, serverId, opened.artifact),
                });
                return { variant: { serverId, artifactId, revision }, frameIds: [frameId], ...(hypothesis ? { hypothesis } : {}) };
            }, { settings: true, confirmation: { title: { key: 'plugins.design.text.saveThisDesignQuestion', fallback: 'Save this design?' },
                body: { key: 'plugins.design.text.itIsSavedToYourHomeAnd', fallback: 'It is saved to your Home and shown on the session’s Board.' }, confirmLabel: { key: 'bundledPlugins.shared.save', fallback: 'Save' },
                inputFields: [{ path: 'title', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'hypothesis', title: { key: 'plugins.design.text.idea', fallback: 'Idea' } }],
                variant: { when: { op: 'truthy', path: 'bestRef' }, title: { key: 'plugins.design.text.saveThisRoundQuestion', fallback: 'Save this round?' },
                    body: { key: 'plugins.design.text.ifTheReviewFoundItBetterIt', fallback: 'If the review found it better, it becomes the design’s next version.' }, confirmLabel: { key: 'bundledPlugins.shared.save', fallback: 'Save' },
                    // The round is written to `source`; `bestRef` only says what it was compared with.
                    inputFields: [{ path: 'source.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'title', title: { key: 'plugins.design.text.nameAfterSaving', fallback: 'Name after saving' } }] } } }),
        resultSchema: designPanelJsonSchema(z.union([DesignPanelCandidateSchema, DesignPanelImproveEvaluationSchema])),
    },
    [DESIGN_ACTION_IDS.panelJudgeCandidates]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelJudgeCandidates, { key: 'plugins.design.actions.panel.judge-candidates', fallback: 'Read available Design panel candidates' },
            z.union([z.strictObject({ variants: panelWorkflowVariantOutcomes }), improveBestInput, improveDraftInput, judgeCapturesInput]), false, async (input, context): Promise<JsonValue> => {
                if ('draft' in input) {
                    const { source, best, draft: { html, title } } = input;
                    const current = best.scene;
                    const frame = current.frames[source.frameId]!;
                    return projectNativeJsonValueForTransport({ title, revision: best.revision, frameRevision: frame.frameRevision, draft: { ...current,
                        nodes: { ...current.nodes, [source.frameId]: { ...current.nodes[source.frameId]!, title } },
                        frames: { ...current.frames, [source.frameId]: { ...frame, stylesheet: retainDesignLockedStylesheet(frame), ...importPanelFrame(html, 'fresh') } },
                    } });
                }
                if ('source' in input) {
                    const { source, seed, best: previous, baseImage } = input;
                    const saved = previous && designPanelVariantRevisionKey({ ...previous.ref, revision: previous.revision })
                        !== designPanelVariantRevisionKey({ ...source.ref, revision: source.revision }) ? previous : undefined;
                    const work = saved
                        ? (await openDesignWorkRevision(context, saved.ref, saved.revision, { includeAssets: false })).work
                        : seed;
                    const scene = projectPanelImproveScene(work, source.frameId);
                    // The chosen version can be an earlier one: the first saved round then becomes the design's newest version.
                    const saveRevision = previous
                        ? previous.saveRevision ?? previous.revision
                        : (await openDesignArtifactRef(context, source.ref)).artifact.revision;
                    const best = previous ?? { ref: source.ref, revision: source.revision, ...(baseImage ? { image: baseImage } : {}) };
                    return projectNativeJsonValueForTransport({ source, best: { ...best, scene }, saveRevision });
                }
                if ('captures' in input) {
                    const captures = input.captures.flatMap(({ results: { captureJudge } }) =>
                        'artifactRef' in captureJudge ? [captureJudge] : []);
                    const imageArtifacts = captures.map(capture => capture.artifactRef);
                    if (!input.reviewFrames) return { imageArtifacts };
                    const frameKey = (variant: DesignPanelVariantRef, frameId: string, frameRevision: number) =>
                        JSON.stringify([designPanelVariantRevisionKey(variant), frameId, frameRevision]);
                    const pictured = new Set(captures.flatMap(({ ref, revision, frameId, frameRevision }) =>
                        frameId === undefined || frameRevision === undefined ? []
                            : [frameKey({ ...ref, revision }, frameId, frameRevision)]));
                    const renderedReviewFrames: typeof input.reviewFrames = [];
                    const structuralReviewFrames: typeof input.reviewFrames = [];
                    for (const { candidate, frames } of input.reviewFrames) {
                        const rendered: typeof frames = [];
                        const structural: typeof frames = [];
                        for (const frame of frames) {
                            const { frameId, frameRevision } = frame;
                            const group = pictured.has(frameKey(candidate.variant, frameId, frameRevision)) ? rendered : structural;
                            group.push(frame);
                        }
                        if (rendered.length) renderedReviewFrames.push({ candidate, frames: rendered });
                        if (structural.length) structuralReviewFrames.push({ candidate, frames: structural });
                    }
                    return { imageArtifacts, renderedReviewFrames, structuralReviewFrames };
                }
                const { variants } = input;
                const home = context.accountScope?.serverId;
                const signal = context.signal;
                async function readFrames({ variant }: z.infer<typeof DesignPanelCandidateSchema>) {
                    signal.throwIfAborted();
                    try {
                        const { revision, ...ref } = variant;
                        return await openDesignWorkRevision(context, ref, revision, { includeAssets: false });
                    } catch (error) {
                        signal.throwIfAborted();
                        if (!isPluginError(error) || !['not_found', 'artifact_not_found', 'artifact_encryption_material_unavailable',
                            'artifact_content_unavailable', 'content_unavailable', 'artifact_revision_unavailable',
                            'design_artifact_approval_required', 'design_content_unavailable', 'design_invalid_snapshot',
                            'design_package_invalid'].includes(error.code)) throw error;
                        return null;
                    }
                }
                const framesByRevision = new Map<string, ReturnType<typeof readFrames>>();
                const admitted = await Promise.all(variants.map(async outcome => {
                    if (outcome.status !== 'completed') return undefined;
                    const candidate = outcome.results.variant;
                    const { variant } = candidate;
                    if (variant.serverId !== home) return undefined;
                    const key = designPanelVariantRevisionKey(variant);
                    let pending = framesByRevision.get(key);
                    if (!pending) {
                        pending = readFrames(candidate);
                        framesByRevision.set(key, pending);
                    }
                    const opened = await pending;
                    if (!opened || !candidate.frameIds.every(frameId => Object.hasOwn(opened.work.frames, frameId))) return undefined;
                    const frames = candidate.frameIds.map(frameId => opened.work.frames[frameId]!);
                    return { candidate, frames, opened };
                }));
                const candidates = admitted.filter(candidate => candidate !== undefined);
                const renderTargets = (await Promise.all(candidates.map(async ({ candidate, frames, opened }) => {
                    const { revision, ...ref } = candidate.variant;
                    const projection = !opened.work.viewports.length && frames.some(frame => frame.viewportId === undefined)
                        ? await readWorkBreakpoints(context, ref.serverId, opened) : undefined;
                    return frames.flatMap(({ frameId, frameRevision }) => {
                        const scene = resolveDesignRenderScene(opened.work, { frameId, frameRevision }, projection);
                        return scene.ok ? [{ ref, revision, frameId, frameRevision, viewportId: scene.viewportId, modeId: scene.modeId }] : [];
                    });
                }))).flat();
                return projectNativeJsonValueForTransport({ renderTargets, ...(candidates.length ? {
                    ...(candidates.length > 1 ? { preferManaged: true } : {}),
                    judgeCandidates: candidates.map(({ candidate: { variant, frameIds } }) => ({ variant, frameIds })),
                    reviewFrames: candidates.map(({ candidate, frames }) => ({ candidate,
                        frames: frames.map(({ frameId, frameRevision, layerTree }) => ({ frameId, frameRevision, layerTree })),
                    })),
                } : {}) });
            }, { settings: true }),
        resultSchema: designPanelJsonSchema(z.union([DesignPanelJudgeCandidatesResultSchema, improveBestResult, improveDraftResult, DesignPanelJudgeImagesResultSchema])),
    },
    [DESIGN_ACTION_IDS.panelSummary]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelSummary, { key: 'plugins.design.actions.panel.summary', fallback: 'Summarize the Design panel' }, z.strictObject({
            variants: panelWorkflowVariantOutcomes,
            judgeOutcomes: DesignPanelJudgeOutcomesSchema,
        }), false, ({ variants, judgeOutcomes: [judgeOutcome] }): JsonValue => {
            if (!judgeOutcome) return { variants };
            if (judgeOutcome.status === 'failed') return { variants, critique: { status: 'failed', reason: judgeOutcome.reason } };
            const { critique, renderJudge, prepareJudge: { judgeCandidates, reviewFrames } } = judgeOutcome.results;
            const remaining = new Set(judgeCandidates?.map(candidate => designPanelVariantRevisionKey(candidate.variant)));
            const unreviewed = variants.flatMap(row => row.status === 'completed'
                && !remaining.has(designPanelVariantRevisionKey(row.results.variant.variant)) ? [row.index] : []);
            if (!critique) return unreviewed.length
                ? { variants, critique: { status: 'failed', reason: 'design_content_unavailable', reviews: [], unreviewed } }
                : { variants };
            const rendered = new Set(critique.consumedImageCount > 0
                ? renderJudge.flatMap(({ results: { captureJudge } }) => 'artifactRef' in captureJudge
                    ? [designPanelVariantRevisionKey({ ...captureJudge.ref, revision: captureJudge.revision })] : [])
                : []);
            const byCandidate = new Map(reviewFrames?.map(({ candidate, frames }) => [designPanelVariantRevisionKey(candidate.variant), frames]));
            const variantIndices = new Map(variants.flatMap(row => row.status === 'completed'
                ? [[designPanelVariantRevisionKey(row.results.variant.variant), row.index] as const] : []));
            const reviews = [];
            for (const { variant, notes } of critique.value.reviews) {
                const key = designPanelVariantRevisionKey(variant);
                const frames = byCandidate.get(key);
                const variantIndex = variantIndices.get(key);
                if (!remaining.delete(key) || !frames || variantIndex === undefined) {
                    return { variants, critique: { status: 'failed', reason: 'invalid_candidate_reference' } };
                }
                const basis = rendered.has(key) ? 'rendered' : 'structure';
                reviews.push({ variant, variantIndex, basis,
                    notes: projectNotePublications(variant, frames, notes, basis).map(note => ({ note, variantIndex })) });
            }
            if (unreviewed.length) {
                const missing = new Set(unreviewed);
                const missed = variants.flatMap(row => row.status === 'completed'
                    && (missing.has(row.index) || remaining.has(designPanelVariantRevisionKey(row.results.variant.variant))) ? [row.index] : []);
                return { variants, critique: { status: 'failed', reason: 'design_content_unavailable', reviews, unreviewed: missed } };
            }
            return { variants, critique: remaining.size === 0
                ? { status: 'completed', reviews }
                : { status: 'failed', reason: 'invalid_output', reviews } };
        }),
        resultSchema: designPanelJsonSchema(DesignPanelSummarySchema),
    },
};
