import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { t } from '@/text';

type TaskRef = Extract<BoardItemRefV1, { kind: 'task' }>;

/** The Task a declared Work Items transition Action is asked to move; null for every other Action. */
export function readWorkItemTransitionSubject(projection: PluginUiProjectionModel | null | undefined,
    action: PluginContributionIdentityV1, input: unknown) {
    const source = Object.values(projection?.workItemsById ?? {}).find(candidate =>
        candidate.pluginId === action.pluginId && candidate.definition.transitionAction === action.localId);
    if (!source || !input || typeof input !== 'object' || !('serverId' in input) || !('itemId' in input)
        || typeof input.serverId !== 'string' || typeof input.itemId !== 'string') return null;
    const ref: TaskRef = { kind: 'task', pluginId: source.pluginId, qualifiedId: { serverId: input.serverId, id: input.itemId } };
    return { source, ref, key: buildWorkBoardItemKeyV1(ref) };
}

/** Reads the Task and its new state in the words its Board card uses; one that can't be read says so instead of its id. */
export function formatWorkItemTransitionOperand(item: PluginWorkItemV1 | null | undefined, path: string, value: unknown): string | null {
    if (path === 'itemId') return item?.title ?? t('approvals.referenceNameUnavailable');
    if (path !== 'transitionId') return null;
    return item?.transitions?.find(transition => transition.id === value)?.label ?? t('approvals.referenceNameUnavailable');
}
