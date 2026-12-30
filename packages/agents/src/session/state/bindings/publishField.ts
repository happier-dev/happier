import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { SessionStateFieldApprovalBasisV1 } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import { SESSION_RUNNER_RUNTIME_METADATA_KEY } from '@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionMetadata, SessionStateFieldId, SessionStateFieldValue } from '@happier-dev/protocol';

import type {
  MetadataUpdatePort,
  SessionStateBinding,
  SessionStateFieldWriteValue,
  SessionStateStoredValue,
} from '../_types.js';
import {
  acpConfigOptionIntentBinding,
  acpSessionModeIntentBinding,
  modelIntentBinding,
  permissionModeIntentBinding,
} from './intent.js';
import { runtimeDescriptorBinding } from './runtimeDescriptor.js';
import { runtimeActivityBinding } from './runtimeActivity.js';
import { externalAgentObservationBinding } from './externalAgent.js';
import { externalSessionOperationBinding } from './externalSessionOperation.js';
import { sessionRunnerRuntimeBinding } from './sessionRunnerRuntime.js';
import { sessionWorkStateBinding } from './workState.js';
import { sessionTurnProgressBinding } from './turnProgress.js';
import { sessionRoleBinding, sessionRoleConfigurationBinding } from './role.js';
import { sessionUsageLimitRecoveryBinding } from './usageLimitRecovery.js';
import { summaryTextBinding } from './summaryText.js';
import { sessionBotBinding, sessionBotFaceBinding } from './sessionIdentity.js';
import { sessionStatusProgressBinding, sessionStatusReasonBinding } from './statusReason.js';
import { sessionMemoryEnabledBinding, sessionContextBinding, sessionVoicePreferenceBinding, sessionApprovalProfileBinding, sessionTemplateDraftRefBinding, sessionTemplateInstanceBinding, sessionWorkCapacityLimitBinding } from './context.js';
import { transcriptToolCallsBinding } from './transcriptToolCalls.js';
import {
  getLegacyProviderSessionIdMetadataKeys,
  getAgentNativeSessionLogPathMetadataKeys,
  providerSessionIdBinding,
} from './providerSessionId.js';

const SESSION_STATE_METADATA_BINDINGS = {
  'identity.runtimeDescriptor': runtimeDescriptorBinding,
  'identity.providerSessionId': providerSessionIdBinding,
  'intent.model': modelIntentBinding,
  'intent.role': sessionRoleBinding,
  'intent.sessionRoles': sessionRoleConfigurationBinding,
  'intent.memoryEnabled': sessionMemoryEnabledBinding,
  'intent.workCapacityLimit': sessionWorkCapacityLimitBinding,
  'intent.approvalProfileId': sessionApprovalProfileBinding,
  'intent.voicePreference': sessionVoicePreferenceBinding,
  'intent.templateDraftRef': sessionTemplateDraftRefBinding,
  'intent.templateInstance': sessionTemplateInstanceBinding,
  'intent.context': sessionContextBinding,
  'intent.permissionMode': permissionModeIntentBinding,
  'intent.acpSessionMode': acpSessionModeIntentBinding,
  'intent.acpConfigOption': acpConfigOptionIntentBinding,
  'display.title': summaryTextBinding,
  'display.bot': sessionBotBinding,
  'display.botFace': sessionBotFaceBinding,
  'display.statusReason': sessionStatusReasonBinding,
  'display.statusProgress': sessionStatusProgressBinding,
  'view.transcriptToolCalls': transcriptToolCallsBinding,
  'runtime.workState': sessionWorkStateBinding,
  'runtime.turnProgress': sessionTurnProgressBinding,
  'runtime.activity': runtimeActivityBinding,
  'runtime.externalAgent': externalAgentObservationBinding,
  'runtime.externalSessionOperation': externalSessionOperationBinding,
  'runtime.usageLimitRecovery': sessionUsageLimitRecoveryBinding,
  'runtime.sessionRunner': sessionRunnerRuntimeBinding,
} satisfies Partial<{ [F in SessionStateFieldId]: SessionStateBinding<F> }>;

function getBinding<F extends SessionStateFieldId>(fieldId: F): SessionStateBinding<F> | null {
  const binding = SESSION_STATE_METADATA_BINDINGS[fieldId as keyof typeof SESSION_STATE_METADATA_BINDINGS];
  return binding ? (binding as SessionStateBinding<F>) : null;
}

export function hasSessionStateFieldMetadataBinding(fieldId: SessionStateFieldId): boolean {
  return fieldId in SESSION_STATE_METADATA_BINDINGS;
}

export function readSessionStateFieldFromMetadata<F extends SessionStateFieldId>(
  metadata: SessionMetadata,
  fieldId: F,
): SessionStateFieldValue<F> | undefined {
  const value = getBinding(fieldId)?.read(metadata).value;
  return value === null || value === undefined ? undefined : value;
}

export function writeSessionStateFieldToMetadata<F extends SessionStateFieldId>(
  metadata: SessionMetadata,
  fieldId: F,
  value: SessionStateFieldWriteValue<F>,
): SessionMetadata {
  // Mirror engine's `unsupported` gate: view.* and other unbound fields are no-ops here.
  // Wave-20: prevents standalone helper from throwing when a binding-less field id is passed,
  // matching syncEngine.writeHappierField (which returns { ok: false, reason: 'unsupported' }).
  const binding = getBinding(fieldId);
  if (!binding) {
    return metadata;
  }
  return binding.write(metadata, { value });
}

export function clearSessionStateFieldFromMetadata(
  metadata: SessionMetadata,
  fieldId: SessionStateFieldId,
): SessionMetadata {
  const next = { ...metadata } as Record<string, unknown>;
  switch (fieldId) {
    case 'identity.runtimeDescriptor':
      delete next.runtimeDescriptorV1;
      delete next.agentRuntimeDescriptorV1;
      break;
    case 'identity.providerSessionId':
      delete next.nativeResumeIdentityV1;
      delete next.customAcpSessionId;
      for (const key of getLegacyProviderSessionIdMetadataKeys()) {
        delete next[key];
      }
      // A native session-log path names the conversation of the id it was
      // published with, so clearing the id must clear the path; leaving one
      // behind would point a later reader at a foreign Agent's log.
      for (const key of getAgentNativeSessionLogPathMetadataKeys()) {
        delete next[key];
      }
      break;
    case 'intent.permissionMode':
      delete next.permissionMode;
      delete next.permissionModeUpdatedAt;
      break;
    case 'intent.acpSessionMode':
      delete next.sessionModeOverrideV1;
      delete next.acpSessionModeOverrideV1;
      break;
    case 'intent.model':
      delete next.modelSelectionIntentV1;
      delete next.modelOverrideV1;
      break;
    case 'intent.role':
      return sessionRoleBinding.write(metadata, { value: null });
    case 'intent.voicePreference':
      return sessionVoicePreferenceBinding.write(metadata, { value: null });
    case 'intent.templateDraftRef':
      return sessionTemplateDraftRefBinding.write(metadata, { value: null });
    case 'intent.templateInstance':
      return sessionTemplateInstanceBinding.write(metadata, { value: null });
    case 'intent.workCapacityLimit':
      return sessionWorkCapacityLimitBinding.write(metadata, { value: null });
    case 'intent.approvalProfileId':
      return sessionApprovalProfileBinding.write(metadata, { value: null });
    case 'intent.sessionRoles':
      return sessionRoleConfigurationBinding.write(metadata, { value: { overrides: {}, sessionRoles: {}, notes: '' } });
    case 'intent.acpConfigOption':
      delete next.sessionConfigOptionOverridesV1;
      delete next.acpConfigOptionOverridesV1;
      break;
    case 'display.title':
      delete next.summary;
      break;
    case 'display.bot':
      return sessionBotBinding.write(metadata, { value: null });
    case 'display.botFace':
      return sessionBotFaceBinding.write(metadata, { value: null });
    case 'display.statusReason':
      return sessionStatusReasonBinding.write(metadata, { value: null });
    case 'display.statusProgress':
      return sessionStatusProgressBinding.write(metadata, { value: null });
    case 'view.transcriptToolCalls':
      return transcriptToolCallsBinding.write(metadata, { value: null });
    case 'runtime.workState':
      delete next.sessionWorkStateV1;
      break;
    case 'runtime.turnProgress':
      return sessionTurnProgressBinding.write(metadata, { value: null });
    case 'runtime.activity':
      delete next.runtimeActivityState;
      delete next.runtimeActivityActiveCount;
      delete next.runtimeActivityObservedAt;
      delete next.runtimeActivitySourceClass;
      delete next.runtimeActivityRevision;
      break;
    case 'runtime.externalAgent':
      delete next.externalAgentObservationV1;
      break;
    case 'runtime.externalSessionOperation':
      delete next.externalSessionOperationV1;
      break;
    case 'runtime.usageLimitRecovery':
      delete next.sessionUsageLimitRecoveryV1;
      break;
    case 'runtime.sessionRunner':
      delete next[SESSION_RUNNER_RUNTIME_METADATA_KEY];
      break;
    case 'view.readState':
    case 'view.attention':
      break;
  }
  return next as SessionMetadata;
}

export function readSessionStateFieldApprovalBasis(
  metadata: SessionMetadata,
  fieldId: SessionStateFieldId,
): SessionStateFieldApprovalBasisV1 | null {
  const binding = getBinding(fieldId);
  if (!binding?.readMutationBasis) return null;
  const basis = projectNativeJsonValueForTransport(binding.readMutationBasis(metadata));
  return { v: 1, digest: computeCanonicalDomainSeparatedDigest('session.state.field.approval.v1',
    [fieldId, createCanonicalJsonSigningInput(basis)]) };
}

export class SessionStateFieldApprovalConflict extends Error {
  readonly code = 'conflict';
  readonly retryable = false;

  constructor() {
    super('Approved Session field changed');
  }
}

export function createSessionStateFieldMetadataUpdater<F extends SessionStateFieldId>(
  fieldId: F,
  value: SessionStateFieldWriteValue<F>,
  expectedMetadataRevision?: number,
  expectedValue?: SessionStateFieldValue<F> | null,
  expectedFieldBasis?: SessionStateFieldApprovalBasisV1,
): (metadata: SessionMetadata, metadataRevision?: number) => SessionMetadata {
  const binding = getBinding(fieldId);
  const expected = expectedValue === undefined ? undefined : projectNativeJsonValueForTransport(expectedValue);
  let basis: JsonValue | undefined;
  let firstRead = true;
  return (metadata, metadataRevision) => {
    // A conditional inverse is admitted against every fresh CAS candidate.
    // Omission is unconditional; null explicitly requires an absent field.
    if (expected !== undefined && binding && !sameStrictJsonValue(expected,
      projectNativeJsonValueForTransport(binding.read(metadata).value ?? null))) {
      throw Object.assign(new Error('Session field no longer matches the expected value'), { code: 'conflict', retryable: false });
    }
    // A replay carries its admitted field basis. For direct writes and older
    // approvals, the input revision still establishes the first CAS candidate.
    if (expectedFieldBasis !== undefined) {
      if (readSessionStateFieldApprovalBasis(metadata, fieldId)?.digest !== expectedFieldBasis.digest) {
        throw new SessionStateFieldApprovalConflict();
      }
      return writeSessionStateFieldToMetadata(metadata, fieldId, value);
    }
    if (firstRead && expectedMetadataRevision !== undefined && (
      !Number.isSafeInteger(expectedMetadataRevision) || expectedMetadataRevision < 0
      || metadataRevision !== expectedMetadataRevision
    )) {
      throw Object.assign(new Error('Reviewed Session metadata revision changed'), { code: 'conflict', retryable: false });
    }
    firstRead = false;
    if (binding?.readMutationBasis) {
      const current = projectNativeJsonValueForTransport(binding.readMutationBasis(metadata));
      if (basis !== undefined && !sameStrictJsonValue(basis, current)) {
        throw Object.assign(new Error('Session field changed during metadata update'), { code: 'conflict', retryable: false });
      }
      basis ??= current;
    }
    return writeSessionStateFieldToMetadata(metadata, fieldId, value);
  };
}

export function applySessionStateFieldMetadataPatch<F extends SessionStateFieldId>(
  metadata: SessionMetadata,
  fieldId: F,
  value: SessionStateFieldWriteValue<F>,
): SessionMetadata {
  return writeSessionStateFieldToMetadata(metadata, fieldId, value);
}

export function buildSessionStateFieldMetadataPatch<F extends SessionStateFieldId>(
  fieldId: F,
  value: SessionStateFieldWriteValue<F>,
): SessionMetadata {
  return applySessionStateFieldMetadataPatch({}, fieldId, value);
}

type PublishSessionStateFieldToMetadataParams<F extends SessionStateFieldId> = Readonly<{
  sessionId: string;
  fieldId: F;
  value: SessionStateFieldWriteValue<F>;
} & (
  | Readonly<{
    updateSessionMetadataWithRetry: (
    sessionId: string,
    updater: (metadata: SessionMetadata) => SessionMetadata,
    ) => Promise<unknown>;
  }>
  | Readonly<{
    metadataPort: MetadataUpdatePort;
    reason: string;
  }>
)>;

export async function publishSessionStateFieldToMetadata<F extends SessionStateFieldId>(
  params: PublishSessionStateFieldToMetadataParams<F>,
): Promise<void> {
  // Mirror engine's `unsupported` gate: view.* and other binding-less fields short-circuit silently.
  // Wave-20: keeps standalone helper symmetric with syncEngine.writeHappierField behavior.
  if (!hasSessionStateFieldMetadataBinding(params.fieldId)) {
    return;
  }
  const updater = createSessionStateFieldMetadataUpdater(params.fieldId, params.value);
  if ('metadataPort' in params) {
    const result = await params.metadataPort.update(
      params.sessionId,
      updater,
      {
        reason: params.reason,
      },
    );
    if (!result.ok) {
      throw new Error(`Session state metadata update failed: ${result.reason}`);
    }
    return;
  }

  await params.updateSessionMetadataWithRetry(params.sessionId, updater);
}

type PublishSessionStateFieldMutationToMetadataParams<F extends SessionStateFieldId> = Readonly<{
  sessionId: string;
  fieldId: F;
  mutateValue: (
    currentValue: SessionStateStoredValue<F>['value'],
    metadata: SessionMetadata,
  ) => SessionStateFieldWriteValue<F>;
} & (
  | Readonly<{
    updateSessionMetadataWithRetry: (
    sessionId: string,
    updater: (metadata: SessionMetadata) => SessionMetadata,
    ) => Promise<unknown>;
  }>
  | Readonly<{
    metadataPort: MetadataUpdatePort;
    reason: string;
  }>
)>;

export async function publishSessionStateFieldMutationToMetadata<F extends SessionStateFieldId>(
  params: PublishSessionStateFieldMutationToMetadataParams<F>,
): Promise<void> {
  const binding = getBinding(params.fieldId);
  if (!binding) {
    return;
  }

  const updater = (metadata: SessionMetadata): SessionMetadata => {
    const current = binding.read(metadata).value;
    const nextValue = params.mutateValue(current, metadata);
    return binding.write(metadata, { value: nextValue });
  };

  if ('metadataPort' in params) {
    const result = await params.metadataPort.update(
      params.sessionId,
      updater,
      {
        reason: params.reason,
      },
    );
    if (!result.ok) {
      throw new Error(`Session state metadata update failed: ${result.reason}`);
    }
    return;
  }

  await params.updateSessionMetadataWithRetry(params.sessionId, updater);
}
