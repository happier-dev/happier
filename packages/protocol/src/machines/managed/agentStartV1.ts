import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { projectSessionSpawnNewActionAuthoringInputV2, refineCloudSessionSpawn, SessionSpawnNewInputV2BaseSchema, type SessionSpawnNewActionAuthoringInputV2, type SessionSpawnNewTargetedAuthoringInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import type { SessionExecutionTargetV1 } from '../../sessions/creation/sessionExecutionTargetV1.js';
import { readSessionPlacementProjectFilesV1, type SessionProjectFilesV1 } from '../../sessions/creation/sessionPlacementSelectionV1.js';
import { refineSessionDirectoryIntentCheckoutV1 } from '../../sessions/creation/sessionDirectoryIntentV1.js';

/**
 * Ordinary Session authoring held until this acquisition enrolls a Machine.
 * Only the managed owner may bind the resulting execution target; callers
 * cannot claim an existing Machine or supply host admission facts here.
 */
export const ManagedAcquireAgentStartV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.partial(z.omit(SessionSpawnNewInputV2BaseSchema, { executionTarget: true, environmentVariables: true }), {
  agentTarget: true,
})).check(z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineCloudSessionSpawn)));

export type ManagedAcquireAgentStartV1 = z.infer<typeof ManagedAcquireAgentStartV1Schema>;

type EnrolledManagedAgentStartV1 = Readonly<{
  executionTarget: SessionExecutionTargetV1;
  managedCreation: NonNullable<SessionSpawnNewTargetedAuthoringInputV2['managedCreation']>;
  /** Files the admitted Preset supplies when the Start names none itself. */
  projectFiles?: SessionProjectFilesV1;
}>;

/**
 * The one Start an enrolled Machine receives for its reviewed creation. The
 * controller sends this projection and the guest compares against it, so only
 * the enrolled Machine and the Preset's own files can differ from the review.
 */
export function bindManagedAgentStartV1(agentStart: ManagedAcquireAgentStartV1,
  enrolled: EnrolledManagedAgentStartV1): SessionSpawnNewTargetedAuthoringInputV2 {
  const authored = agentStart.sessionPlacement;
  const { projectFiles, projectFilesSource } = readSessionPlacementProjectFilesV1(authored, enrolled.projectFiles);
  // Acquisition consumed the preset selector. The guest keeps the authored file source.
  // A Start that names no placement still belongs to this creation, so every controller sends the same one.
  const placement = authored === undefined || authored.kind === 'preset'
    ? { kind: 'managed' as const, ...(projectFilesSource ? { projectFilesSource } : {}) }
    : authored;
  const sessionPlacement = projectFiles && placement.kind !== 'in_place' ? { ...placement, projectFiles } : placement;
  return { ...agentStart, sessionPlacement,
    executionTarget: enrolled.executionTarget, managedCreation: enrolled.managedCreation };
}

/** That Start as the public Action takes it, for whoever dispatches or compares it: the new computer, the App and the guest. */
export function projectManagedAgentStartActionInputV1(agentStart: ManagedAcquireAgentStartV1,
  enrolled: EnrolledManagedAgentStartV1): SessionSpawnNewActionAuthoringInputV2 {
  return projectNativeJsonValueForTransport(projectSessionSpawnNewActionAuthoringInputV2(
    bindManagedAgentStartV1(agentStart, enrolled))) as SessionSpawnNewActionAuthoringInputV2;
}
