import { PairingContentRelinkRequiredError } from '../../crypto/pairingProvisioning.js';
export { TEAM_AUTHENTICATION_REQUIRED_MESSAGE } from '../errors.js';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '../../actions/actionExecutionResult.js';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '../../connect/connectedServiceUxDiagnostics.js';
import type { XWingDraft11Kem, XWingDraft11Recipient } from '../../crypto/xWingBoxV1.js';
import type { SessionRuntimeTeamCredentialDenialDetailsV1 } from '../../sessions/control/runtimeIssueV1.js';
import {
  computeTeamCredentialSourceMemberKeyV1,
  materializeTeamCredentialDirectMaterialV1,
  type TeamCredentialDirectMaterialExpected,
  type TeamCredentialDirectMaterialMineResponseV1,
  type TeamCredentialDirectMaterialOpenRequestV1,
  type TeamCredentialDirectMaterialPayloadV1,
  type TeamCredentialDirectMaterialStoredV1,
} from './directMaterialV1.js';
import type { TeamCredentialErrorCodeV1 } from './resourceV1.js';

export type TeamCredentialDirectMaterialUnavailableReason =
  Extract<TeamCredentialDirectMaterialMineResponseV1, { status: 'unavailable' }>['reason'];

export type TeamCredentialDirectMaterialOperationFailure = Readonly<{
  error: TeamCredentialErrorCodeV1;
}>;

export function projectTeamDirectMaterialReconnectDenialV1(
  resourceId: string,
  operationError: TeamCredentialDirectMaterialOperationFailure,
): SessionRuntimeTeamCredentialDenialDetailsV1 | undefined {
  if (operationError.error !== CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired) return undefined;
  return { v: 1, resourceId, reasonCode: operationError.error };
}

/** Secret-free carrier for a canonical Team resource operation refusal. */
export class TeamCredentialDirectMaterialOperationError extends Error {
  readonly code: TeamCredentialErrorCodeV1;
  readonly failureCause?: ActionFailureCauseV1;

  constructor(error: TeamCredentialDirectMaterialOperationFailure, cause?: unknown) {
    super(error.error);
    this.name = 'TeamCredentialDirectMaterialOperationError';
    this.code = error.error;
    if (cause !== undefined) this.failureCause = projectActionFailureCauseV1(cause);
  }
}

/** The recipient's own Account material, read on the recipient's device only. */
export type TeamCredentialDirectMaterialRecipientEncryption =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; secretKeyOrSeed: Uint8Array }>
  | Readonly<{ mode: 'e2ee'; other: Readonly<{ recipient: XWingDraft11Recipient; kem: XWingDraft11Kem }> }>
  | Readonly<{ mode: 'e2ee_unavailable' }>;

type AdmittedResource = NonNullable<Extract<TeamCredentialDirectMaterialMineResponseV1, { status: 'ready' }>['admittedResource']>;

export type TeamCredentialDirectMaterialCurrentRead =
  | Readonly<{
      ok: true;
      recipientMode: 'plain' | 'e2ee';
      stored: TeamCredentialDirectMaterialStoredV1;
      expected: TeamCredentialDirectMaterialExpected;
      admittedResource?: AdmittedResource;
    }>
  | Readonly<{ ok: false; reason: TeamCredentialDirectMaterialUnavailableReason }>
  | Readonly<{ ok: false; operationError: TeamCredentialDirectMaterialOperationFailure }>;

/** One open request; `TOptions` carries host-only fetch options through to `fetchCurrent`. */
export type TeamCredentialDirectMaterialOpenInput<TOptions extends object = Record<never, never>> =
  TeamCredentialDirectMaterialOpenRequestV1 & Readonly<{ teamId?: string | null; signal?: AbortSignal }> & TOptions;

export type TeamCredentialDirectMaterialOpenResult =
  | Readonly<{ ok: true; payload: TeamCredentialDirectMaterialPayloadV1; admittedResource?: AdmittedResource }>
  | Readonly<{ ok: false; reason: TeamCredentialDirectMaterialUnavailableReason }>
  | Readonly<{ ok: false; operationError: TeamCredentialDirectMaterialOperationFailure }>;

export type TeamCredentialDirectMaterialOpener<TOptions extends object = Record<never, never>> = Readonly<{
  open(input: TeamCredentialDirectMaterialOpenInput<TOptions>): Promise<TeamCredentialDirectMaterialOpenResult>;
}>;

/**
 * The direct material client is the sole recipient opener, shared by the daemon
 * and the member's app. Its fetch owner derives expected bindings from current
 * server authority and its encryption owner derives Account mode/key material;
 * public callers author neither.
 */
export function createTeamCredentialDirectMaterialClient<TOptions extends object = Record<never, never>>(dependencies: Readonly<{
  fetchCurrent(input: TeamCredentialDirectMaterialOpenInput<TOptions>): Promise<TeamCredentialDirectMaterialCurrentRead>;
  readRecipientEncryptionMaterial(
    signal?: AbortSignal,
    format?: TeamCredentialDirectMaterialStoredV1['t'],
  ): Promise<TeamCredentialDirectMaterialRecipientEncryption>;
}>): TeamCredentialDirectMaterialOpener<TOptions> {
  return Object.freeze({
    async open(input: TeamCredentialDirectMaterialOpenInput<TOptions>): Promise<TeamCredentialDirectMaterialOpenResult> {
      input.signal?.throwIfAborted();
      const current = await dependencies.fetchCurrent(input);
      input.signal?.throwIfAborted();
      if (!current.ok) return current;
      if (current.stored.t === 'broker_permission') return { ok: false, reason: 'unsupported_direct_source' };
      if (
        current.expected.resourceId !== input.resourceId
        || (input.teamId !== undefined && current.expected.teamId !== input.teamId)
      ) {
        return { ok: false, reason: 'source_changed' };
      }
      const recipient = await dependencies.readRecipientEncryptionMaterial(input.signal, current.stored.t);
      const other = 'other' in recipient ? recipient.other : undefined;
      let payload;
      try {
        input.signal?.throwIfAborted();
        if (recipient.mode === 'e2ee_unavailable' || recipient.mode !== current.recipientMode) {
          throw new PairingContentRelinkRequiredError();
        }
        payload = materializeTeamCredentialDirectMaterialV1({
          stored: current.stored,
          recipientMode: recipient.mode,
          expected: current.expected,
          ...('secretKeyOrSeed' in recipient ? { recipientSecretKeyOrSeed: recipient.secretKeyOrSeed } : {}),
          ...(other ? { other } : {}),
        });
      } finally {
        other?.recipient.secretKey.fill(0);
      }
      if (!payload) return { ok: false, reason: 'invalid_material' };
      if (computeTeamCredentialSourceMemberKeyV1(payload.sourceMember) !== current.expected.sourceMemberKey) {
        return { ok: false, reason: 'invalid_material' };
      }
      if (current.admittedResource && current.admittedResource.teamId !== payload.teamId) {
        return { ok: false, reason: 'invalid_material' };
      }
      return {
        ok: true,
        payload,
        ...(current.admittedResource ? { admittedResource: current.admittedResource } : {}),
      };
    },
  });
}
