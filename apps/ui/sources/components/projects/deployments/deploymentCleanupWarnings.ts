import type { DeploymentNativeCleanupWarningV1 } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { t } from '@/text';

/** What a finished removal left behind, in words: files that still take space, or a port the firewall still lets through. */
export function describeDeploymentCleanupWarnings(warnings: readonly DeploymentNativeCleanupWarningV1[],
  machineName: (machineId: string) => string): string {
  const on = (firewall: boolean) => [...new Set(warnings
    .filter(warning => (warning.code === 'firewall_permit_removal_failed') === firewall)
    .map(warning => machineName(warning.machineId)))].join(', ');
  const storage = on(false);
  const firewall = on(true);
  return [
    ...(storage ? [t('projects.deployments.receipt.cleanupWarningBody', { machines: storage })] : []),
    ...(firewall ? [t('projects.deployments.receipt.cleanupFirewallBody', { machines: firewall })] : []),
  ].join(' ');
}
