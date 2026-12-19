import { parsePluginHostActionInvocation, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { CanvasEditDecisionInputV1Schema, CanvasEditProposeInputV1Schema,
    type PrepareCanvasEditCandidateV1 } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { z } from 'zod/v4';

import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { conflict, decodeDesignWorkContent, defineDesignAccountAction } from './designActions.js';
import { DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import { DesignLayerEditV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';

export async function proposeCanvasEdit({ proposal, parentMessageRef, localId }: z.infer<typeof CanvasEditProposeInputV1Schema>,
    context: PluginAccountActionContext) {
    if (parentMessageRef.discussion.serverId !== context.accountScope?.serverId) {
        throw new PluginError({ code: 'server_target_mismatch', message: 'Select a Design thread on this Home.' });
    }
    const child = parsePluginHostActionInvocation('discussion.reply', {
        discussionId: parentMessageRef.discussion.discussionId, localId,
        replyTarget: { kind: 'message', messageId: parentMessageRef.messageId },
        content: { kind: 'canvas_edit_proposal', proposal },
    });
    const result = await context.services.actions.execute(child.actionId, child.input, { signal: context.signal });
    return projectNativeJsonValueForTransport(result);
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
        ...defineDesignAccountAction(ids.proposalsDecide, 'Decide a Design proposal', CanvasEditDecisionInputV1Schema, true, decideCanvasEdit,
            { invokingUi: true, personOnly: true }),
        confirmVerb: 'Decide',
        confirmation: { title: 'Decide this proposal?', body: 'Accept applies the proposed scene operations. Decline closes the proposal.', confirmLabel: 'Decide' },
    },
    [ids.proposalsCreate]: {
        ...defineDesignAccountAction(ids.proposalsCreate, 'Propose a Design edit', CanvasEditProposeInputV1Schema, true, proposeCanvasEdit, { invokingUi: true }),
        confirmation: { title: 'Share this proposal?', body: 'Reviewers can choose whether to apply it.', confirmLabel: 'Propose' },
    },
};
