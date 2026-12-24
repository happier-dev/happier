import { isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isRecord } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { CanvasEditDecisionInputV1Schema, CanvasEditProposeInputV1Schema,
    prepareCanvasDiscussionMutationV1, type PrepareCanvasEditCandidateV1 } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { z } from 'zod/v4';

import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { conflict, decodeDesignWorkContent, defineDesignAccountAction, designActionJsonSchema } from './designActions.js';
import { groupDesignProposalOperations } from './designCommentActions.js';
import { DesignProposalCreateInputSchema, DesignProposalCreateResultSchema } from './designProposalContracts.js';
import { DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import { DesignLayerEditV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';

export async function proposeCanvasEdit(input: z.infer<typeof CanvasEditProposeInputV1Schema>,
    context: PluginAccountActionContext, summary?: { designName?: string }) {
    const mutation = prepareCanvasDiscussionMutationV1(input, context.accountScope?.serverId ?? '');
    const child = parsePluginHostActionInvocation(mutation.actionId, mutation.input);
    const result = await context.services.actions.execute(child.actionId, child.input, { signal: context.signal });
    if (!summary || isPluginActionApprovalRequestCreated(result) || !isRecord(result)) return projectNativeJsonValueForTransport(result);
    const designName = summary.designName?.trim() || 'Design';
    const changeCount = groupDesignProposalOperations(input.operations, input.target.nodeId).size;
    return projectNativeJsonValueForTransport({ ...result, designName, changeCount });
}

export const prepareCanvasEditCandidate: PrepareCanvasEditCandidateV1 = (proposal, artifact, bytes) => {
    const { work, media } = decodeDesignWorkContent(artifact, bytes, { prepareSnapshotRewrite: true });
    const { target } = proposal;
    const frame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
    if (!frame || frame.frameRevision !== target.frameRevision || !Object.hasOwn(frame.layerTree.nodes, target.nodeId)
        || (target.viewportId !== undefined && frame.viewportId !== target.viewportId)
        || (target.modeId !== undefined && frame.modeId !== target.modeId)) {
        conflict(target.baseRevision, artifact.revision, frame?.frameRevision);
    }
    const operations = DesignLayerEditV1Schema.array().safeParse(proposal.operations);
    if (!operations.success) throw new PluginError({ code: 'design_invalid_edit', message: 'The proposed edit has invalid layer operations.' });
    const edited = editDesignWorkLayers(work, target.frameId, operations.data, artifact.revision.bodyVersion + 1);
    const parsed = DesignWorkV1Schema.safeParse(edited.work);
    if (!parsed.success) throw new PluginError({ code: 'design_invalid_edit', message: 'The proposed edit has invalid scene references.' });
    const snapshot = JSON.stringify(parsed.data);
    return media?.rewriteSnapshot ? { mime: DESIGN_PACKAGE_MIME_V1, bytes: media.rewriteSnapshot(snapshot) } : snapshot;
};

async function decideCanvasEdit(input: z.infer<typeof CanvasEditDecisionInputV1Schema>, context: PluginAccountActionContext) {
    if (!context.services.decideCanvasEditProposal) throw new PluginError({ code: 'doc_edit_proposal_present_person_required' });
    const result = await context.services.decideCanvasEditProposal(input, prepareCanvasEditCandidate);
    if ('ok' in result && !result.ok) throw new PluginError({ code: result.errorCode, message: result.error });
    return projectNativeJsonValueForTransport(result);
}

export const designProposalActions = {
    [ids.proposalsDecide]: {
        ...defineDesignAccountAction(ids.proposalsDecide, { key: 'plugins.design.actions.proposals.decide', fallback: 'Decide a Design proposal' }, CanvasEditDecisionInputV1Schema, true, decideCanvasEdit,
            { invokingUi: true, personOnly: true }),
        // The open review shows the change, and its Accept or Decline is the decision. Every other caller is asked.
        confirmationWhen: { presentUserUi: false },
        confirmVerb: { key: 'plugins.design.text.decide', fallback: 'Decide' },
        confirmation: { title: { key: 'plugins.design.text.decideThisProposalQuestion', fallback: 'Decide this proposal?' }, body: { key: 'plugins.design.text.acceptAppliesTheProposedSceneOperationsDecline', fallback: 'Accept applies the proposed scene operations. Decline closes the proposal.' }, confirmLabel: { key: 'plugins.design.text.decide', fallback: 'Decide' } },
    },
    [ids.proposalsCreate]: {
        ...defineDesignAccountAction(ids.proposalsCreate, { key: 'plugins.design.actions.proposals.create', fallback: 'Propose a Design edit' }, DesignProposalCreateInputSchema, true,
            ({ designName, ...input }, context) => proposeCanvasEdit(input, context, { designName }), { invokingUi: true }),
        confirmation: { title: { key: 'plugins.design.text.shareThisProposalQuestion', fallback: 'Share this proposal?' }, body: { key: 'plugins.design.text.reviewersCanChooseWhetherToApplyIt', fallback: 'Reviewers can choose whether to apply it.' }, confirmLabel: { key: 'plugins.design.text.propose', fallback: 'Propose' },
            // The title comes from the design itself; `designName` only words the transcript receipt.
            inputFields: [{ path: 'target.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'rationale', title: { key: 'plugins.design.text.why', fallback: 'Why' } }] },
        resultSchema: designActionJsonSchema(DesignProposalCreateResultSchema),
    },
};
