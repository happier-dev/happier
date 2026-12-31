import * as React from 'react';
import { readOpenedDeploymentHistoryReceiptFactsV1 } from '@happier-dev/deployments';
import type { DeploymentMachineResultV1, DeploymentReceiptHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { HappierBannerPoint } from '@happier-dev/plugin-ui/presentation';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';

/** The deployment that found a data volume gone, with what each of its Machines recorded. */
export type DeploymentWithMissingVolumes = Readonly<{
  deployment: Pick<DeploymentReceiptHeaderV1, 'state' | 'restoreBackupId'>;
  machineResults: readonly DeploymentMachineResultV1[];
}>;

/** Stands in for the volume names while the sentence is translated: a name like `data` is also an ordinary word in it. */
const NAMES = '\u0000';

/**
 * The attempt whose lost volume still concerns what runs: a failed one since the last good deploy (its empty volume
 * serves the version it left running), else the serving deployment itself. A later good deploy ends it.
 */
export function selectDeploymentWithMissingVolumes(
  history: readonly Parameters<typeof readOpenedDeploymentHistoryReceiptFactsV1>[0][],
  serving: Readonly<{ deployment: DeploymentReceiptHeaderV1; content: Readonly<{ machineResults: readonly DeploymentMachineResultV1[] }> }> | null,
): DeploymentWithMissingVolumes | null {
  for (const item of history) {
    if (!item || item.id === serving?.deployment.id || item.state === 'succeeded') break;
    const machineResults = readOpenedDeploymentHistoryReceiptFactsV1(item)?.health.members;
    if (machineResults?.some(result => result.missingNamedVolumes?.length)) return { deployment: item, machineResults };
  }
  return serving ? { deployment: serving.deployment, machineResults: serving.content.machineResults } : null;
}

/** Says that a deployment found a data volume gone, on its receipt and on the Environment it left with empty storage. */
export function DeploymentMissingVolumesNotice({ testID, value, machineName, onOpenBackups }: Readonly<{
  testID: string;
  value: DeploymentWithMissingVolumes | null;
  machineName: (machineId: string) => string;
  /** Present when this Environment has backups to open. */
  onOpenBackups?: () => void;
}>) {
  if (!value) return null;
  const { deployment, machineResults } = value;
  const affected = machineResults.filter(result => result.missingNamedVolumes?.length);
  // A rollback that put a backup back did not leave its storage empty.
  if (!affected.length || (deployment.restoreBackupId !== undefined && deployment.state === 'succeeded')) return null;
  const volumes = affected.flatMap(result => (result.missingNamedVolumes ?? []).map(binding => ({ ...binding,
    // Which Machine is a question only when the deployment ran on several.
    machine: machineResults.length > 1 ? machineName(result.machineId) : null })));
  const names: HappierBannerPoint = volumes.flatMap(({ volume, machine }, index) => [
    ...(index ? [', '] : []), { code: volume }, ...(machine ? [` (${machine})`] : [])]);
  // A deployment that stopped on the way may have failed before Docker created anything.
  const started = affected.every(result => result.activation === 'succeeded');
  const [before = '', after = ''] = t(started ? 'projects.deployments.receipt.missingVolumeStartedEmpty'
    : 'projects.deployments.receipt.missingVolumeNotStarted', { names: NAMES }).split(NAMES);
  return (
    <AttentionBanner
      testID={testID}
      tone="warning"
      title={t('projects.deployments.receipt.missingVolumeTitle', { count: volumes.length })}
      description={[before, ...names, after].filter(segment => segment !== '')}
      action={onOpenBackups ? {
        label: t('projects.deployments.receipt.missingVolumeOpenBackups'),
        testID: `${testID}.backups`,
        onPress: onOpenBackups,
      } : null}
      // Docker lists the volume under its full name.
      details={volumes.map(({ physicalName, machine }) => machine ? `${machine} · ${physicalName}` : physicalName)}
    />
  );
}
