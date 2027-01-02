import { sameStrictJsonValue } from '../../json/sameStrictJsonValue.js';
import type { WorkflowGoalConditionV1 } from '../../workflows/workflowGoalConditionsV1.js';
import { isRecord, readRecord } from '../../inputs/inputRecords.js';
import { SessionInitialAccessDraftV1Schema, hasSessionInitialAccessAudienceV1 } from '../../sessions/access/sessionInitialAccessDraftV1.js';
import { assertNonEscalatingPermissionMode } from '../permissionPrivilege.js';
import { SHARED_SAVED_SECRET_REF_V1_PREFIX } from '../../account/settings/savedSecretReferenceV1.js';
import type { SessionSpawnNewInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';

/**
 * Readers for `changesAccount` on Actions whose input decides it. They see the input as it was sent, so a malformed
 * one answers false here and is refused by its schema.
 */
export function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/** A Session or Run start that also saves a trigger, lets other people in, hands over the Account's Saved Secrets, or has a computer made. */
export function startChangesAccount(input: unknown): boolean {
  const start: Readonly<Partial<Record<keyof SessionSpawnNewInputV2 | 'presetSecretReferences', unknown>>> = readRecord(input);
  return hasEntries(start.initialTriggers) || start.secretReferenceOverlay != null || start.presetSecretReferences != null || readRecord(start.sessionPlacement).kind === 'preset' || hasSessionInitialAccessAudienceV1({
    initialAccess: SessionInitialAccessDraftV1Schema.safeParse(start.initialAccess).data,
    primaryTeamId: typeof start.primaryTeamId === 'string' ? start.primaryTeamId : null,
  });
}

/** The same for an input that carries starts further down, such as reviewers or the steps of a Workflow. */
export function containsStartThatChangesAccount(input: unknown): boolean {
  if (Array.isArray(input)) return input.some(containsStartThatChangesAccount);
  return isRecord(input) && (startChangesAccount(input) || Object.values(input).some(containsStartThatChangesAccount));
}

/** A Workflow whose steps make such a start, or use one of the Account's Saved Secrets themselves. */
export function workflowChangesAccount(definition: unknown): boolean {
  return containsStartThatChangesAccount(definition) || containsSavedSecret(definition);
}

/** A written permission mode above the caller's, or a Preset of the owner, which brings its own mode unseen. */
export function workflowChoosesWiderPermissions(value: unknown, callerMode: string | null): boolean {
  if (Array.isArray(value)) return value.some(child => workflowChoosesWiderPermissions(child, callerMode));
  if (!isRecord(value)) return false;
  // A launch names its mode in either place.
  const modes = [value.permissionMode, readRecord(value.permissionIntent).value];
  return typeof value.profileId === 'string' || (value.kind === 'preset' && typeof value.presetId === 'string')
    || modes.some(requestedMode => requestedMode != null && !assertNonEscalatingPermissionMode({ requestedMode, callerMode }).ok)
    || Object.values(value).some(child => workflowChoosesWiderPermissions(child, callerMode));
}

/** What a later check runs or reads for a condition, whatever its kind. That happens with the owner's sign-in. */
function readGoalConditionSource(condition: unknown): unknown {
  return readRecord(condition).source ?? null;
}

/**
 * A Goal with a source that a later check runs or reads. The check counts it as the owner's own step, so only the
 * owner or their Agent puts one into a Goal.
 */
export function goalChangesAccount(goal: unknown): boolean {
  const { conditions } = readRecord(goal);
  return Array.isArray(conditions) && conditions.some(condition => readGoalConditionSource(condition) !== null);
}

/** Compare the Goal's sources at their existing condition IDs before accepting somebody else's edit. */
export function readGoalConditionOwnerSourceChangeV1(
  previous: readonly WorkflowGoalConditionV1[] | undefined,
  next: readonly WorkflowGoalConditionV1[] | undefined,
): 'none' | 'retained' | 'introduced' {
  let retained = false;
  for (const condition of next ?? []) {
    const source = readGoalConditionSource(condition);
    if (source === null) continue;
    if (!previous?.some(current => current.id === condition.id
      && sameStrictJsonValue(readGoalConditionSource(current), source))) return 'introduced';
    retained = true;
  }
  return retained ? 'retained' : 'none';
}

function containsSavedSecret(value: unknown): boolean {
  if (typeof value === 'string') return value.includes(SHARED_SAVED_SECRET_REF_V1_PREFIX);
  if (Array.isArray(value)) return value.some(containsSavedSecret);
  return isRecord(value) && (value.environmentBindings != null || value.testSecrets != null || Object.values(value).some(containsSavedSecret));
}
