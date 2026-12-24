import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ManagedMachinePresetIdentityV1Schema } from '../../machines/managed/managedMachinePresetIdentityV1.js';
import { MachineIsolationConfiguredSandboxV1Schema, MachineIsolationSandboxWorkChoiceV1Schema, ResolvedSessionProjectFilesV1Schema, SessionProjectFilesV1Schema } from '../../machines/machineIsolationV1.js';
export { SessionProjectFilesV1Schema, type SessionProjectFilesV1 } from '../../machines/machineIsolationV1.js';
import { SessionExecutionTargetV1Schema } from './sessionExecutionTargetV1.js';
import { SessionProjectFilesSourceV1Schema } from './sessionProjectFilesSourceV1.js';
import { ManagedWorkspaceAddressV2Schema, WorkspaceAddressV1Schema } from '../../workspaces/workspaceRefV1.js';
import type { SessionProjectFilesV1 } from '../../machines/machineIsolationV1.js';
export { SessionProjectFilesSourceV1Schema, type SessionProjectFilesSourceV1 } from './sessionProjectFilesSourceV1.js';

export const SessionMachinePlacementV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('machine'), target: SessionExecutionTargetV1Schema,
  projectFiles: z.optional(SessionProjectFilesV1Schema),
  projectFilesSource: z.optional(SessionProjectFilesSourceV1Schema),
}));
export const SessionPresetPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('preset'), homeId: ManagedMachinePresetIdentityV1Schema.shape.homeId, presetId: ManagedMachinePresetIdentityV1Schema.shape.id,
  projectFiles: z.optional(SessionProjectFilesV1Schema),
  projectFilesSource: z.optional(SessionProjectFilesSourceV1Schema),
}));

/** Files for the managed creation selected in this same authoring submission, without a second target. */
export const SessionManagedPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('managed'),
  projectFiles: z.optional(SessionProjectFilesV1Schema),
  projectFilesSource: z.optional(SessionProjectFilesSourceV1Schema),
}));

/** Keep the exact accepted Project checkout, without materializing a second copy. */
export const SessionInPlaceWorkspaceSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('in_place'),
  workspace: ManagedWorkspaceAddressV2Schema,
  agent: z.optional(z.enum(['workspace', 'controller'])),
}));

/**
 * Run this Session's Agent inside one of the person's managed targets (a container or
 * sandbox row they hold). The spawn directory maps onto `workspaceRoot` inside the target.
 * An Agent-originated placement asks the person first unless they waived it in Action settings.
 */
export const SessionManagedTargetPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  managedId: z.string().check(z.trim(), z.minLength(1)),
  workspaceRoot: z.string().check(z.trim(), z.minLength(1)),
  projectFiles: z.optional(ResolvedSessionProjectFilesV1Schema),
  projectFilesSource: z.optional(SessionProjectFilesSourceV1Schema),
  /** Source locator opened by the parent Action's reviewed Project admission. */
  projectFilesSourceWorkspace: z.optional(WorkspaceAddressV1Schema),
}));
export type SessionManagedTargetPlacementV1 = z.infer<typeof SessionManagedTargetPlacementV1Schema>;

/** The saved selection retains the owning Machine's qualified configured entry. */
export const SessionConfiguredSandboxSelectionV1Schema = lazyZodSchema(() => z.extend(
  MachineIsolationSandboxWorkChoiceV1Schema, MachineIsolationConfiguredSandboxV1Schema.shape,
));

const SessionMachinePlacementSelectionV1Schema = lazyZodSchema(() => z.extend(
  SessionMachinePlacementV1Schema, { configuredSandbox: z.optional(SessionConfiguredSandboxSelectionV1Schema) },
));

/** Shared by Session authoring and admitted Workflow host placement; absent means Machine policy. */
export const SessionPlacementSelectionV1Schema = lazyZodSchema(() => z.union([
  SessionMachinePlacementSelectionV1Schema,
  SessionPresetPlacementV1Schema,
  SessionManagedPlacementV1Schema,
  SessionInPlaceWorkspaceSelectionV1Schema,
]));
export type SessionPlacementSelectionV1 = z.infer<typeof SessionPlacementSelectionV1Schema>;

/** From a Machine Pool's `start_preset` result, so the new computer counts toward that Pool. Saved placements never carry it. */
const SessionSpawnPresetPlacementV1Schema = lazyZodSchema(() => z.extend(
  SessionPresetPlacementV1Schema, { poolId: z.optional(z.string().check(z.minLength(1))) },
));
export type SessionSpawnPresetPlacementV1 = z.infer<typeof SessionSpawnPresetPlacementV1Schema>;

/** The placement of one Session's start. */
export const SessionSpawnPlacementV1Schema = lazyZodSchema(() => z.union([
  SessionMachinePlacementSelectionV1Schema,
  SessionSpawnPresetPlacementV1Schema,
  SessionManagedPlacementV1Schema,
  SessionInPlaceWorkspaceSelectionV1Schema,
]));
export type SessionSpawnPlacementV1 = z.infer<typeof SessionSpawnPlacementV1Schema>;

/** An in-place Session has no transfer, including one inherited from birth defaults. */
export function readSessionPlacementProjectFilesV1(placement?: SessionPlacementSelectionV1, inherited?: SessionProjectFilesV1) {
  if (placement?.kind === 'in_place') return {};
  const projectFiles = placement?.projectFiles ?? inherited;
  return { projectFiles, projectFilesSource: projectFiles?.kind === 'none' ? undefined : placement?.projectFilesSource };
}
