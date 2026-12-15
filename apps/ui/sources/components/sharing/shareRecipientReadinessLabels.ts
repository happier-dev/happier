import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { t } from '@/text';

/** Preserve mixed collective readiness; missing and empty summaries never imply ready. */
export function shareRecipientReadinessLabels(
  state: ResourceRecipientReadinessSummaryV1 | undefined,
  collective: boolean,
): string[] {
  if (!state) return [];
  const labels: string[] = [];
  if (state.readyCount > 0) labels.push(t('status.ready'));
  if (state.pendingCount > 0) labels.push(collective
    ? t('shareSheet.tasks.readiness.membersKeysPending', { count: state.pendingCount })
    : t('shareSheet.tasks.readiness.keysPending'));
  if (state.unavailableCounts.plain_account > 0) labels.push(t('shareSheet.tasks.readiness.homeManaged'));
  if (state.unavailableCounts.encryption_setup_required > 0) labels.push(t('shareSheet.tasks.readiness.setupRequired'));
  if (state.unavailableCounts.encryption_inconsistent > 0) labels.push(t('shareSheet.tasks.readiness.repairRequired'));
  return labels;
}
