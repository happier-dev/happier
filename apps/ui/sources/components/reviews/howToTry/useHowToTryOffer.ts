import * as React from 'react';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { useHomeMachineReachability } from '@/sync/domains/machines/reachability/useHomeMachineReachability';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { howToTryFolder, howToTryRepository, howToTryTitle } from './howToTrySkill';

/** The report's offer to keep how the app was tried: `open` is null where it can't be kept, and `reason` says why. */
export type HowToTryOffer = Readonly<{ app: string; folder: string | null; reason: string | null; open: (() => void) | null }>;

export function useHowToTryOffer(input: Readonly<{
  enabled: boolean;
  reports: readonly ReviewTryItReportV1[];
  /** Where the round's code is checked out; null when the round doesn't name it. */
  machineId: string | null;
  directory: string | null;
  canEdit: boolean;
  lifetime: ServerAccountScopeLifetime | null;
}>): HowToTryOffer | null {
  const { canEdit, directory, enabled, lifetime, machineId, reports } = input;
  const hasInstructions = reports.some(report => Boolean(report.howToTry));
  const { outage } = useHomeMachineReachability({ serverId: lifetime?.scope.serverId ?? null, machineId, enabled: enabled && hasInstructions && canEdit && machineId !== null });
  const unreachable = machineId === null ? null : outage?.sentence ?? null;
  return React.useMemo(() => {
    if (!enabled || !hasInstructions || !lifetime) return null;
    const repository = directory === null ? null : howToTryRepository(directory);
    const reason = !canEdit ? t('reviewTests.howToTry.readOnly') : machineId === null || directory === null ? t('reviewTests.howToTry.noFolder') : unreachable;
    return { app: repository === null ? t('reviewTests.howToTry.theApp') : howToTryTitle(repository), folder: repository === null ? null : howToTryFolder(repository), reason,
      open: reason !== null || machineId === null || directory === null ? null : () => fireAndForget(import('./HowToTrySheet')
        .then(sheet => sheet.showHowToTrySheet({ reports, checkout: { machineId, directory }, lifetime })), { tag: 'reviews.howToTry.open' }) };
  }, [canEdit, directory, enabled, hasInstructions, lifetime, machineId, reports, unreachable]);
}
