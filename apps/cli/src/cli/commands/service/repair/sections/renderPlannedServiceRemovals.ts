import { getReleaseRingPublicLabel } from '@happier-dev/release-runtime/releaseRings';

import type { BackgroundServiceRepairPlan } from '@/diagnostics/backgroundServiceRepair';
import { muted, severity } from '@/ui/format/styles';

export function renderPlannedServiceActions(plan: BackgroundServiceRepairPlan): string[] {
  const removals = plan.actions.flatMap((action) => action.kind === 'remove-service' ? [action.service] : []);
  return [
    ...(removals.length > 0 ? [severity.action('This repair removes these background services:')] : []),
    ...removals.map((service) => `  • ${service.label} ${muted(`(${service.targetMode}, ${service.installedPath})`)}`),
    ...plan.actions.flatMap((action) => action.kind === 'install-default-following-service'
      ? [`  • Install the ${getReleaseRingPublicLabel(action.releaseChannel)} default-following background service (${action.mode} mode)`]
      : []),
  ];
}
