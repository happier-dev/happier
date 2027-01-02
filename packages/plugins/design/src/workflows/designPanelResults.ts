import { z } from 'zod';
import type { $ZodType } from 'zod/v4/core';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { PluginJsonSchemaV2Schema } from '@happier-dev/plugin-sdk/manifest';
import { designActionJsonSchema } from '../actions/designActionJsonSchema.js';
import { WorkflowRunIdV1Schema } from '@happier-dev/plugin-sdk/automations';
import { DiscussionCreateInputV1Schema, WorkflowInvocationListResultV1Schema } from '@happier-dev/plugin-sdk/actions';

import { collectDesignFontFamilies, designFrameFontTokens } from '../artifacts/designFontClosure.js';
import { DesignBreakpointProjectionSchema } from '../artifacts/designSystemV1.js';
import { designId, DesignLayerTreeV1Schema } from '../artifacts/designMarkup.js';
import { collectDesignFrameAssetIds, DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';

export const DesignExplorationModeSchema = z.enum(['approaches', 'styles']);
export type DesignExplorationMode = z.infer<typeof DesignExplorationModeSchema>;
export const DEFAULT_DESIGN_EXPLORATION_MODE: DesignExplorationMode = 'approaches';
export const DesignPanelPreviousSchema = z.strictObject({
    runId: WorkflowRunIdV1Schema,
    round: z.number().int().positive(),
    recoveryRunId: z.optional(WorkflowRunIdV1Schema),
    editBrief: z.literal(true).optional(),
});
export type DesignPanelPrevious = z.infer<typeof DesignPanelPreviousSchema>;

export const DesignPanelVariantRefSchema = z.strictObject({
    serverId: designId, artifactId: designId, revision: ArtifactRevisionV1Schema,
});

export type DesignPanelVariantRef = z.infer<typeof DesignPanelVariantRefSchema>;

export function designPanelVariantRevisionKey({ serverId, artifactId, revision }: DesignPanelVariantRef): string {
    return JSON.stringify([serverId, artifactId, revision.headerVersion, revision.bodyVersion]);
}

export const DesignPanelCandidateSchema = z.strictObject({
    variant: DesignPanelVariantRefSchema,
    frameIds: z.array(designId).min(1),
    hypothesis: z.string().trim().min(1).optional(),
});

export const DesignPanelNoteSchema = z.strictObject({
    text: z.string().trim().min(1),
    anchor: z.strictObject({ frameId: designId, nodeId: designId }).optional(),
});

export const DesignPanelJudgeNotesSchema = z.strictObject({
    reviews: z.array(z.strictObject({ variant: DesignPanelVariantRefSchema, notes: z.array(DesignPanelNoteSchema) })),
});

/** One Judge note as the Discussion create Action takes it. Named so declaration emit can refer to it. */
export interface DesignNotePublication extends z.output<typeof DiscussionCreateInputV1Schema> {}
const notePublication: $ZodType<DesignNotePublication> = DiscussionCreateInputV1Schema;

const designPanelAcceptedReviews = z.array(z.strictObject({
    variant: DesignPanelVariantRefSchema,
    basis: z.enum(['rendered', 'structure']),
    variantIndex: z.number().int().nonnegative(),
    notes: z.array(z.strictObject({ note: notePublication, variantIndex: z.number().int().nonnegative() })),
}));

export const DesignPanelVariantOutcomesSchema = z.array(z.discriminatedUnion('status', [
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('completed'),
        results: z.strictObject({ variant: DesignPanelCandidateSchema }) }),
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('failed'), reason: z.string() }),
]));

export const DesignPanelRenderTargetSchema = z.strictObject({
    ref: DesignPanelVariantRefSchema.omit({ revision: true }), revision: ArtifactRevisionV1Schema,
    frameId: designId, frameRevision: z.number().int().positive(), viewportId: designId, modeId: designId,
});

export const DesignPanelImproveInputSchema = DesignPanelRenderTargetSchema.pick({ ref: true, revision: true, frameId: true }).extend({
    rounds: z.number().int().positive().default(3),
});

export const DesignPanelImproveEngineLabelsSchema = z.strictObject({ improve: z.string().min(1), judge: z.string().min(1) });
export type DesignPanelImproveEngineLabels = z.infer<typeof DesignPanelImproveEngineLabelsSchema>;

export const DesignPanelImproveReviewSchema = z.strictObject({
    decision: z.enum(['continue', 'done']),
    better: z.boolean(),
    reason: z.string().trim().min(1),
    notes: z.array(DesignPanelNoteSchema),
});

export const DesignPanelImproveBestSchema = z.strictObject({
    ref: DesignPanelVariantRefSchema.omit({ revision: true }),
    revision: ArtifactRevisionV1Schema,
    image: DesignPanelVariantRefSchema.optional(),
    /** The recorded save basis carried by a rejected round. */
    saveRevision: z.optional(ArtifactRevisionV1Schema),
});

/** A draft can need images or fonts from the exact revision it was drawn on. */
export function designImprovementMediaSource(draft: DesignWorkV1, frameId: string,
    origin: Pick<z.infer<typeof DesignPanelImproveBestSchema>, 'ref' | 'revision'>) {
    const frame = draft.frames[frameId];
    return frame && (collectDesignFrameAssetIds(frame).length
        || collectDesignFontFamilies([frame], designFrameFontTokens(undefined, draft.themeModes)).size)
        ? { fontSource: origin } : {};
}

/** The one transient exact Work opened for the next authoring and Judge pass. */
export const DesignPanelImproveAuthoringBestSchema = DesignPanelImproveBestSchema.extend({
    scene: DesignWorkV1Schema,
});

const designPanelImproveReviewProjection = DesignPanelImproveReviewSchema.extend({
    basis: z.enum(['rendered', 'structure', 'draft-rendered', 'best-rendered']),
});
export type DesignPanelImproveReviewBasis = z.output<typeof designPanelImproveReviewProjection.shape.basis>;

export function designImprovementReviewBasis(consumedImageCount: number, bestImage: boolean, draftImage: boolean): DesignPanelImproveReviewBasis {
    if (consumedImageCount === 0) return 'structure';
    if (bestImage && draftImage && consumedImageCount === 2) return 'rendered';
    return bestImage ? 'best-rendered' : draftImage ? 'draft-rendered' : 'structure';
}

export const designPanelReviewBasisDisclosure = {
    structure: ['plugins.design.ui.noRendererWasAvailableSo', 'No renderer was available, so it read the markup, not the rendering.'],
    'draft-rendered': ['plugins.design.ui.draftRenderedBestStructure', 'It saw this round as a picture, but only the structure of the best design before it.'],
    'best-rendered': ['plugins.design.ui.bestRenderedDraftStructure', 'It saw the best design before this round as a picture, but only the structure of this round.'],
} as const satisfies Record<Exclude<DesignPanelImproveReviewBasis, 'rendered'>, readonly [string, string]>;

export const DesignPanelImproveEvaluationSchema = designPanelImproveReviewProjection.extend({
    best: DesignPanelImproveBestSchema,
    notePublications: z.array(notePublication).optional(),
});
// Stored results are historical input. Deliberately strip fields beyond the projection,
// including the pre-compact `best.scene` payload retained by earlier rounds.
export const designPanelImproveEvaluationProjection = z.object({
    ...designPanelImproveReviewProjection.shape,
    best: z.object(DesignPanelImproveBestSchema.pick({ revision: true, saveRevision: true }).shape),
});

export const DESIGN_PANEL_IMPROVE_SEED_ID = 'seed';
export const DESIGN_PANEL_IMPROVE_LOOP_ID = 'improveRounds';
export const DESIGN_PANEL_IMPROVE_DRAFT_ID = 'improveDraft';
export const DESIGN_PANEL_PREPARE_DRAFT_ID = 'prepareDraft';
export const DESIGN_PANEL_IMPROVE_JUDGE_ID = 'improveJudge';
export const DESIGN_PANEL_KEEP_BEST_ID = 'keepBest';
export const designPanelPublishJudgeNoteBlockId = 'publishJudgeNote';

type ImprovementFailure = Readonly<{ code: string; message?: string }>;
type NotePublicationFailure = Readonly<{ reason: ImprovementFailure; firstNote: number }>;

const designImproveSeedScene = z.object({
    renderTarget: DesignPanelRenderTargetSchema.pick({ viewportId: true, modeId: true }),
    breakpointProjection: DesignBreakpointProjectionSchema,
});
type DesignImproveSeedScene = z.output<typeof designImproveSeedScene>;

type ImprovementRound = Readonly<{ round: number }> & (
    | Readonly<{ status: 'running'; startedAt: string; reason?: ImprovementFailure }>
    | Readonly<{ status: 'failed'; reason: { code: string; message?: string }; reviewFailed?: true }>
    | Readonly<{ status: 'saved'; revision: z.infer<typeof ArtifactRevisionV1Schema>; review?: z.infer<typeof designPanelImproveReviewProjection>; publicationFailure?: NotePublicationFailure; publicationPause?: NotePublicationFailure; publishedNoteCount?: number; scene?: DesignImproveSeedScene }>
    | Readonly<{ status: 'rejected'; baseRevision: z.infer<typeof ArtifactRevisionV1Schema>; draft: z.infer<typeof DesignWorkV1Schema>;
        review: z.infer<typeof designPanelImproveReviewProjection>; saveFailure?: ImprovementFailure; scene?: DesignImproveSeedScene }>
);

type ImprovementInvocation = NonNullable<ReturnType<typeof WorkflowInvocationListResultV1Schema.parse>['invocationDetails']>[number];
type ImprovementFact = Readonly<{ kind: 'seed'; scene: DesignImproveSeedScene }>
    | Readonly<{ kind: 'runFailed'; reason: ImprovementFailure }> | Readonly<{ kind: 'runPaused'; reason: ImprovementFailure }> | (Readonly<{ round: number }> & (
    | Readonly<{ kind: 'started'; startedAt: string; reason?: ImprovementFailure }>
    | Readonly<{ kind: 'draft'; draft: z.infer<typeof DesignWorkV1Schema> }>
    /** `reviewFailed`: the round was drawn, and its Judge failed. */
    | Readonly<{ kind: 'failed'; reason: ImprovementFailure; reviewFailed?: true }>
    | Readonly<{ kind: 'publicationCompleted'; note: number }>
    | (Readonly<{ kind: 'publicationFailed' | 'publicationPaused' }> & NotePublicationFailure)
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'evaluated'; best: z.infer<typeof designPanelImproveEvaluationProjection.shape.best>; review: z.infer<typeof designPanelImproveReviewProjection>; saveFailure?: ImprovementFailure }>
));

const designPanelPreparedDraft = z.object({ draft: DesignWorkV1Schema });
const designPanelAttemptedSave = z.object({
    bestRevision: ArtifactRevisionV1Schema, saveRevision: z.optional(ArtifactRevisionV1Schema),
    bestImage: DesignPanelVariantRefSchema.optional(), draftImage: DesignPanelVariantRefSchema.optional(),
    decision: z.object({ value: DesignPanelImproveReviewSchema, consumedImageCount: z.number().int().nonnegative() }),
});

/** Parse an invocation when its retained content arrives. Redrawing the card never parses it again. */
export function readDesignImprovementFact(runId: string, { index, progress }: ImprovementInvocation): ImprovementFact | undefined {
    if (index.runId !== runId) return;
    const { blockId, scope: [iteration, publication] } = progress.invocationPath;
    const failure = index.lifecycle === 'failed' ? progress.reason : undefined;
    const pause = index.lifecycle === 'needs_attention' || index.lifecycle === 'outcome_uncertain';
    if (iteration?.kind !== 'iteration' || iteration.blockId !== DESIGN_PANEL_IMPROVE_LOOP_ID) {
        if (!iteration && blockId === DESIGN_PANEL_IMPROVE_SEED_ID && index.lifecycle === 'completed') {
            const scene = designImproveSeedScene.safeParse(progress.result);
            if (scene.success) return { kind: 'seed', scene: scene.data };
        }
        if (failure && !iteration && blockId !== DESIGN_PANEL_IMPROVE_LOOP_ID) return { kind: 'runFailed', reason: failure };
        if (pause && progress.reason && !iteration && blockId !== DESIGN_PANEL_IMPROVE_LOOP_ID) {
            return { kind: 'runPaused', reason: progress.reason };
        }
        return;
    }
    const round = iteration.index + 1;
    if (failure) {
        if (blockId === designPanelPublishJudgeNoteBlockId && publication?.kind === 'iteration') {
            return { round, kind: 'publicationFailed', reason: failure, firstNote: publication.index };
        }
        if (blockId === DESIGN_PANEL_KEEP_BEST_ID && progress.execution?.kind === 'action') {
            const admitted = designPanelAttemptedSave.safeParse(progress.execution.input);
            if (admitted.success) {
                const { bestRevision, saveRevision, bestImage, draftImage, decision } = admitted.data;
                return { round, kind: 'evaluated', best: { revision: bestRevision, saveRevision }, saveFailure: failure,
                    review: { ...decision.value, basis: designImprovementReviewBasis(decision.consumedImageCount, Boolean(bestImage), Boolean(draftImage)) } };
            }
        }
        return { round, kind: 'failed', reason: failure,
            ...(blockId === DESIGN_PANEL_IMPROVE_JUDGE_ID ? { reviewFailed: true as const } : {}) };
    }
    if (blockId === DESIGN_PANEL_IMPROVE_LOOP_ID && index.lifecycle === 'cancelled') return { round, kind: 'cancelled' };
    if (pause) {
        if (progress.reason && blockId === designPanelPublishJudgeNoteBlockId && publication?.kind === 'iteration') {
            return { round, kind: 'publicationPaused', reason: progress.reason, firstNote: publication.index };
        }
        return { round, kind: 'started', startedAt: index.createdAt, reason: progress.reason };
    }
    if (blockId === DESIGN_PANEL_IMPROVE_DRAFT_ID
        && (index.lifecycle === 'admitting' || index.lifecycle === 'running' || index.lifecycle === 'completed')) {
        return { round, kind: 'started', startedAt: index.createdAt };
    }
    if (index.lifecycle !== 'completed') return;
    if (blockId === designPanelPublishJudgeNoteBlockId && publication?.kind === 'iteration') {
        return { round, kind: 'publicationCompleted', note: publication.index };
    }
    if (blockId === DESIGN_PANEL_PREPARE_DRAFT_ID) {
        const draft = designPanelPreparedDraft.safeParse(progress.result);
        if (draft.success) return { round, kind: 'draft', draft: draft.data.draft };
    }
    if (blockId === DESIGN_PANEL_KEEP_BEST_ID) {
        const evaluated = designPanelImproveEvaluationProjection.safeParse(progress.result);
        if (evaluated.success) {
            const { best, ...review } = evaluated.data;
            return { round, kind: 'evaluated', best, review };
        }
    }
}

/** Every finished round keeps its own saved revision or unsaved draft. */
export function projectDesignImprovementFacts(revision: z.infer<typeof ArtifactRevisionV1Schema>, facts: Iterable<ImprovementFact | undefined>) {
    const rounds = new Map<number, ImprovementRound>([[0, { round: 0, status: 'saved', revision }]]);
    const drafts = new Map<number, z.infer<typeof DesignWorkV1Schema>>();
    const cancelled = new Set<number>();
    const evaluations: Extract<ImprovementFact, { kind: 'evaluated' }>[] = [];
    const pausedPublications = new Map<number, NotePublicationFailure>();
    const failedPublications = new Map<number, NotePublicationFailure>();
    const publishedNoteCounts = new Map<number, number>();
    let lastStartedRound = 0;
    let bestRevision = revision;
    let saveRevision = revision;
    let scene: DesignImproveSeedScene | undefined;
    let failure: ImprovementFailure | undefined;
    let pause: ImprovementFailure | undefined;
    for (const fact of facts) {
        if (!fact) continue;
        if (fact.kind === 'seed') {
            scene = fact.scene;
            continue;
        }
        if (fact.kind === 'runFailed') {
            failure = fact.reason;
            continue;
        }
        if (fact.kind === 'runPaused') {
            pause = fact.reason;
            continue;
        }
        const { round } = fact;
        lastStartedRound = Math.max(lastStartedRound, round);
        switch (fact.kind) {
            case 'started': {
                const current = rounds.get(round);
                if (!current || (current.status === 'running' && !current.reason && fact.reason)) {
                    rounds.set(round, { round, status: 'running', startedAt: current?.startedAt ?? fact.startedAt, reason: fact.reason });
                }
                break;
            }
            case 'draft':
                drafts.set(round, fact.draft);
                break;
            case 'failed':
                // The loop around a failed Judge fails too. The Judge's own reason is the one to show.
                if (!fact.reviewFailed && rounds.get(round)?.status === 'failed') break;
                rounds.set(round, { round, status: 'failed', reason: fact.reason, ...(fact.reviewFailed ? { reviewFailed: true as const } : {}) });
                break;
            case 'publicationCompleted':
                // Publication is sequential and stops on failure, so this is a confirmed prefix.
                publishedNoteCounts.set(round, Math.max(publishedNoteCounts.get(round) ?? 0, fact.note + 1));
                break;
            case 'publicationPaused':
                pausedPublications.set(round, fact);
                break;
            case 'publicationFailed':
                failedPublications.set(round, fact);
                break;
            case 'cancelled':
                cancelled.add(round);
                break;
            case 'evaluated':
                evaluations.push(fact);
                break;
        }
    }
    for (const { round, best, review, saveFailure } of evaluations.sort((a, b) => a.round - b.round)) {
        bestRevision = best.revision;
        saveRevision = best.saveRevision ?? bestRevision;
        const draft = drafts.get(round);
        const publicationFailure = failedPublications.get(round);
        const publicationPause = cancelled.has(round) ? undefined : pausedPublications.get(round);
        if (saveFailure && !draft) {
            rounds.set(round, { round, status: 'failed', reason: saveFailure });
        } else if (review.better && !saveFailure) rounds.set(round, { round, status: 'saved', revision: bestRevision, review,
            publishedNoteCount: publishedNoteCounts.get(round) ?? 0,
            ...(publicationFailure ? { publicationFailure } : {}), ...(publicationPause ? { publicationPause } : {}), ...(scene ? { scene } : {}) });
        else if (draft) rounds.set(round, { round, status: 'rejected', baseRevision: bestRevision, draft, review, ...(saveFailure ? { saveFailure } : {}), ...(scene ? { scene } : {}) });
    }
    return { bestRevision, saveRevision, lastStartedRound, ...(failure ? { failure } : {}), ...(pause ? { pause } : {}), rounds: [...rounds.values()].filter(row => row.status !== 'running' || !cancelled.has(row.round))
        .sort((a, b) => a.round - b.round) };
}

export function projectDesignImprovementRounds(args: Readonly<{
    runId: string;
    revision: z.infer<typeof ArtifactRevisionV1Schema>;
    invocations: readonly ImprovementInvocation[];
}>) {
    return projectDesignImprovementFacts(args.revision, args.invocations.map(detail => readDesignImprovementFact(args.runId, detail)));
}

const designReviewFrames = z.array(z.strictObject({ candidate: DesignPanelCandidateSchema,
    frames: z.array(z.object({ frameId: designId, frameRevision: z.number().int().positive(),
        layerTree: DesignLayerTreeV1Schema })),
}));

export const DesignPanelJudgeCandidatesResultSchema = z.strictObject({
    judgeCandidates: z.array(DesignPanelCandidateSchema).min(1).optional(),
    renderTargets: z.array(DesignPanelRenderTargetSchema).optional(),
    reviewFrames: designReviewFrames.optional(),
    preferManaged: z.literal(true).optional(),
});

export const DesignPanelJudgeCapturesSchema = z.array(z.object({
    index: z.number().int().nonnegative(), status: z.literal('completed'),
    results: z.object({ captureJudge: z.union([
        z.object({
            ...DesignPanelRenderTargetSchema.pick({ ref: true, revision: true }).shape,
            frameId: z.optional(DesignPanelRenderTargetSchema.shape.frameId),
            frameRevision: z.optional(DesignPanelRenderTargetSchema.shape.frameRevision),
            artifactRef: DesignPanelVariantRefSchema,
        }),
        z.object({ unavailable: z.string() }),
    ]) }),
}));

export const DesignPanelJudgeImagesResultSchema = z.strictObject({
    imageArtifacts: z.array(DesignPanelVariantRefSchema),
    renderedReviewFrames: designReviewFrames.optional(),
    structuralReviewFrames: designReviewFrames.optional(),
});

export const DesignPanelJudgeOutcomesSchema = z.array(z.discriminatedUnion('status', [
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('completed'),
        results: z.object({ prepareJudge: DesignPanelJudgeCandidatesResultSchema,
            renderJudge: DesignPanelJudgeCapturesSchema,
            critique: z.strictObject({ value: DesignPanelJudgeNotesSchema,
                consumedImageCount: z.number().int().nonnegative() }).optional() }) }),
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('failed'), reason: z.string() }),
])).max(1);

export const DesignPanelSummarySchema = z.strictObject({
    variants: DesignPanelVariantOutcomesSchema,
    critique: z.union([
        z.strictObject({ status: z.literal('completed'), reviews: designPanelAcceptedReviews }),
        z.strictObject({ status: z.literal('failed'), reason: z.string(), reviews: designPanelAcceptedReviews.optional(),
            unreviewed: z.array(z.number().int().nonnegative()).optional() }),
    ]).optional(),
});

export const DesignPanelVariantDraftSchema = z.strictObject({
    title: z.string().trim().min(1),
    html: z.string().trim().min(1),
    hypothesis: DesignPanelCandidateSchema.shape.hypothesis.unwrap(),
});

export const designPanelJsonSchema = (schema: z.ZodType) => PluginJsonSchemaV2Schema.parse(
    designActionJsonSchema(schema),
);
