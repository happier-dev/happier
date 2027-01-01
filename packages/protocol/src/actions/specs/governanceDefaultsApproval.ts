import { APPROVAL_INVOLVEMENT_SETTING_ID } from '../approvalProfileIdV1.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import type { ActionInputFieldHint } from '../actionInputHints.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ProjectSessionDefaultsV1Schema, type ProjectSessionDefaultsV1 } from '../../projects/projectSessionDefaultsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ApprovalActionReference, ApprovalProfileUnsetReading } from '../actionApprovalPresentation.js';

/**
 * Home, Team and Group defaults are replaced whole and shared: a null profile falls back to each person's own Account
 * settings, a left-out one to the next defaults in line, which `leftOut` names.
 */
export function readDefaultsProfileApprovalReference(value: unknown, leftOut: ApprovalProfileUnsetReading): ApprovalActionReference | undefined {
  if (value === undefined) return { kind: 'approvalProfile', id: null, unset: leftOut };
  return value === null || typeof value === 'string' && value.trim() ? { kind: 'approvalProfile', id: value, unset: 'eachAccountSettings' } : undefined;
}

const ProjectDefaultsPermissionChoicesSchema = lazyZodSchema(() => {
  const shape = ProjectSessionDefaultsV1Schema.shape;
  return z.object({
    permissionModeByAgentTargetKey: shape.permissionModeByAgentTargetKey,
    startAsPresetId: shape.startAsPresetId,
    settings: z.optional(z.object({ [APPROVAL_INVOLVEMENT_SETTING_ID]: z.optional(StrictJsonValueSchema) })),
  });
});

export function sameProjectDefaultsPermissionChoices(
  next: ProjectSessionDefaultsV1 | null | undefined, previous: ProjectSessionDefaultsV1 | null | undefined,
): boolean {
  const choices = (defaults: ProjectSessionDefaultsV1 | null | undefined) => projectNativeJsonValueForTransport(
    ProjectDefaultsPermissionChoicesSchema.parse({
      ...defaults, permissionModeByAgentTargetKey: defaults?.permissionModeByAgentTargetKey ?? {}, settings: defaults?.settings ?? {},
    }));
  return sameStrictJsonValue(choices(next), choices(previous));
}

export function projectDefaultsReviewFields(path: string): ActionInputFieldHint[] {
  return [
    { path: `${path}.startAsPresetId`, title: 'newSession.wizardSection.startAs', widget: 'text' },
    { path: `${path}.preferredLocalCheckout`, title: 'approvals.projectFields.checkout', widget: 'text' },
    { path: `${path}.settings.${APPROVAL_INVOLVEMENT_SETTING_ID}`, title: 'Approval involvement', widget: 'text' },
  ];
}

export function readProjectDefaultsApprovalReference(
  path: string, value: unknown, defaultsPath: string, nullProfile: ApprovalProfileUnsetReading,
): ApprovalActionReference | undefined {
  if (path === `${defaultsPath}.startAsPresetId` && typeof value === 'string') return { kind: 'launchProfile', id: value };
  if (path !== `${defaultsPath}.approvalProfileId`) return undefined;
  if (value === undefined) return { kind: 'approvalProfile', id: null, unset: 'notSet' };
  return value === null || typeof value === 'string' && value.trim()
    ? { kind: 'approvalProfile', id: value, unset: nullProfile } : undefined;
}

/** The private history keeps reviewed references and typed choices from either kind of Project defaults. */
export const ProjectDefaultsApprovalHistorySchema = lazyZodSchema(() => {
  const shape = ProjectSessionDefaultsV1Schema.shape;
  return z.object({
    defaults: z.nullable(z.object({
      defaultAgentTarget: shape.defaultAgentTarget,
      ...ProjectDefaultsPermissionChoicesSchema.shape,
      preferredLocalCheckout: shape.preferredLocalCheckout,
      approvalProfileId: shape.approvalProfileId,
    })),
  });
});

/** The `[]` of replaced Session defaults: one sentence for everything the request leaves out. A cleared group already says so. */
export function readReplacedDefaultsApprovalReference(value: unknown, parent: unknown): ApprovalActionReference | undefined {
  return value === undefined && parent !== undefined ? { kind: 'replacedDefaults', id: null } : undefined;
}

/** Home, Team, and Group defaults share the same placement document. */
export function readDefaultsPlacementApprovalReference(
  path: string, value: unknown, parent: unknown,
): ApprovalActionReference | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const placement = /^(?:sessionDefaults|managedDefaults\.(?:team|groups\.\[\]\.defaults)|managedTeamDefaults|managedGroupDefaults\.defaults)\.placement\.(.+)$/.exec(path)?.[1];
  if (!placement) return undefined;
  const id = value.trim();
  const { kind, homeId, serverId } = readRecord(parent);
  if (placement === 'presetId' && kind === 'preset' && typeof homeId === 'string') {
    return { kind: 'machinePreset', id, homeId };
  }
  if (placement === 'homeId' || placement === 'target.serverId' || placement === 'projectFilesSource.target.serverId') {
    return { kind: 'home', id, unavailableWithoutName: true };
  }
  if ((placement === 'target.machineId' || placement === 'projectFilesSource.target.machineId') && typeof serverId === 'string') {
    return { kind: 'machine', id, serverId, unavailableWithoutName: true };
  }
}
