import { isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineComposerAttachment, isRecord } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { CanvasEditDecisionInputV1Schema, CanvasEditProposeInputV1Schema,
    prepareCanvasDiscussionMutationV1, type PrepareCanvasEditCandidateV1 } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { z } from 'zod';

import { DESIGN_ACTION_IDS as ids, designActionName } from './designActionIds.js';
import { conflict, decodeDesignWorkContent, defineDesignAccountAction, designActionJsonSchema, openDesignArtifactRef } from './designActions.js';
import { groupDesignProposalOperations, startsDesignDiscussion } from './designCommentActions.js';
import { settleDesignBuildChange } from './designBuildActions.js';
import { DesignProposalCreateInputSchema, DesignProposalCreateResultSchema, type DesignProposalDecisionResultSchema } from './designProposalContracts.js';
import { requireEditableDesignArtifact } from '../artifacts/designRepoBuildSource.js';
import { DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import { DesignImprovementRoundIdentitySchema, type DesignImprovementRoundIdentity } from '../ui/designDisplayedRevision.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignLayerEditV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';

const refinementSelection = z.strictObject({
    frameId: designId,
    target: CanvasEditProposeInputV1Schema.shape.target,
    selection: z.array(designId).min(1),
    parentMessageRef: CanvasEditProposeInputV1Schema.shape.parentMessageRef,
    round: DesignImprovementRoundIdentitySchema.optional(),
});

const refinementInstruction = `Use the published “Propose a change” command. If unavailable, read the design with ${designActionName(ids.read)} for its layer ids, use ${designActionName(ids.proposalsCreate)} on the attached target and ask the person to reopen Refine. Propose edits without applying them directly and summarize the change without quoting the request.`;

export const DESIGN_REFINEMENT_ATTACHMENT = defineComposerAttachment({
    title: { key: 'plugins.design.text.designSelection', fallback: 'Design selection' },
    icon: 'preview',
    cardinality: 'one',
    display: { kind: 'badge' },
    value: {
        parse: value => refinementSelection.parse(value),
        safeParse: value => refinementSelection.safeParse(value),
        jsonSchema: designActionJsonSchema(refinementSelection),
    },
    runtime: {
        async resolveForDispatch({ attachments }) {
            return {
                attachments: attachments.map(({ instanceId, value }) => ({
                    instanceId, status: 'ready' as const, instruction: refinementInstruction, context: JSON.stringify(value),
                })),
            };
        },
    },
});

export async function proposeCanvasEdit(input: z.infer<typeof CanvasEditProposeInputV1Schema>,
    context: PluginAccountActionContext, summary?: { designName?: string; round?: DesignImprovementRoundIdentity }) {
    const mutation = prepareCanvasDiscussionMutationV1(input, context.accountScope?.serverId ?? '');
    const child = parsePluginHostActionInvocation(mutation.actionId, mutation.input);
    const result = await context.services.actions.execute(child.actionId, child.input, { signal: context.signal });
    if (!summary || isPluginActionApprovalRequestCreated(result) || !isRecord(result)) return projectNativeJsonValueForTransport(result);
    const designName = summary.designName?.trim() || 'Design';
    const changeCount = groupDesignProposalOperations(input.operations, input.target.nodeId).size;
    return projectNativeJsonValueForTransport({ ...result, designName, changeCount, ...(summary.round ? { round: summary.round } : {}) });
}

type CanvasEditCandidateArgs = Parameters<PrepareCanvasEditCandidateV1>;

/** The Work with the proposed edit applied. Says why when the edit doesn't fit the design. */
function applyCanvasEdit(proposal: Pick<CanvasEditCandidateArgs[0], 'target' | 'operations'>, artifact: CanvasEditCandidateArgs[1],
    bytes: CanvasEditCandidateArgs[2], options: Parameters<typeof decodeDesignWorkContent>[2]) {
    requireEditableDesignArtifact(artifact.header);
    const { work, media } = decodeDesignWorkContent(artifact, bytes, options);
    const { target } = proposal;
    const frame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
    if (!frame || frame.frameRevision !== target.frameRevision || !Object.hasOwn(frame.layerTree.nodes, target.nodeId)
        // A frame without a viewport or mode of its own shows in each; the target then says where it was looked at.
        || (target.viewportId !== undefined && frame.viewportId !== undefined && frame.viewportId !== target.viewportId)
        || (target.modeId !== undefined && frame.modeId !== undefined && frame.modeId !== target.modeId)) {
        conflict(target.baseRevision, artifact.revision, frame?.frameRevision);
    }
    const operations = DesignLayerEditV1Schema.array().safeParse(proposal.operations);
    if (!operations.success) throw new PluginError({ code: 'design_invalid_edit', message: 'The proposed edit has invalid layer operations.' });
    const edited = editDesignWorkLayers(work, target.frameId, operations.data, artifact.revision.bodyVersion + 1);
    const parsed = DesignWorkV1Schema.safeParse(edited.work);
    if (!parsed.success) throw new PluginError({ code: 'design_invalid_edit', message: 'The proposed edit has invalid scene references.' });
    return { work: parsed.data, media };
}

export const prepareCanvasEditCandidate: PrepareCanvasEditCandidateV1 = (proposal, artifact, bytes) => {
    const { work, media } = applyCanvasEdit(proposal, artifact, bytes, { prepareSnapshotRewrite: true });
    const snapshot = JSON.stringify(work);
    return media?.rewriteSnapshot ? { mime: DESIGN_PACKAGE_MIME_V1, bytes: media.rewriteSnapshot(snapshot) } : snapshot;
};

async function* designBuildProposalSources({ message, readParent }: NonNullable<CanvasEditCandidateArgs[3]>) {
    const targetOf = (row: typeof message) => {
        if (!row.content) throw new PluginError({ code: 'discussion_content_unavailable' });
        if ('kind' in row.content && row.content.kind === 'canvas_edit_proposal') {
            const { baseRevision, ...target } = row.content.proposal.target;
            return { ...target, bodyVersion: baseRevision.bodyVersion };
        }
    };
    let current = message;
    while (current.producerV1?.kind === 'agent') {
        const { sessionId, sourceSession } = current.producerV1;
        if (sourceSession?.sourceInputId) {
            yield { sourceSessionId: sourceSession.sourceSessionId, sourceInputId: sourceSession.sourceInputId };
        }
        // Studio requests a revision as a direct reply from the same authoring Session to the same drawing target.
        const parent = await readParent(current);
        if (!parent) return;
        if (!parent.ok) throw new PluginError({ code: parent.errorCode, message: parent.error });
        const producer = parent.message.producerV1;
        if (producer?.kind !== 'agent' || producer.sessionId !== sessionId
            || !pluginJsonValuesEqual(targetOf(current), targetOf(parent.message))) return;
        current = parent.message;
    }
}

async function decideCanvasEdit(input: z.infer<typeof CanvasEditDecisionInputV1Schema>, context: PluginAccountActionContext) {
    if (!context.services.decideCanvasEditProposal) throw new PluginError({ code: 'doc_edit_proposal_present_person_required' });
    let builtSettlement: z.output<typeof DesignProposalDecisionResultSchema>['builtSettlement'];
    const result = await context.services.decideCanvasEditProposal(input, (edit, artifact, bytes, source) => {
        source?.afterAccept(async () => {
            try {
                builtSettlement = await settleDesignBuildChange({ kind: 'artifact', ...edit.target.ref }, designBuildProposalSources(source), context);
            } catch (error) {
                const details = isPluginError(error) ? error.data : undefined;
                const code = details?.code ?? (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'action_failed');
                const message = details?.message ?? (error instanceof Error ? error.message : undefined);
                builtSettlement = { state: 'failed', code, ...(message && message !== code ? { message } : {}) };
            }
        });
        return prepareCanvasEditCandidate(edit, artifact, bytes);
    });
    if ('ok' in result && !result.ok) throw new PluginError({ code: result.errorCode, message: result.error });
    return projectNativeJsonValueForTransport({ ...result, ...(builtSettlement ? { builtSettlement } : {}) });
}

export const designProposalActions = {
    [ids.proposalsDecide]: {
        ...defineDesignAccountAction(ids.proposalsDecide, { key: 'plugins.design.actions.proposals.decide', fallback: 'Decide a Design proposal' }, CanvasEditDecisionInputV1Schema, true, decideCanvasEdit,
            { invokingUi: true, surfaces: ['ui', 'plugin', 'cli'], personOnly: true }),
        // An open review and a signed person’s CLI command already express the decision.
        confirmationWhen: { presentUserUi: false, cli: false },
        confirmVerb: { key: 'plugins.design.text.decide', fallback: 'Decide' },
        confirmation: { title: { key: 'plugins.design.text.decideThisProposalQuestion', fallback: 'Decide this proposal?' }, body: { key: 'plugins.design.text.acceptAppliesTheProposedSceneOperationsDecline', fallback: 'Accept applies the proposed scene operations. Decline closes the proposal.' }, confirmLabel: { key: 'plugins.design.text.decide', fallback: 'Decide' } },
    },
    [ids.proposalsCreate]: {
        ...defineDesignAccountAction(ids.proposalsCreate, { key: 'plugins.design.actions.proposals.create', fallback: 'Propose a Design edit' }, DesignProposalCreateInputSchema, true,
            async ({ designName, round, ...input }, context) => {
                // An edit that doesn't fit goes back to its author, not to the reviewer.
                const { artifact, bytes } = await openDesignArtifactRef(context, input.target.ref, input.target.baseRevision);
                applyCanvasEdit(input, artifact, bytes, { includeAssets: false });
                // Record the current Artifact revision because the proposal author only knows the design's body version.
                const target = { ...input.target, baseRevision: artifact.revision };
                return proposeCanvasEdit({ ...input, target }, context, { designName, round });
            }, { invokingUi: true, changesAccount: startsDesignDiscussion,
                description: 'Propose a change to a Design for a person to accept or decline. Read the Design work first for its revision, frame and layer ids. '
                    + 'The words of a heading or button are their own text layer inside it: set_text needs that layer’s id, set_styles the id of the box around it and CSS names like font-size.' }),
        confirmation: { title: { key: 'plugins.design.text.shareThisProposalQuestion', fallback: 'Share this proposal?' }, body: { key: 'plugins.design.text.reviewersCanChooseWhetherToApplyIt', fallback: 'Reviewers can choose whether to apply it.' }, confirmLabel: { key: 'plugins.design.text.propose', fallback: 'Propose' },
            // The title comes from the design itself; `designName` only words the transcript receipt.
            inputFields: [{ path: 'target.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'rationale', title: { key: 'plugins.design.text.why', fallback: 'Why' } }] },
        resultSchema: designActionJsonSchema(DesignProposalCreateResultSchema),
    },
};
