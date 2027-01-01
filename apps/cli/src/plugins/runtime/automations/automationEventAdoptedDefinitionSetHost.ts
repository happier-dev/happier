import { AUTOMATION_EVENT_MISSED_ISSUE_EVIDENCE_HEADER_V1, AUTOMATION_EVENT_WORKFLOW_SUBJECT_INDEX_HEADER_V1 } from '@happier-dev/protocol/automations/event';
import axios from '@/api/client/credentialAxios';
import { isPluginAutomationEventSubjectV1, readPluginAutomationSubjectV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { buildSep3415EventSourceInstanceIdV1, readSep3415ManagedWebhookSourceV1 } from '@happier-dev/protocol/mcp/protocol2026V1';

import { AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, AutomationEventStoredDefinitionsReadHttpRequestV1Schema, AutomationEventTriggerDefinitionStoredPayloadV1Schema } from '@happier-dev/protocol/automations/event';
import { AutomationEventSourceDefinitionV1Schema, type AutomationEventAdmitDefinitionSelectorV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AutomationTriggerDefinitionBindingV1Schema, openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import type { AccountEncryptionCurrentnessResponse, AccountScopedCryptoMaterialSnapshotV1, AutomationEventActionHttpCallerV1, AutomationEventDeclarationReleaseV1, AutomationEventStoredDefinitionProjectionV1, AutomationEventSourcesListInputV1, AutomationEventSourcesListTransportV1, PluginJsonSchemaValidator, PluginMachineMaterializationRefV1, PluginWebhookInvocationReferenceV1 } from '@happier-dev/protocol';

import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { peekObservedAccountEncryptionCurrentness, readAccountEncryptionCurrentnessForRead, readObservedAccountEncryptionCurrentnessWitness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { admitCliReportedAccountMode } from '@/api/client/accountModeAdmission';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import {
  createAutomationAccountEncryptionMaterialSnapshotV1,
  isAvailableE2eeAutomationAccountEncryptionV1,
  resolveValidatedAutomationAccountEncryptionV1,
  resolveAutomationWorkerAccountEncryption,
  type AvailableAutomationAccountEncryptionV1,
  type AdmittedAutomationAccountEncryptionV1,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import type { StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { createAutomationTriggerInstallationEvidenceWriter } from './automationTriggerInstallationEvidence';

import {
  AutomationEventStoredDefinitionsConflictError,
  createAutomationEventAdoptedDefinitionSetV1,
  automationEventMissedIssueEvidenceSupport,
  automationEventWorkflowSubjectIndexSupport,
  extractStoredDefinitionsConflictCode,
  safeReadAutomationEventStoredDefinitionsV1,
  type AutomationEventAdoptedDefinitionForAdmissionV1,
  type AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1,
} from './automationEventAdoptedDefinitionSet';

export { AutomationEventStoredDefinitionsConflictError };

export type AutomationEventStoredDefinitionsHttpTransportV1 = Readonly<{
  read(params: Readonly<{
    caller: AutomationEventActionHttpCallerV1;
    input: AutomationEventSourcesListInputV1;
    previewEnvironmentId?: string;
    webhookInvocationReference?: PluginWebhookInvocationReferenceV1;
    signal?: AbortSignal;
  }>): Promise<unknown>;
}>;

function refusePreviewEnrollment(code: string): never {
  throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

/**
 * The one host-private HTTP hop for stored Event definitions. Its caller is
 * stamped from the current occurrence; no plugin Action or SDK request can
 * create this body.
 */
export function createAutomationEventStoredDefinitionsHttpTransportV1(params: Readonly<{
  credentials: Pick<StoredCredentials, 'token'>;
  requesterOperation?: AutomationEventActionHttpCallerV1['requesterOperation'];
  revalidateCaller(caller: AutomationEventActionHttpCallerV1, signal?: AbortSignal): Promise<boolean>;
}>): AutomationEventStoredDefinitionsHttpTransportV1 {
  return Object.freeze({
    async read(request) {
      const body = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
        v: 1,
        caller: {
          pluginId: request.caller.pluginId,
          occurrenceId: request.caller.occurrenceId,
          sourceCustody: request.caller.sourceCustody,
          materialization: request.caller.materialization,
          ...(params.requesterOperation ? { requesterOperation: params.requesterOperation } : {}),
        },
        input: request.input,
        ...(request.previewEnvironmentId === undefined ? {} : { previewEnvironmentId: request.previewEnvironmentId }),
        ...(request.webhookInvocationReference === undefined
          ? {}
          : { webhookInvocationReference: request.webhookInvocationReference }),
      });
      const publisherHeader = await createDefaultPluginInstallationPublisherHeader({
        method: 'POST',
        path: AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
        body,
      });
      if (!publisherHeader) {
        if (request.previewEnvironmentId !== undefined) return refusePreviewEnrollment('automation_event_publisher_proof_unavailable');
        throw new Error('automation_event_publisher_proof_unavailable');
      }
      request.signal?.throwIfAborted();
      if (!await params.revalidateCaller(request.caller, request.signal)) {
        request.signal?.throwIfAborted();
        if (request.previewEnvironmentId !== undefined) return refusePreviewEnrollment('caller_materialization_not_current');
        throw new Error('automation_event_caller_not_current');
      }
      request.signal?.throwIfAborted();
      let response;
      try {
        response = await axios.post(
          `${resolveServerHttpBaseUrl()}${AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1}`,
          body,
          {
            headers: {
              ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
              Authorization: `Bearer ${params.credentials.token}`,
              [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader,
            },
            timeout: configuration.sessionControlHttpTimeoutMs,
            validateStatus: (status) => status >= 200 && status < 300,
            ...(request.signal ? { signal: request.signal } : {}),
          },
        );
      } catch (error) {
        if (request.previewEnvironmentId !== undefined && axios.isAxiosError(error) && error.response?.status === 401) {
          return refusePreviewEnrollment('credential_scope_denied');
        }
        if (axios.isAxiosError(error) && error.response?.status === 409) {
          throw new AutomationEventStoredDefinitionsConflictError(
            extractStoredDefinitionsConflictCode(error.response.data),
          );
        }
        throw error;
      }
      const parsed = safeReadAutomationEventStoredDefinitionsV1(response.data);
      if (!parsed.success) {
        if (request.previewEnvironmentId !== undefined) return refusePreviewEnrollment('definition_content_unavailable');
        throw parsed.error;
      }
      const result = parsed.data;
      if (response.headers?.[AUTOMATION_EVENT_WORKFLOW_SUBJECT_INDEX_HEADER_V1] === '1') {
        Object.defineProperty(result, automationEventWorkflowSubjectIndexSupport, { value: true });
      }
      if (response.headers?.[AUTOMATION_EVENT_MISSED_ISSUE_EVIDENCE_HEADER_V1] === '1') {
        Object.defineProperty(result, automationEventMissedIssueEvidenceSupport, { value: true });
      }
      return result;
    },
  });
}

function createEmptySignal(): AbortSignal {
  return new AbortController().signal;
}

const unavailableDefinition = { reason: 'definition_content_unavailable' } as const;

/**
 * Opens one stored definition under the Account crypto snapshot its refresh
 * attempt already resolved. It never reads Account currentness itself: the set
 * owns that boundary, and one reading per definition made adoption cost a
 * remote round trip per Automation.
 */
async function projectStoredDefinition(params: Readonly<{
  storedDefinition: AutomationEventStoredDefinitionProjectionV1;
  eventDeclarationRelease: AutomationEventDeclarationReleaseV1;
  transport: AutomationEventSourcesListTransportV1;
  accountEncryption: AvailableAutomationAccountEncryptionV1;
  compilePayloadValidator?: (payloadSchema: object) => PluginJsonSchemaValidator;
  signal?: AbortSignal;
}>): Promise<Readonly<{ value: AutomationEventAdoptedDefinitionForAdmissionV1 }>
  | Readonly<{ reason: 'definition_content_unavailable' | 'client_required' }> | null> {
  const signal = params.signal ?? createEmptySignal();
  const accountEncryption = params.accountEncryption;
  if (signal.aborted) return null;

  const binding = AutomationTriggerDefinitionBindingV1Schema.parse({
    v: 1,
    automationId: params.storedDefinition.automationId,
    triggerId: params.storedDefinition.triggerId,
    triggerRevision: params.storedDefinition.triggerRevision,
    triggerKind: 'pluginEvent',
    eventRef: params.storedDefinition.eventRef,
    sourceSelectorId: params.storedDefinition.sourceSelectorId,
  });
  const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({
    mode: accountEncryption.witness.mode,
    binding,
    envelope: params.storedDefinition.storedDefinitionEnvelope,
    ...(isAvailableE2eeAutomationAccountEncryptionV1(accountEncryption)
      ? { material: accountEncryption.material.material }
      : {}),
  });
  if (opened.kind === 'materialUnavailable') return { reason: 'client_required' };
  if (opened.kind !== 'available') return unavailableDefinition;
  const payload = createStoredReadSchema(AutomationEventTriggerDefinitionStoredPayloadV1Schema).safeParse(
    opened.definition,
  );
  if (!payload.success) return unavailableDefinition;
  const subjectDeclaration = { subjectServerId: params.storedDefinition.subjectServerId,
    subjectProjections: params.storedDefinition.subjectProjections, subjectKinds: params.storedDefinition.subjectKinds };
  if (accountEncryption.witness.mode === 'e2ee' && payload.data.subject?.kind === 'plugin') {
    const subject = payload.data.subject;
    const admitted = readPluginAutomationSubjectV1({ ...subject,
      subjectKinds: (subjectDeclaration.subjectKinds ?? []).map(definition => ({ pluginId: params.storedDefinition.eventRef.pluginId, definition })),
    });
    if (!admitted.ok || admitted.subject.serverId !== subjectDeclaration.subjectServerId
      || !isPluginAutomationEventSubjectV1(admitted.subject, {
        pluginId: params.storedDefinition.eventRef.pluginId, subjectProjections: subjectDeclaration.subjectProjections,
      })) return unavailableDefinition;
  }
  let payloadValidator: PluginJsonSchemaValidator;
  try {
    payloadValidator = (params.compilePayloadValidator ?? compilePluginJsonSchema)(params.storedDefinition.payloadSchema);
  } catch {
    return unavailableDefinition;
  }
  if (params.transport.kind !== params.storedDefinition.observationTransport.kind) return unavailableDefinition;
  // On an encrypted Account the Home's readable copy only selects the preview Environment the sealed definition names.
  const selectedPreview = params.storedDefinition.deploymentPreview;
  const deploymentPreview = accountEncryption.witness.mode === 'plain' || (selectedPreview !== undefined
    && payload.data.deploymentPreview?.serverId === selectedPreview.serverId
    && payload.data.deploymentPreview.environmentId === selectedPreview.environmentId) ? selectedPreview : undefined;
  const projected = AutomationEventSourceDefinitionV1Schema.safeParse({
    ...(params.storedDefinition.filterPolicy ? { filterPolicy: params.storedDefinition.filterPolicy } : {}),
    ...(params.storedDefinition.observationOnly ? { observationOnly: params.storedDefinition.observationOnly } : {}),
    ...(deploymentPreview ? { deploymentPreview } : {}),
    automationId: params.storedDefinition.automationId,
    triggerId: params.storedDefinition.triggerId,
    triggerRevision: params.storedDefinition.triggerRevision,
    eventRef: params.storedDefinition.eventRef,
    sourceInstanceId: payload.data.sourceInstanceId,
    sourceSelectorId: params.storedDefinition.sourceSelectorId,
    sourceContractVersion: params.storedDefinition.sourceContractVersion,
    sourceConfig: payload.data.sourceConfig,
    ...(payload.data.subject === undefined ? {} : { subject: payload.data.subject }),
    observationTransport: params.storedDefinition.observationTransport,
    filter: payload.data.filter,
    ...(payload.data.overlapPolicy === undefined ? {} : { overlapPolicy: payload.data.overlapPolicy }),
    maximumObservationAgeMs: payload.data.maximumObservationAgeMs,
  });
  if (!projected.success) return unavailableDefinition;
  if (projected.data.observationTransport.kind === 'durablePush') {
    const managedSep3415Source = accountEncryption.witness.mode === 'e2ee' && readSep3415ManagedWebhookSourceV1(
      params.storedDefinition.eventRef, payload.data.sourceConfig,
    );
    const routingSource = payload.data.webhookRoutingSourceInstanceId ?? (
      managedSep3415Source ? buildSep3415EventSourceInstanceIdV1(managedSep3415Source)
        : params.storedDefinition.managedRepositoryHook ? payload.data.sourceInstanceId : undefined
    );
    if (routingSource === undefined) return unavailableDefinition;
    return {
      value: {
        definition: { ...projected.data, webhookRoutingSourceInstanceId: routingSource },
        payloadValidator,
        subjectDeclaration,
        eventDeclarationRelease: params.eventDeclarationRelease,
      },
    };
  }
  if (payload.data.webhookRoutingSourceInstanceId !== undefined) return unavailableDefinition;
  return {
    value: {
      definition: projected.data,
      payloadValidator,
      subjectDeclaration,
      eventDeclarationRelease: params.eventDeclarationRelease,
    },
  };
}

/** Open the finite preview projection through the same envelope owner as the observer. */
export async function readAutomationEventPreviewEnrollmentForHost(input: Readonly<{
  caller: AutomationEventActionHttpCallerV1;
  credentials: StoredCredentials;
  templateRef: Readonly<{ serverId: string; environmentId: string }>;
  enrollment?: AutomationEventAdmitDefinitionSelectorV1;
  transport: AutomationEventStoredDefinitionsHttpTransportV1;
  signal: AbortSignal;
}>) {
  // The finite template qualifier makes Home select the enrolled transport.
  const parsedPage = safeReadAutomationEventStoredDefinitionsV1(await input.transport.read({
    caller: input.caller, previewEnvironmentId: input.templateRef.environmentId, signal: input.signal,
    input: { transport: { kind: 'checkpointedPull' }, pageSize: 1, ...(input.enrollment ? { definition: input.enrollment } : {}) },
  }));
  input.signal.throwIfAborted();
  if (!parsedPage.success) return refusePreviewEnrollment('definition_content_unavailable');
  const page = parsedPage.data;
  if (page.kind !== 'page' || page.nextCursor || page.definitions.length !== 1) {
    return refusePreviewEnrollment('event_contribution_not_current');
  }
  const storedDefinition = page.definitions[0]!;
  const template = storedDefinition.deploymentPreview;
  if (template?.serverId !== input.templateRef.serverId || template.environmentId !== input.templateRef.environmentId) {
    return refusePreviewEnrollment('event_contribution_not_current');
  }
  const accountEncryption = await resolveAutomationWorkerAccountEncryption({
    token: input.credentials.token, credentials: input.credentials, signal: input.signal,
  });
  input.signal.throwIfAborted();
  if (accountEncryption.kind === 'retry') return refusePreviewEnrollment('client_required');
  if (accountEncryption.kind === 'unavailable') {
    const failure = parseActionExecuteFailure(accountEncryption.cause);
    if (failure) throw createActionExecuteFailureError(failure);
    return refusePreviewEnrollment('account_encryption_currentness_unavailable');
  }
  const projected = await projectStoredDefinition({ storedDefinition, eventDeclarationRelease: page.eventDeclarationRelease,
    transport: { kind: storedDefinition.observationTransport.kind }, accountEncryption, signal: input.signal });
  input.signal.throwIfAborted();
  if (!projected) return refusePreviewEnrollment('definition_content_unavailable');
  if ('reason' in projected) return refusePreviewEnrollment(projected.reason);
  if (!projected.value.definition.deploymentPreview) return refusePreviewEnrollment(WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1);
  return projected.value.definition;
}

/**
 * Composes the existing exact current-occurrence and Account-currentness
 * owners into one E3 definition set. It starts no work itself; its consumer
 * explicitly refreshes and may expose only the resulting adopted lookup.
 * Stored definitions are opened only after the occurrence-local Account
 * currentness/material owner approves their exact current mode.
 */
export function createAutomationEventAdoptedDefinitionSetHostV1(params: Readonly<{
  credentials: StoredCredentials;
  caller: PluginMachineMaterializationRefV1;
  occurrenceId: string;
  sourceCustody: import('@happier-dev/protocol').PluginSourceCustodyV1;
  transport: AutomationEventSourcesListTransportV1;
  occurrenceSignal: AbortSignal;
  isOccurrenceCurrent(): boolean;
  onAdopted?(): void;
  revalidateCallerMaterialization(
    caller: PluginMachineMaterializationRefV1,
    signal?: AbortSignal,
  ): Promise<boolean>;
  revalidateCallerOccurrence(
    caller: Readonly<{ pluginId: string; occurrenceId: string }>,
    signal?: AbortSignal,
  ): Promise<boolean>;
  readStoredDefinitions?: AutomationEventStoredDefinitionsHttpTransportV1['read'];
  beforeReadStoredDefinitions?: (signal?: AbortSignal) => Promise<void>;
  onStoredDefinitionsReadStart?: () => (result: unknown) => void;
  resolveAccountEncryptionCurrentness?: (
    signal?: AbortSignal,
  ) => Promise<AccountEncryptionCurrentnessResponse>;
  resolveAccountEncryptionMaterial?: (
    signal?: AbortSignal,
  ) => Promise<AccountScopedCryptoMaterialSnapshotV1 | null>;
}>): AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1 {
  const readStoredDefinitions = params.readStoredDefinitions
    ?? createAutomationEventStoredDefinitionsHttpTransportV1({
      credentials: params.credentials,
      revalidateCaller: async (caller, signal) => (
        params.isOccurrenceCurrent()
        && await params.revalidateCallerMaterialization(caller.materialization, signal)
        && await params.revalidateCallerOccurrence({
          pluginId: caller.pluginId,
          occurrenceId: caller.occurrenceId,
        }, signal)
        && params.isOccurrenceCurrent()
      ),
    }).read;
  // Opening stored definitions is a read: borrow the held Account observation.
  const resolveAccountEncryptionCurrentness = params.resolveAccountEncryptionCurrentness
    ?? (async (signal?: AbortSignal) => await readAccountEncryptionCurrentnessForRead({
      credentials: params.credentials, token: params.credentials.token,
      ...(signal ? { signal } : {}),
    }));
  const resolveAdmissionAccountEncryptionCurrentness = async (
    mode: AccountEncryptionCurrentnessResponse['mode'],
    signal?: AbortSignal,
  ) => {
    if (params.resolveAccountEncryptionCurrentness) return await params.resolveAccountEncryptionCurrentness(signal);
    if (mode !== 'plain') return await resolveAccountEncryptionCurrentness(signal);
    // Refresh through the active owner so its next read sees the exact Plain admission.
    const request = { token: params.credentials.token, serverBaseUrl: resolveServerHttpBaseUrl(),
      ...(signal ? { signal } : {}) };
    const observed = readObservedAccountEncryptionCurrentnessWitness(request, { refresh: true });
    if (!observed) return await fetchAccountEncryptionCurrentness({ ...request, credentials: params.credentials });
    const witness = await observed;
    await admitCliReportedAccountMode(witness.mode, params.credentials);
    return witness;
  };
  const resolveAccountEncryptionMaterial = params.resolveAccountEncryptionMaterial
    ?? (async (_signal?: AbortSignal) =>
      createAutomationAccountEncryptionMaterialSnapshotV1(params.credentials));
  // One Account crypto/currentness owner for every boundary this set has;
  // only the currentness source differs between reads and admission.
  const resolveAccountEncryptionFrom = (
    readCurrentness: typeof resolveAccountEncryptionCurrentness,
    preserveReadFailure = false,
  ) => async (signal?: AbortSignal): Promise<AdmittedAutomationAccountEncryptionV1 | null> => {
    const accountEncryption = await resolveValidatedAutomationAccountEncryptionV1({
      signal: signal ?? createEmptySignal(),
      resolveAccountEncryptionCurrentness: readCurrentness,
      resolveAccountEncryptionMaterial,
    });
    if (preserveReadFailure && accountEncryption.kind === 'unavailable' && accountEncryption.cause !== undefined) {
      throw accountEncryption.cause;
    }
    return accountEncryption.kind === 'available' ? accountEncryption : null;
  };
  const resolveAccountEncryption = resolveAccountEncryptionFrom(resolveAccountEncryptionCurrentness);

  const compiledValidators = new Map<string, PluginJsonSchemaValidator>();
  params.occurrenceSignal.addEventListener('abort', () => compiledValidators.clear(), { once: true });
  const compileCachedPayloadValidator = (payloadSchema: object): PluginJsonSchemaValidator => {
    const key = createCanonicalJsonSigningInput(payloadSchema);
    const cached = compiledValidators.get(key);
    if (cached) return cached;
    const compiled = compilePluginJsonSchema(payloadSchema);
    compiledValidators.set(key, compiled);
    return compiled;
  };

  return createAutomationEventAdoptedDefinitionSetV1({
    caller: params.caller,
    transport: params.transport,
    occurrenceSignal: params.occurrenceSignal,
    isOccurrenceCurrent: params.isOccurrenceCurrent,
    onAdopted: params.onAdopted,
    revalidateCallerMaterialization: params.revalidateCallerMaterialization,
    resolveAccountEncryption,
    isObservedAccountContentCurrent(witness) {
      const observed = peekObservedAccountEncryptionCurrentness({
        token: params.credentials.token, serverBaseUrl: resolveServerHttpBaseUrl(),
      });
      return observed !== null && sameAutomationAccountContentIdentityV1(observed, witness);
    },
    writeInstallationEvidence: createAutomationTriggerInstallationEvidenceWriter(params.credentials),
    resolveAdmissionAccountEncryption: (mode, signal) =>
      resolveAccountEncryptionFrom(
        (currentnessSignal) => resolveAdmissionAccountEncryptionCurrentness(mode, currentnessSignal),
        mode === 'plain',
      )(signal),
    readStoredDefinitions: async (request) => {
      if (params.beforeReadStoredDefinitions) {
        await params.beforeReadStoredDefinitions(request.signal);
        request.signal?.throwIfAborted();
      }
      const observeReadResult = params.onStoredDefinitionsReadStart?.();
      const result = await readStoredDefinitions({
        ...request,
        caller: {
          pluginId: params.caller.pluginId,
          occurrenceId: params.occurrenceId,
          sourceCustody: params.sourceCustody,
          materialization: params.caller,
        },
      });
      observeReadResult?.(result);
      return result;
    },
    projectStoredDefinition: async ({
      storedDefinition,
      eventDeclarationRelease,
      accountEncryption,
      signal,
    }) => {
      const projected = await projectStoredDefinition({
        storedDefinition,
        eventDeclarationRelease,
        accountEncryption,
        transport: params.transport,
        compilePayloadValidator: compileCachedPayloadValidator,
        ...(signal ? { signal } : {}),
      });
      return projected && 'value' in projected ? projected.value : null;
    },
  });
}
