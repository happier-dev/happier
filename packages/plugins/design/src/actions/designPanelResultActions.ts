import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';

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
import { defineDesignAccountAction, openDesignWorkRevision } from './designActions.js';

export const designPanelResultActions = {
    [DESIGN_ACTION_IDS.panelJudgeCandidates]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelJudgeCandidates, 'Read available Design panel candidates',
            z.strictObject({ variants: DesignPanelVariantOutcomesSchema }), false, async ({ variants }, context) => {
                const home = context.accountScope?.serverId;
                const signal = context.signal;
                const candidates: z.infer<typeof DesignPanelCandidateSchema>[] = [];
                const framesByRevision = new Map<string, ReadonlySet<string> | null>();
                for (const outcome of variants) {
                    if (outcome.status !== 'completed') continue;
                    const candidate = outcome.results.variant;
                    const { variant } = candidate;
                    if (variant.serverId !== home) continue;
                    signal.throwIfAborted();
                    const key = designPanelVariantRevisionKey(variant);
                    let frameIds = framesByRevision.get(key);
                    if (frameIds === undefined) {
                        try {
                            const { revision, ...ref } = variant;
                            const { work } = await openDesignWorkRevision(context, ref, revision);
                            frameIds = new Set(Object.keys(work.frames));
                        } catch (error) {
                            signal.throwIfAborted();
                            if (!isPluginError(error) || !['artifact_not_found', 'artifact_encryption_material_unavailable',
                                'artifact_content_unavailable', 'content_unavailable', 'artifact_revision_unavailable',
                                'design_artifact_approval_required', 'design_content_unavailable', 'design_invalid_snapshot',
                                'design_package_invalid'].includes(error.code)) throw error;
                            frameIds = null;
                        }
                        framesByRevision.set(key, frameIds);
                    }
                    if (frameIds && candidate.frameIds.every(frameId => frameIds.has(frameId))) candidates.push(candidate);
                }
                const result: JsonValue = candidates.length ? { judgeCandidates: candidates } : {};
                return result;
            }),
        resultSchema: designPanelJsonSchema(DesignPanelJudgeCandidatesResultSchema),
    },
    [DESIGN_ACTION_IDS.panelSummary]: {
        ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelSummary, 'Summarize the Design panel', z.strictObject({
            variants: DesignPanelVariantOutcomesSchema,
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
