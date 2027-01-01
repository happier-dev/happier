import { SessionStateFieldApprovalConflict } from '@happier-dev/agents/session/state/metadataWriters';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionStateFieldApprovalBasisV1 } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import type { StoredCredentials } from '@/persistence';
import { SessionAgentTitleUpdateDenied } from '@/agent/permissions/codingPromptTitlePermission';
import { createSessionStateSyncEngine } from '@happier-dev/agents/session/state/syncEngine';
import type { SessionStateFieldWriteValue } from '@happier-dev/agents';
import type { SessionStateCapabilitiesV1, SessionStateFieldId, SessionStateFieldValue } from '@happier-dev/protocol';
import { HOST_SESSION_STATE_METADATA_CAPABILITIES } from '@happier-dev/agent-session-host';
import {
  assertSessionMetadataMutationCurrentness,
  type SessionMetadataMutationCurrentness,
} from '@/session/metadata/updateSessionMetadataWithRetry';

import {
  updateSessionMetadataForTarget,
  type UpdateSessionMetadataForTargetResult,
} from './updateSessionMetadataForTarget';

const CLI_SESSION_STATE_METADATA_CAPABILITIES: SessionStateCapabilitiesV1 = {
  identity: {
    runtimeDescriptor: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    providerSessionId: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
  },
  intent: {
    approvalProfileId: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    model: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    permissionMode: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    acpSessionMode: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    acpConfigOption: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    context: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    memoryEnabled: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    workCapacityLimit: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    voicePreference: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
  },
  display: {
    ...HOST_SESSION_STATE_METADATA_CAPABILITIES.display,
    bot: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
    botFace: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } },
  },
  view: { transcriptToolCalls: { supported: true, happierToProvider: { supported: false }, providerToHappier: { supported: false } } },
};

function isForbiddenMetadataUpdateError(error: unknown): boolean {
  const record = error && typeof error === 'object'
    ? error as Record<string, unknown>
    : null;
  const code = typeof record?.code === 'string' ? record.code : '';
  if (code === 'forbidden' || code === 'not_authenticated' || code === 'unauthorized') {
    return true;
  }
  if (record?.status === 403 || record?.statusCode === 403) {
    return true;
  }
  const response = record?.response && typeof record.response === 'object'
    ? record.response as Record<string, unknown>
    : null;
  return response?.status === 403 || response?.statusCode === 403;
}

function resolveMetadataPortFailureCode(
  error: unknown,
): Extract<UpdateSessionMetadataForTargetResult, Readonly<{ ok: false }>>['code'] {
  if (isForbiddenMetadataUpdateError(error)) {
    return 'forbidden';
  }
  const code = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? (error as { code: string }).code
    : '';
  if (code === 'metadata_tuple_conflict') return 'conflict';
  if (code === 'account_encryption_currentness_unavailable'
    || code === 'metadata_privacy_upgrade_required'
    || code === 'session_publisher_authority_lost') return code;
  if (code === 'unsupported' || code === 'conflict' || code === 'forbidden' || code === 'unknown_error') {
    return code;
  }
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (message.includes('version-mismatch') || message.includes('after') && message.includes('attempt')) {
    return 'conflict';
  }
  return 'unknown_error';
}

export async function updateSessionStateFieldForTarget<F extends SessionStateFieldId>(params: Readonly<{
  credentials: StoredCredentials;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
  prepareOwnerCopyWithAccountSignIn?: true;
  idOrPrefix: string;
  expectedSessionId?: string;
  fieldId: F;
  value: SessionStateFieldWriteValue<F>;
  metadataReason: string;
  expectedMetadataRevision?: number;
  expectedFieldBasis?: SessionStateFieldApprovalBasisV1;
  botPausedAt?: number | null;
  expectedValue?: SessionStateFieldValue<F> | null;
  currentness?: SessionMetadataMutationCurrentness;
  checkMetadata?: (metadata: unknown) => void;
  metadataPostprocess?: (metadata: Record<string, unknown>) => Promise<Record<string, unknown>>;
}>): Promise<UpdateSessionMetadataForTargetResult> {
  assertSessionMetadataMutationCurrentness(params.currentness);
  let targetResult: UpdateSessionMetadataForTargetResult | null = null;
  let portFailureCode: UpdateSessionMetadataForTargetResult extends infer Result
    ? Result extends Readonly<{ ok: false; code: infer Code }>
      ? Code
      : never
    : never = 'unknown_error';
  const engine = createSessionStateSyncEngine({
    capabilities: CLI_SESSION_STATE_METADATA_CAPABILITIES,
    facet: null,
    metadataPort: {
      update: async (sessionId, updater) => {
        try {
          assertSessionMetadataMutationCurrentness(params.currentness);
          const result = await updateSessionMetadataForTarget({
            credentials: params.credentials,
            ...(params.resolveAuthorizationHeaders
              ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
              : {}),
            prepareOwnerCopyWithAccountSignIn: params.prepareOwnerCopyWithAccountSignIn,
            idOrPrefix: sessionId,
            ...(params.expectedSessionId ? { expectedSessionId: params.expectedSessionId } : {}),
            updater: (metadata, context) => {
              params.checkMetadata?.(metadata);
              const updated = updater(metadata, context?.metadataRevision);
              return params.metadataPostprocess ? params.metadataPostprocess(updated) : updated;
            },
            currentness: params.currentness,
            botPausedAt: params.botPausedAt,
          });
          targetResult = result;
          if (result.ok) {
            return { ok: true, version: result.version };
          }
          return {
            ok: false,
            reason:
              result.code === 'unsupported'
                || result.code === 'conflict'
                || result.code === 'forbidden'
                ? result.code
                : 'unknown_error',
          };
        } catch (error) {
          assertSessionMetadataMutationCurrentness(params.currentness);
          if (error instanceof SessionAgentTitleUpdateDenied) throw error;
          if (error instanceof SessionStateFieldApprovalConflict) {
            targetResult = { ok: false, code: error.code, effectAttempted: false };
            return { ok: false, reason: error.code, effectAttempted: false };
          }
          const controlCode = (error as { code?: unknown } | null)?.code;
          // Action normalization preserves failures already classified by the Session transport.
          if (isActionExecuteFailure(error) || controlCode === 'server_unreachable' || controlCode === 'not_authenticated') throw error;
          portFailureCode = resolveMetadataPortFailureCode(error);
          return {
            ok: false,
            reason: portFailureCode === 'unsupported'
              || portFailureCode === 'conflict'
              || portFailureCode === 'forbidden'
              ? portFailureCode
              : 'unknown_error',
          };
        }
      },
    },
  });

  const writeResult = await engine.writeHappierField({
    sessionId: params.idOrPrefix,
    fieldId: params.fieldId,
    value: params.value,
    reason: 'user-mutation',
    metadataReason: params.metadataReason,
    expectedMetadataRevision: params.expectedMetadataRevision,
    expectedValue: params.expectedValue,
    expectedFieldBasis: params.expectedFieldBasis,
  });

  assertSessionMetadataMutationCurrentness(params.currentness);
  if (targetResult) return targetResult;
  if (!writeResult.ok) {
    return { ok: false, code: writeResult.reason === 'unsupported' ? 'unsupported' : portFailureCode };
  }
  return {
    ok: true,
    sessionId: params.idOrPrefix,
    metadata: {},
    version: writeResult.version,
  };
}
