import type { ConnectedServicePoolSelectionV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { t } from '@/text';

type QuotaEvidence = ConnectedServicePoolSelectionV1['decisionTrace']['candidates'][number]['quotaEvidence'];

export function formatPoolQuotaEvidence(
  status: QuotaEvidence['status'] | null | undefined,
  remainingPercent: QuotaEvidence['remainingPercent'],
): string | null {
  if (status === 'stale_or_missing') return t('usage.board.plans.whyEvidenceMissing');
  if (remainingPercent == null) return null;
  return t('usage.board.plans.cellLeft', { percent: `${Math.round(remainingPercent)}%` });
}
