import * as React from 'react';

import { StorageVolumeRow } from '@/components/machines/storage/StorageVolumes';
import {
  buildStorageReview,
  selectStorageReviewApply,
  selectStorageReviewForecast,
  type StorageReviewMode,
} from '@/components/machines/storage/storageReviewModel';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { useMachineStorageSummary } from '@/sync/domains/machines/storage/useMachineStorageSummary';

import type { ResourceProposalCheck, ResourceProposalRow } from './resourceProposalPresentation';

export const ResourceProposalVolume = React.memo(function ResourceProposalVolume(props: Readonly<{
  machineId: string;
  serverId: string | null;
  check: ResourceProposalCheck;
  rows: readonly ResourceProposalRow[];
  compact: boolean;
  mode: StorageReviewMode;
}>) {
  const { machineId, serverId, check, rows, compact, mode } = props;
  const { summary, key } = useMachineStorageSummary({ machineId, serverId, readOnce: true });
  const { policy } = useMachineResourcesPolicy({ machineId, serverId });
  const nearlyFullThreshold = policy?.alerts.disk.threshold ?? null;
  const storageReview = check.kind === 'ready' ? check.storageReview : undefined;
  const volumes = summary?.volumes;
  const review = React.useMemo(
    () => storageReview && volumes ? buildStorageReview(storageReview, volumes) : null,
    [storageReview, volumes],
  );
  const volume = React.useMemo(() => {
    if (!summary || !review) return null;
    const selected = new Set(rows.filter(row => row.selected).map(row => row.item.key));
    const plan = selectStorageReviewApply(review, selected, mode);
    return selectStorageReviewForecast({ summary, review, selected, plan, nearlyFullThreshold }).volume;
  }, [summary, review, rows, mode, nearlyFullThreshold]);
  if (!volume) return null;
  return <StorageVolumeRow volume={volume} capacityKey={key} compact={compact} after={mode === 'delete' ? 'cleanup' : 'trashEmpties'} />;
});
