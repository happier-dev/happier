import {
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { buildExecutionRunProfileStartParams } from './profileStart';
import type { ExecutionRunState } from './executionRunTypes';

export function getExecutionRunAvailableActionIds(
  run: ExecutionRunState,
  controller: ExecutionRunController | null,
  catalog?: ExecutionRunProfileContributionCatalog,
): readonly string[] {
  const profile = catalog
    ? resolveExecutionRunIntentProfileFromCatalog(
        catalog,
        run.intent,
        run.runProfileId,
        run.runProfileSourceCustody,
      )
    : resolveExecutionRunIntentProfile(run.intent);
  if (!profile.listAvailableActionIds) return ['approval_profile.set'];

  const actionIds = profile.listAvailableActionIds({
    start: buildExecutionRunProfileStartParams(run),
    structuredMeta: run.structuredMeta ?? null,
    controllerKind: controller?.kind ?? null,
  });
  return [...actionIds, 'approval_profile.set'];
}
