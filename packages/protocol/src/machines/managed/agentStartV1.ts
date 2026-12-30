import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { projectSessionSpawnNewActionAuthoringInputV2, refineCloudSessionSpawn, SessionSpawnNewInputV2BaseSchema, type SessionSpawnNewActionAuthoringInputV2, type SessionSpawnNewTargetedAuthoringInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import type { SessionManagedCreationV1 } from '../../sessions/creation/sessionCreationCorrespondenceV1.js';
import type { SessionExecutionTargetV1 } from '../../sessions/creation/sessionExecutionTargetV1.js';
import { readSessionPlacementProjectFilesV1, type SessionProjectFilesV1 } from '../../sessions/creation/sessionPlacementSelectionV1.js';
import { refineSessionDirectoryIntentCheckoutV1 } from '../../sessions/creation/sessionDirectoryIntentV1.js';
import { WorkflowRunStartRequestV1Schema, type WorkflowRunStartRequestV1 } from '../../workflows/actionsV1.js';
import { placeWorkflowPoolRunV1, WorkflowPoolPlacementV1Schema, WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from '../../workflows/workflowWorkspaceV1.js';

/**
 * Ordinary Session authoring held until this acquisition enrolls a Machine.
 * Only the managed owner may bind the resulting execution target; callers
 * cannot claim an existing Machine or supply host admission facts here.
 */
export const ManagedAcquireAgentStartV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.partial(z.omit(SessionSpawnNewInputV2BaseSchema, { executionTarget: true, environmentVariables: true }), {
  agentTarget: true,
})).check(z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineCloudSessionSpawn)));

export type ManagedAcquireAgentStartV1 = z.infer<typeof ManagedAcquireAgentStartV1Schema>;

/**
 * A reviewed Workflow start held until the Home's new computer enrolls. Its `runId` is the press: whoever sends the start,
 * that computer or the App that pressed, joins one Run. Only the Home keeps one, for a person's own App.
 */
export const ManagedAcquireRunStartV1Schema = lazyZodSchema(() => z.strictObject({
  workflowRun: z.omit(WorkflowRunStartRequestV1Schema, { managedCreation: true, managedProjectFiles: true }),
  /** Without a folder the Run works in the new computer's own. */
  directory: z.optional(WorkflowProjectTargetV1Schema.shape.directory),
  projectFiles: WorkflowPoolPlacementV1Schema.shape.projectFiles,
  projectFilesSource: WorkflowPoolPlacementV1Schema.shape.projectFilesSource,
  /** The Session the person pressed from. */
  originSessionId: z.optional(z.string().check(z.minLength(1))),
  /** The computer is made for this Run alone and ends as the person chose, instead of serving the Preset's later Runs. */
  ownComputer: z.optional(z.literal(true)),
}));
export type ManagedAcquireRunStartV1 = z.infer<typeof ManagedAcquireRunStartV1Schema>;

/** What a new computer starts first. */
export const ManagedAcquireStartV1Schema = lazyZodSchema(() => z.union([ManagedAcquireAgentStartV1Schema, ManagedAcquireRunStartV1Schema]));
export type ManagedAcquireStartV1 = z.infer<typeof ManagedAcquireStartV1Schema>;

export function readManagedAcquireRunStartV1(start: ManagedAcquireStartV1 | undefined): ManagedAcquireRunStartV1 | undefined {
  return start && 'workflowRun' in start ? start : undefined;
}
export function readManagedAcquireSessionStartV1(start: ManagedAcquireStartV1 | undefined): ManagedAcquireAgentStartV1 | undefined {
  return start && !('workflowRun' in start) ? start : undefined;
}

/** That Run's start on its enrolled computer. The computer and the App send this same one, so the second joins the first. */
export function bindManagedRunStartV1(start: ManagedAcquireRunStartV1, enrolled: Readonly<SessionManagedCreationV1 & { machineId: string }>):
  Readonly<{ input: WorkflowRunStartRequestV1; project: WorkflowProjectTargetV1 }> {
  const { homeId, managedId, machineId, controller } = enrolled;
  const project = placeWorkflowPoolRunV1({ serverId: homeId, machineId }, start);
  return {
    input: projectNativeJsonValueForTransport({ ...start.workflowRun,
      ...(start.ownComputer ? { managedCreation: { homeId, managedId, ...(controller ? { controller } : {}) } } : {}) }) as WorkflowRunStartRequestV1,
    project: start.directory === undefined ? project : { ...project, directory: start.directory },
  };
}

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
