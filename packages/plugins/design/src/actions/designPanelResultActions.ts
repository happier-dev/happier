import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { importDesignHtml } from '../artifacts/designMarkup.js';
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
import { createDesignWork, defineDesignAccountAction, emptyWork, openDesignWorkRevision } from './designActions.js';

export const DesignPanelVariantDraftSchema = z.strictObject({
    title: z.string().trim().min(1),
    html: z.string().trim().min(1),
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
            DesignPanelVariantDraftSchema, true, async ({ title, html }, context) => {
                const serverId = context.accountScope?.serverId;
                if (!serverId) throw new PluginError({ code: 'design_content_unavailable', message: 'The Design Home is unavailable.' });
                const layerTree = importDesignHtml(html);
                if (!layerTree.roots.length) {
                    throw new PluginError({ code: 'design_invalid_edit', message: 'The variant draft has no importable layers.' });
                }
                const frameId = 'variant';
                const { artifactId, revision } = await createDesignWork(context, {
                    title,
                    work: {
                        ...emptyWork,
                        roots: [frameId],
                        nodes: { [frameId]: { kind: 'frame', title, children: [] } },
                        frames: { [frameId]: { frameId, frameRevision: 1, layerTree, stylesheet: '', styles: {} } },
                    },
                });
                return { variant: { serverId, artifactId, revision }, frameIds: [frameId] };
            }, { surfaces: ['agent'] }),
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
