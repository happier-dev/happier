import { HAPPIER_WORK_STATUS_BUCKETS, PIECE_GROUP_ORDER, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';

import type { WorkStatusBucket } from './resolveWorkStatusTone';

/**
 * The shared status buckets in reading order: the columns of By status and the groups of every status
 * list. The order is owned by the shared Work presentation plugin authors use.
 */
export const WORK_STATUS_BUCKETS: readonly WorkStatusBucket[] = HAPPIER_WORK_STATUS_BUCKETS;

/** The one label for a status bucket (Needs you · Working · Finished · Idle · Offline). */
export function describeWorkStatusBucket(bucket: WorkStatusBucket): string {
    return t(`workStatus.buckets.${bucket}`);
}

/** The one label for where a piece of work stands (Needs you · Can start · Working · Waiting · Ready for review · Done). */
export function describePieceGroup(group: PieceGroup): string {
    return group === 'failed' ? t('workflows.runState.failed') : t(`workStatus.pieces.${group}`);
}

/**
 * The groups people see beside each other, in a Board and in a List: what failed or could start waits like the rest,
 * and what was canceled stopped. The piece itself says which of them it is (`describePieceState`).
 */
export function pieceColumn(group: PieceGroup): PieceGroup {
    return group === 'failed' || group === 'can_start' ? 'waiting' : group === 'canceled' ? 'stopped' : group;
}

export const PIECE_COLUMNS: readonly PieceGroup[] = PIECE_GROUP_ORDER.filter(group => pieceColumn(group) === group);

/** Its own word where the group it stands in says less than that. */
export function describePieceState(group: PieceGroup): string | null {
    return pieceColumn(group) === group ? null : describePieceGroup(group);
}
