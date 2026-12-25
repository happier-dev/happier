import type { SavedSecretOperationAdmissionFailureReasonV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { CallerInputConstraintsV1 } from '@happier-dev/protocol';
import type { ProviderErrorCodeV1, ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { summarizeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';

/** Names the Saved Secret owner's reason so a refusal is never read as an absent secret. */
const SAVED_SECRET_REASON_DETAILS = {
  reference_missing: 'The selected Saved Secret does not exist.',
  reference_unavailable: 'The Saved Secret could not be read right now.',
  reference_forbidden: 'This Account no longer has access to the shared Saved Secret.',
  reference_deleted: 'The shared Saved Secret was deleted.',
  reference_mode_incompatible: 'The shared Saved Secret uses an encryption mode this Account cannot open.',
  reference_repair_required: 'The shared Saved Secret needs an update before it can be used.',
  reference_corrupt: 'The Saved Secret is damaged and needs replacing.',
  reference_stale: 'The Saved Secret changed after this binding was saved.',
  reference_collision_migration_required: 'The Saved Secret reference needs migrating before it can be used.',
} as const satisfies Record<SavedSecretOperationAdmissionFailureReasonV1, string>;

const MAX_PRESENTATION_LINE_LENGTH = 512;
const TERMINAL_UNSAFE_CHARACTER = /[\u0000-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

function presentTerminalUnsafeCharacter(character: string): string {
  const codePoint = character.codePointAt(0)!;
  const codePointHex = codePoint.toString(16);
  return codePoint <= 0xffff
    ? `\\u${codePointHex.padStart(4, '0')}`
    : `\\u{${codePointHex}}`;
}

function presentBoundedCliContext(label: string, value: string): string {
  const prefix = `${label}: `;
  const maxValueLength = MAX_PRESENTATION_LINE_LENGTH - prefix.length;
  let visibleValue = '';
  const characters = value[Symbol.iterator]();
  let currentCharacter = characters.next();

  while (!currentCharacter.done) {
    const nextCharacter = characters.next();
    const character = currentCharacter.value;
    const renderedCharacter = TERMINAL_UNSAFE_CHARACTER.test(character)
      ? presentTerminalUnsafeCharacter(character)
      : character;
    const availableValueLength = maxValueLength - (nextCharacter.done ? 0 : 1);
    if (visibleValue.length + renderedCharacter.length > availableValueLength) {
      return `${prefix}${visibleValue}…`;
    }
    visibleValue += renderedCharacter;
    currentCharacter = nextCharacter;
  }

  return `${prefix}${visibleValue}`;
}

/**
 * Materializes a bounded human refusal from the closed Provider error contract.
 * It never accepts transport prose or arbitrary payload fields.
 * `named` replaces the general sentence where the caller knows the connection's name.
 */
export function presentProviderCliRefusal(error: ProviderErrorV1, named?: string): readonly string[] {
  return Object.freeze([
    ...(named ? [named] : summarizeProviderRefusalV1(error)),
    ...(error.savedSecretReason ? [`Saved Secret: ${SAVED_SECRET_REASON_DETAILS[error.savedSecretReason]}`] : []),
    ...(error.reason ? [presentBoundedCliContext('Reason', error.reason)] : []),
    ...(error.failureCause ? [presentBoundedCliContext('Cause',
      `${error.failureCause.phase}: ${error.failureCause.errorCode ?? error.failureCause.errorClass}`)] : []),
    ...(error.requestId ? [presentBoundedCliContext('Request ID', error.requestId)] : []),
    ...(error.connectionId ? [presentBoundedCliContext('Connection', error.connectionId)] : []),
    ...(error.machineId ? [presentBoundedCliContext('Machine', error.machineId)] : []),
    ...(error.sourceProfileId ? [presentBoundedCliContext('Source profile', error.sourceProfileId)] : []),
    ...(error.retryAfterMs !== undefined ? [`Retry after: ${error.retryAfterMs} ms`] : []),
  ]);
}

/** Names what the caller may choose when its own limits refuse a start. */
export function describeCallerLimitRefusal(code: ProviderErrorCodeV1, limits: CallerInputConstraintsV1 | undefined): string | undefined {
  if (code === 'permission_mode_not_granted' && limits?.permissionModes?.length) {
    return `This access allows only these permission modes: ${limits.permissionModes.join(', ')}. A start that names none uses "default". Name an allowed one.`;
  }
  if (code === 'model_not_granted' && limits?.models?.length) {
    return `This access allows only these models: ${limits.models.map(({ modelId }) => modelId).join(', ')}. Name one of them with the start.`;
  }
  return undefined;
}
