import {
    isPluginActionApprovalRequestCreated,
    type ActionApprovalRequestCreatedResult,
    type ActionsService,
    type PluginActionInputById,
    type PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';

export type ReviewSectionResult = ActionApprovalRequestCreatedResult | Readonly<{
    folders: PluginActionResultById['session.folders.list']['folders'];
    folder: PluginActionResultById['session.folders.create']['folder'];
    assignment: PluginActionResultById['session.folder.set'];
}>;

/** The invocation's host Actions service owns Home, Account, policy and acknowledgement. */
export async function fileReviewSessionInNewSection(
    actions: Pick<ActionsService, 'execute'>,
    sessionId: string,
    input: PluginActionInputById['session.folders.create'],
    options?: PluginCancellationOptions,
): Promise<ReviewSectionResult> {
    const listed = await actions.execute('session.folders.list', {}, options);
    if (isPluginActionApprovalRequestCreated(listed)) return listed;
    const created = await actions.execute('session.folders.create', input, options);
    // An approval request is not an executed create. Let the host settle it before dependent work.
    if (isPluginActionApprovalRequestCreated(created)) return created;
    const assignment = await actions.execute('session.folder.set', {
        sessionIds: [sessionId], folderId: created.folder.folderId,
    }, options);
    if (isPluginActionApprovalRequestCreated(assignment)) return assignment;
    return { folders: listed.folders, folder: created.folder, assignment };
}
