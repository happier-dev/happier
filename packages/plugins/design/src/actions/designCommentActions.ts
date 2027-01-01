import { parsePluginHostActionInvocation, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod';
import {
    CanvasCommentAskAgentInputV1Schema, CanvasCommentListInputV1Schema, CanvasCommentReplyInputV1Schema,
    DiscussionCanvasBuildPictureFieldsV1Schema, prepareCanvasDiscussionMutationV1,
} from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { ArtifactRevisionV1Schema, CanvasArtifactRefV1Schema } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { defineDesignAccountAction } from './designActions.js';
import { readDesignBuild, selectDesignBuildPicture } from './designBuildActions.js';
import { designCanvasDiscussionQuery } from './designCommentProjection.js';

export {
    designCommentPerson,
    designProposalChanges,
    groupDesignProposalOperations,
    isDesignLinkReviewParent,
    projectDesignCommentParts,
    projectDesignDiscussionMessage,
    projectDesignDiscussionRead,
    projectDesignLinkReview,
    readDesignCanvasDiscussions,
    readDesignDiscussionMessages,
    type DesignLinkReviewComment,
    type DesignLinkReviewLink,
    type DesignLinkReviewParent,
} from './designCommentProjection.js';

function currentHome(context: PluginAccountActionContext): string {
    const serverId = context.accountScope?.serverId;
    if (!serverId) throw new PluginError({ code: 'server_target_mismatch', message: 'Select a Home for Design comments.' });
    return serverId;
}

async function writeComment(child: ReturnType<typeof prepareCanvasDiscussionMutationV1>, context: PluginAccountActionContext, replayOnly?: true) {
    const request = parsePluginHostActionInvocation(child.actionId, replayOnly ? { ...child.input, replayOnly } : child.input);
    const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
    return projectNativeJsonValueForTransport(result);
}

const BuildPictureCommentInputSchema = z.strictObject({
    target: z.strictObject({ v: z.literal(1), ref: CanvasArtifactRefV1Schema, baseRevision: ArtifactRevisionV1Schema }),
    build: DiscussionCanvasBuildPictureFieldsV1Schema,
    localId: CanvasCommentReplyInputV1Schema.shape.localId,
    content: CanvasCommentReplyInputV1Schema.shape.content,
});
const DesignCommentInputSchema = z.union([CanvasCommentReplyInputV1Schema, BuildPictureCommentInputSchema]);

async function writeDesignComment(input: z.output<typeof DesignCommentInputSchema>, context: PluginAccountActionContext) {
    const serverId = currentHome(context);
    if (!('build' in input)) return writeComment(prepareCanvasDiscussionMutationV1(input, serverId), context);
    const { target, build, localId, content } = input;
    const mutation = prepareCanvasDiscussionMutationV1(
        { target, localId, content: { ...content, canvasBuildPicture: { v: 1, ...build } } }, serverId);
    if (localId !== undefined) {
        try {
            return await writeComment(mutation, context, true);
        } catch (error) {
            if (!(error instanceof PluginError) || error.code !== 'discussion_creation_required') throw error;
        }
    }
    const { manifest } = await readDesignBuild({ designArtifactRef: { kind: 'artifact', ...target.ref }, number: build.number }, context);
    selectDesignBuildPicture(manifest, { viewId: build.viewId, kind: build.picture });
    return writeComment(mutation, context);
}

// A reply joins the open discussion; a new comment starts one in the Account.
export const startsDesignDiscussion = { op: 'not', predicate: { op: 'truthy', path: 'parentMessageRef' } } as const;

export const designCommentActions = {
    [ids.commentsList]: {
        ...defineDesignAccountAction(ids.commentsList, { key: 'plugins.design.actions.comments.list', fallback: 'List Design comments' }, CanvasCommentListInputV1Schema, false,
            async ({ ref, cursor }, context) => {
                if (ref.serverId !== currentHome(context)) {
                    throw new PluginError({ code: 'server_target_mismatch', message: 'Select a Design work on this Home.' });
                }
                const input = designCanvasDiscussionQuery(ref.artifactId, { state: 'active', cursor: cursor ?? null });
                const request = parsePluginHostActionInvocation('discussion.list', input);
                const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
                return projectNativeJsonValueForTransport(result);
            }, { invokingUi: true }),
    },
    [ids.commentsReply]: {
        ...defineDesignAccountAction(ids.commentsReply, { key: 'plugins.design.actions.comments.reply', fallback: 'Post a Design comment' }, DesignCommentInputSchema, true, writeDesignComment,
            { invokingUi: true, changesAccount: startsDesignDiscussion }),
        confirmation: { title: { key: 'plugins.design.text.postThisCommentQuestion', fallback: 'Post this comment?' }, body: { key: 'plugins.design.text.shareItInTheDesignDiscussion', fallback: 'Share it in the Design discussion.' }, confirmLabel: { key: 'plugins.design.text.post', fallback: 'Post' } },
    },
    [ids.commentsAskAgent]: {
        ...defineDesignAccountAction(ids.commentsAskAgent, { key: 'plugins.design.actions.comments.ask-agent', fallback: 'Ask an agent about this Design' }, CanvasCommentAskAgentInputV1Schema, true,
            ({ sessionId, ...input }, context) => writeComment(prepareCanvasDiscussionMutationV1(input, currentHome(context), sessionId), context),
            { changesAccount: startsDesignDiscussion }),
        confirmation: { title: { key: 'plugins.design.text.askThisAgentQuestion', fallback: 'Ask this agent?' }, body: { key: 'plugins.design.text.sendTheCommentToTheSelectedSession', fallback: 'Send the comment to the selected Session.' }, confirmLabel: { key: 'plugins.design.text.ask', fallback: 'Ask' } },
    },
};
