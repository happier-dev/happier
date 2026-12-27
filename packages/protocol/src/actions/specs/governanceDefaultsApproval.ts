import { readRecord } from '../../inputs/inputRecords.js';
import type { ApprovalActionReference, ApprovalProfileUnsetReading } from '../actionApprovalPresentation.js';

/**
 * Home, Team and Group defaults are replaced whole and shared: a null profile falls back to each person's own Account
 * settings, a left-out one to the next defaults in line, which `leftOut` names.
 */
export function readDefaultsProfileApprovalReference(value: unknown, leftOut: ApprovalProfileUnsetReading): ApprovalActionReference | undefined {
  if (value === undefined) return { kind: 'approvalProfile', id: null, unset: leftOut };
  return value === null || typeof value === 'string' && value.trim() ? { kind: 'approvalProfile', id: value, unset: 'eachAccountSettings' } : undefined;
}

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
