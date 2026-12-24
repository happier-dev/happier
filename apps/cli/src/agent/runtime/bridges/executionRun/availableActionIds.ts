import {
  ExecutionRunProfileSelectionError,
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunIntentProfile } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { buildExecutionRunProfileStartParams } from './profileStart';
import type { ExecutionRunState } from './executionRunTypes';

export function getExecutionRunAvailableActionIds(
  run: ExecutionRunState,
  controller: ExecutionRunController | null,
  catalog?: ExecutionRunProfileContributionCatalog,
): readonly string[] {
  let profile: ExecutionRunIntentProfile;
  try {
    profile = catalog
      ? resolveExecutionRunIntentProfileFromCatalog(
          catalog,
          run.intent,
          run.profileId,
          run.profileSourceCustody,
        )
      : resolveExecutionRunIntentProfile(run.intent);
  } catch (error) {
    // The plugin behind this Run was updated or removed: it offers nothing of its own, and the Run stays readable.
    if (error instanceof ExecutionRunProfileSelectionError) return ['approval_profile.set'];
    throw error;
  }
  if (!profile.listAvailableActionIds) return ['approval_profile.set'];

  const actionIds = profile.listAvailableActionIds({
    start: buildExecutionRunProfileStartParams(run),
    structuredMeta: run.structuredMeta ?? null,
    controllerKind: controller?.kind ?? null,
  });
  return [...actionIds, 'approval_profile.set'];
}
