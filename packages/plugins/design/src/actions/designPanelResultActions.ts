import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { collectDesignFontFaces } from '../artifacts/designFontClosure.js';
import { collectDesignSceneAssetIds, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { prepareDesignRepoDraftCopy } from '../artifacts/designWorkCreation.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { designId, importDesignHtml, type DesignStylesV1 } from '../artifacts/designMarkup.js';
import {
    DesignPanelCandidateSchema,
    DesignPanelJudgeCandidatesResultSchema,
    DesignPanelJudgeOutcomesSchema,
    DesignPanelSummarySchema,
    DesignPanelVariantOutcomesSchema,
    designPanelVariantRevisionKey,
    designPanelJsonSchema,
} from '../workflows/designPanelResults.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { createDesignWork, defineDesignAccountAction, designArtifactRef, designArtifactRevision, emptyWork, openDesignWorkRevision, readWorkBreakpoints } from './designActions.js';

export const DesignPanelVariantDraftSchema = z.strictObject({
    title: z.string().trim().min(1),
    html: z.string().trim().min(1),
});

export const DesignPanelTargetSchema = z.strictObject({
    ref: designArtifactRef.omit({ kind: true }), revision: designArtifactRevision,
    frames: z.array(z.strictObject({ frameId: designId, frameRevision: z.number().int().positive() })).min(1),
});

const variantSaveInput = DesignPanelVariantDraftSchema.extend({
    target: DesignPanelTargetSchema,
});

const [completedVariant, failedVariant] = DesignPanelVariantOutcomesSchema.element.options;
// Strip the contributor draft from Workflow iteration results before publishing the summary.
const panelWorkflowVariantOutcomes = z.array(z.discriminatedUnion('status', [
    completedVariant.extend({ results: z.object(completedVariant.shape.results.shape) }),
    failedVariant,
]));

export const designPanelResultActions = {
    [DESIGN_ACTION_IDS.panelSaveVariant]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelSaveVariant, 'Save Design panel variant',
            variantSaveInput, true, async ({ title, html, target }, context) => {
                const serverId = context.accountScope?.serverId;
                if (!serverId) throw new PluginError({ code: 'design_content_unavailable', message: 'The Design Home is unavailable.' });
                let frameStyles: DesignStylesV1 = {};
                const layerTree = importDesignHtml(html, { repo: {
                    issue: () => undefined,
                    frameStyles(value) { frameStyles = value; },
                } });
                if (!layerTree.roots.length) {
                    throw new PluginError({ code: 'design_invalid_edit', message: 'The variant draft has no importable layers.' });
                }
                const frameId = 'variant';
                // A draft is one frame; use the first requested frame's rendering environment.
                const targetFrame = target.frames[0]!;
                const opened = await openDesignWorkRevision(context, target.ref, target.revision);
                const { work: seed, artifact: { header } } = opened;
                const { breakpoints } = await readWorkBreakpoints(context, serverId, opened);
                const scene = resolveDesignRenderScene(seed, targetFrame, { breakpoints, personalBreakpoints: [] });
                if (!scene.ok) throw new PluginError({ code: scene.code, message: 'The Panel target frame is unavailable.' });
                const work: DesignWorkV1 = {
                    ...emptyWork,
                    roots: [frameId],
                    nodes: { [frameId]: { kind: 'frame', title, children: [] } },
                    frames: { [frameId]: { frameId, frameRevision: 1, layerTree, stylesheet: '', styles: frameStyles,
                        viewportId: scene.viewportId, ...(scene.frame.modeId ? { modeId: scene.frame.modeId } : {}) } },
                    viewports: [seed.viewports.find(viewport => viewport.id === scene.viewportId)
                        ?? { id: scene.viewportId, name: 'Panel', ...scene.viewport }],
                    themeModes: seed.themeModes, breakpoints: [...breakpoints],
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
                    ...prepared,
                    ...(typeof header.projectKey === 'string' ? { projectKey: header.projectKey } : {}),
                    ...(typeof header.projectSourceId === 'string' ? { projectSourceId: header.projectSourceId } : {}),
                });
                return { variant: { serverId, artifactId, revision }, frameIds: [frameId] };
            }, { surfaces: ['agent'], settings: true }),
        resultSchema: designPanelJsonSchema(DesignPanelCandidateSchema),
    },
    [DESIGN_ACTION_IDS.panelJudgeCandidates]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelJudgeCandidates, 'Read available Design panel candidates',
            z.strictObject({ variants: panelWorkflowVariantOutcomes }), false, async ({ variants }, context) => {
                const home = context.accountScope?.serverId;
                const signal = context.signal;
                async function readFrames({ variant }: z.infer<typeof DesignPanelCandidateSchema>) {
                    signal.throwIfAborted();
                    try {
                        const { revision, ...ref } = variant;
                        const { work } = await openDesignWorkRevision(context, ref, revision, { includeAssets: false });
                        return new Set(Object.keys(work.frames));
                    } catch (error) {
                        signal.throwIfAborted();
                        if (!isPluginError(error) || !['artifact_not_found', 'artifact_encryption_material_unavailable',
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
                    const frameIds = await pending;
                    return frameIds && candidate.frameIds.every(frameId => frameIds.has(frameId)) ? candidate : undefined;
                }));
                const candidates = admitted.filter(candidate => candidate !== undefined);
                const result: JsonValue = candidates.length ? { judgeCandidates: candidates } : {};
                return result;
            }),
        resultSchema: designPanelJsonSchema(DesignPanelJudgeCandidatesResultSchema),
    },
    [DESIGN_ACTION_IDS.panelSummary]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelSummary, 'Summarize the Design panel', z.strictObject({
            variants: panelWorkflowVariantOutcomes,
            judgeOutcomes: DesignPanelJudgeOutcomesSchema,
        }), false, ({ variants, judgeOutcomes: [judgeOutcome] }): JsonValue => {
            if (!judgeOutcome) return { variants };
            if (judgeOutcome.status === 'failed') return { variants, critique: { status: 'failed', reason: judgeOutcome.reason } };
            const { critique, prepareJudge: { judgeCandidates } } = judgeOutcome.results;
            if (!judgeCandidates || !critique) return { variants };
            const remaining = new Set(judgeCandidates.map(candidate => designPanelVariantRevisionKey(candidate.variant)));
            if (![...critique.ranking.map(entry => entry.variant), ...critique.missing].every(ref => remaining.delete(designPanelVariantRevisionKey(ref)))) {
                return { variants, critique: { status: 'failed', reason: 'invalid_candidate_reference' } };
            }
            return { variants, critique: { status: 'completed', ...critique } };
        }),
        resultSchema: designPanelJsonSchema(DesignPanelSummarySchema),
    },
};
