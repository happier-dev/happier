import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { t } from '@/text';

/** Who can't read yet, and why. When everybody can there is nothing to say; "Ready" only sets apart a mixed collective. */
export function shareRecipientReadinessLabels(
  state: ResourceRecipientReadinessSummaryV1 | undefined,
  collective: boolean,
): string[] {
  if (!state) return [];
  const labels: string[] = [];
  if (state.pendingCount > 0) labels.push(collective
    ? t('shareSheet.tasks.readiness.membersKeysPending', { count: state.pendingCount })
    : t('shareSheet.tasks.readiness.keysPending'));
  if (state.unavailableCounts.plain_account > 0) labels.push(t('shareSheet.tasks.readiness.homeManaged'));
  if (state.unavailableCounts.encryption_setup_required > 0) labels.push(t('shareSheet.tasks.readiness.setupRequired'));
  if (state.unavailableCounts.encryption_inconsistent > 0) labels.push(t('shareSheet.tasks.readiness.repairRequired'));
  return labels.length > 0 && state.readyCount > 0 ? [t('status.ready'), ...labels] : labels;
}
