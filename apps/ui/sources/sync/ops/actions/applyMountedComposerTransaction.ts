import {
    ComposerTransactionResultV1Schema,
    type ComposerSnapshotV1,
    type ComposerTransactionResultV1,
    type ComposerTransactionV1,
} from '@happier-dev/protocol/plugins/ui/composer';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import { readMountedComposerPresentationSnapshot, requestRegisteredComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';

/**
 * Applies one user-initiated edit to the presented, editable composer at its observed revision,
 * then focuses it when requested. The caller receives the composer outcome and can recover
 * from a stale revision without reading the document again.
 */
export async function applyMountedComposerTransaction(input: Readonly<{
    scope: ServerAccountScope;
    ref: ComposerRefV1;
    attachmentContributor?: PluginContributionIdentityV1;
    callerContext?: ActionExecutorContext;
    expectedRevision?: number;
    focusAfterApply?: boolean;
    operations: (snapshot: ComposerSnapshotV1) => ComposerTransactionV1['operations'];
}>): Promise<ComposerTransactionResultV1 | null> {
    const { scope, ref } = input;
    const snapshot = readMountedComposerPresentationSnapshot({ scope, ref });
    if (!snapshot) return { status: 'composerUnavailable' };
    if (input.expectedRevision !== undefined && snapshot.revision !== input.expectedRevision) {
        return { status: 'conflict', currentRevision: snapshot.revision };
    }
    if (!snapshot.state.editable) return { status: 'notEditable' };
    try {
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const outcome = await createDefaultActionExecutor().execute('composer.transaction.apply', {
            scope, ref,
            ...(input.attachmentContributor ? { attachmentContributor: input.attachmentContributor } : {}),
            transaction: { expectedRevision: snapshot.revision, operations: input.operations(snapshot) },
        }, {
            ...(input.callerContext ?? { surface: 'ui', authority: 'present_user' }),
            serverId: scope.serverId, expectedAccountId: scope.accountId,
            actionRequestId: input.callerContext?.actionRequestId ?? randomUUID(),
        });
        if (!outcome.ok) return null;
        const parsed = ComposerTransactionResultV1Schema.safeParse(outcome.result);
        if (!parsed.success) return null;
        if (parsed.data.status === 'applied' && input.focusAfterApply !== false) requestRegisteredComposerFocus(ref);
        return parsed.data;
    } catch {
        return null;
    }
}
