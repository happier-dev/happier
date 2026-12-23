import { isRecord, readRecord } from '../../inputs/inputRecords.js';
import { SessionInitialAccessDraftV1Schema, hasSessionInitialAccessAudienceV1 } from '../../sessions/access/sessionInitialAccessDraftV1.js';
import { SHARED_SAVED_SECRET_REF_V1_PREFIX } from '../../account/settings/savedSecretReferenceV1.js';
import type { SessionSpawnNewInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';

/**
 * Readers for `changesAccount` on Actions whose input decides it. They see the input as it was sent, so a malformed
 * one answers false here and is refused by its schema.
 */
export function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/** Someone else than the Account gets to own what this creates. */
export function namesTeamOwner(input: unknown): boolean {
  return readRecord(readRecord(input).owner).kind === 'team';
}

export function invitesAccounts(input: unknown): boolean {
  const { participants } = readRecord(input);
  return Array.isArray(participants) && participants.some(participant => readRecord(participant).kind === 'account');
}

/** A Session or Run start that also saves a trigger, lets other people in, or hands over the Account's Saved Secrets. */
export function startChangesAccount(input: unknown): boolean {
  const start: Readonly<Partial<Record<keyof SessionSpawnNewInputV2, unknown>>> = readRecord(input);
  return hasEntries(start.initialTriggers) || start.secretReferenceOverlay != null || hasSessionInitialAccessAudienceV1({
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

function containsSavedSecret(value: unknown): boolean {
  if (typeof value === 'string') return value.includes(SHARED_SAVED_SECRET_REF_V1_PREFIX);
  if (Array.isArray(value)) return value.some(containsSavedSecret);
  return isRecord(value) && (value.environmentBindings != null || Object.values(value).some(containsSavedSecret));
}
