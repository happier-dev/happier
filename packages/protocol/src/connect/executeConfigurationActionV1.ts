import { removeAgentConnectedAccountDefaultsForDeletedTarget, resolveAgentConnectedAccountPurposeDefaults, writeAgentConnectedServiceDefault, writeConnectedAccountPurposeDefault } from '../account/settings/connectedServicesSettings.js';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { readBuiltInLegacyConnectedServiceIdForQualifiedService } from './connectedServiceBindings.js';
import type { QualifiedConnectedAccountPurposeBindingsV1, QualifiedConnectedAccountPurposeBindingTargetV1 } from './connectedAccountPurposeBindings.js';
import { writeAgentDefaultChoice, type AgentDefaultChoiceAgent } from './agentDefaultChoices.js';
import { sameQualifiedConnectedAccountRef, QualifiedConnectedAccountRefSchema } from './qualifiedConnectedAccountPersistence.js';
import type { ConnectedMetadataCleanupV1 } from './connectedMetadataCatalogV1.js';
import type { QualifiedAcknowledgementSubject, QualifiedConnectedEntityRef } from './connectedAccountPresentationRowsV1.js';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from './qualifiedConnectedAccountsV4QueryCodec.js';
import { buildQualifiedConnectedAccountGroupMutationRequestV4 } from './qualifiedConnectedAccountGroupRequestsV4.js';
import { isQualifiedConnectedAccountProfileUsableV4, qualifiedConnectedAccountGroupMemberSelectorKeyV4, readQualifiedConnectedAccountGroupMemberSelectorV4 } from './qualifiedConnectedAccountProjectionsV4.js';
import { QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupResponseV4Schema, QualifiedConnectedAccountQuotaNotFoundV4Schema, QualifiedConnectedAccountSuccessV4Schema, QualifiedConnectedAccountCredentialDeleteV4Schema, QualifiedConnectedAccountCredentialDeleteResponseV4Schema, sameQualifiedConnectedAccountGroupRef, type QualifiedConnectedAccountGroupRef } from './qualifiedConnectedAccountsV4.js';
import { assertConnectedAccountOperationTransportV1, buildConnectedAccountListDescriptionCommand, ConnectedAccountDaemonCommandSchema, ConnectedAccountAttemptResponseSchema, ConnectedAccountDaemonControlResponseSchema, ConnectedAccountRevokeResponseV1Schema, type ConnectedAccountDaemonCommand, type ConnectedAccountDaemonControlCommand, type ConnectedAccountDaemonControlResponse } from './connectedAccountDaemonRpcV1.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION, CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1 } from './configurationActionIdsV1.js';
import { PluginJsonValueV2Schema } from '../plugins/contributions/jsonSchema.js';
import { PluginDiagnosticDataV1Schema } from '../daemon/pluginContributionIntrospection.js';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { ConnectedServiceQuotaRecoveryCreditConsumeResponseV1Schema } from '../sessions/work/state/sessionWorkStateRpc.js';
import { AccountProfileSchema } from '../account/profile.js';
import { deriveAccountHealth, worstAccountHealth } from './accountHealth.js';
import {
  CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1 as inputs,
  CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 as outputs,
  reorderConnectedServicePoolMembersV1,
  type ConnectedAccountSavedSecretCleanupV1,
  type ConnectedServiceConfigurationActionIdV1,
  type ConnectedServiceSetupCatalog,
} from './configurationActionsV1.js';
import { ConnectedServiceQuotaGetResultV1Schema, ProviderAccountUsageReadErrorV1, type ConnectedServiceQuotaGetInputV1 } from './providerAccountUsageHistory.js';
import type { TeamCredentialQuotaReadResult } from '../providers/brokerRouteGrantV1.js';
import type { ConnectedServicePoolSelectionGetRequestV1 } from './connectedServicePoolSelection.js';
import { classifyHomeDomainHttpMutationFailureV1 } from '../actions/homeDomainHttpBinding.js';
import { resolveConnectedAccountDirectExportContractV1, isAccountDirectConnectedAccountModeV1, isConnectedAccountApiKeyModeV1, listAccountDirectSecretCredentialKeysV1, nameNewConnectedAccountSecretV1, type PluginConnectedAccountAuthenticationModeV2 } from './pluginConnectedAccountAuthenticationV2.js';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1, type SharedSavedSecretReferenceSelectionV1 } from '../account/settings/savedSecretReferenceV1.js';
import type { SharedSavedSecretUpdateInputV1 } from '../account/settings/savedSecretResourceUpdateInputV1.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '../plugins/actions/jsonSchemaValidation.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from './qualifiedConnectedAccountContentEnvelope.js';
import { parseQualifiedConnectedAccountCredentialPlaintextV1, projectQualifiedConnectedAccountCredentialPlaintextV1 } from './legacyConnectedServiceCompatibility.js';
import { QualifiedConnectedAccountCredentialCreateV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema, type QualifiedConnectedAccountCredentialSnapshotV4 } from './qualifiedConnectedAccountsV4.js';
import type { StoredJsonContentEnvelope } from '../storage/storedJsonContentEnvelope.js';
import { normalizeConnectedAccountConfigurationV1, normalizeConnectedAccountConfigurationSecretValuesV1, replaceConnectedServiceConfigurationCatalogV1,
  type ConnectedServiceConfigurationCatalogHostV1 } from './connectedServiceConfigurationCatalogV1.js';
export { normalizeConnectedAccountConfigurationV1, normalizeConnectedAccountConfiguredOrigin, replaceConnectedServiceConfigurationCatalogV1 } from './connectedServiceConfigurationCatalogV1.js';
export type { ConnectedServiceConfigurationCatalogHostV1, ConnectedServiceConfigurationCatalogWriteV1 } from './connectedServiceConfigurationCatalogV1.js';

type QuotaResetInput = ReturnType<(typeof inputs)['connectedServices.quota.reset']['parse']>;
/** One field admission for daemon authentication and declared Account-direct credentials. */
export function areConnectedAccountManualFieldsValidV1(mode: Extract<PluginConnectedAccountAuthenticationModeV2, { kind: 'manual' }>,
  values: Readonly<Record<string, string>>, selectedSecrets: Readonly<Record<string, SharedSavedSecretReferenceSelectionV1>> = {}): boolean {
  const ids = new Set(mode.fields.map(field => field.id));
  try {
    return Object.keys(values).every(id => ids.has(id))
      && Object.keys(selectedSecrets).every(id => ids.has(id) && !Object.hasOwn(values, id)
        && mode.fields.some(field => field.id === id && field.secret))
      && mode.fields.every(field => Object.hasOwn(selectedSecrets, field.id)
        || isValidPluginJsonSchemaValue(compilePluginJsonSchema(field.schema), values[field.id] ?? ''));
  } catch { return false; }
}
export type ConnectedAccountPurposeMutationV1 = Readonly<{
  purposeBindings: QualifiedConnectedAccountPurposeBindingsV1;
}>;
export type ConnectedAccountPurposeMutationIntentV1 = (purposeBindings: QualifiedConnectedAccountPurposeBindingsV1) => ConnectedAccountPurposeMutationV1 | null;
export type ConnectedServiceConfigurationActionHostV1 = Readonly<{
  /** Held descriptors by default; explicit refresh invalidates existing demanded projections only. */
  readSetupCatalog?(input: Readonly<{ refresh?: boolean }>): Promise<ConnectedServiceSetupCatalog>;
  configurationCatalog?: ConnectedServiceConfigurationCatalogHostV1;
  /** Fresh Account-mode admission and the canonical credential envelope codec; no Machine or provider access. */
  sealAccountCredential?(payload: ReturnType<typeof projectQualifiedConnectedAccountCredentialPlaintextV1>): Promise<StoredJsonContentEnvelope>;
  /** Existing Account-scoped snapshot owner for entered-key edits and incumbent revision admission. */
  readAccountCredential?(ref: QualifiedConnectedAccountCredentialSnapshotV4['ref']): Promise<QualifiedConnectedAccountCredentialSnapshotV4 | null>;
  openAccountCredential?(content: StoredJsonContentEnvelope): Promise<unknown>;
  withdrawBrokerAccountCredential?(credential: QualifiedConnectedAccountCredentialSnapshotV4): Promise<void>;
  /** The App records the account the person agreed to add before the Pool changes. */
  renewPoolSharesForAccount?(pool: QualifiedConnectedAccountGroupRef, accountId: string): Promise<ActionExecuteFailure | null>;
  /**
   * The Saved Secret owner's update content for held resources, sealed but not
   * sent: the Home applies it inside the credential write's own transaction.
   */
  prepareAccountCredentialSecretRotations?(input: Readonly<{ secrets: readonly Readonly<{ resourceId: string; value: string }>[] }>):
    Promise<Readonly<{ status: 'prepared'; updates: readonly SharedSavedSecretUpdateInputV1[] }>
      | Readonly<{ status: 'conflict' | 'unavailable' }>>;
  /** A fresh opaque Saved Secret resource identity for a declared credential secret. */
  createSavedSecretResourceId?(): string | Promise<string>;
  /**
   * The Saved Secret resource owner's one transaction: create `secrets` and the
   * credential that references them, or neither. The credential content is
   * already sealed; the host seals only the resources.
   */
  promoteAccountCredentialSecrets?(input: Readonly<{
    secrets: readonly Readonly<{ resourceId: string; displayName: string; kind: 'apiKey'; value: string }>[];
    credential: ReturnType<typeof QualifiedConnectedAccountCredentialMutationV4Schema.parse>;
  }>): Promise<'applied' | 'conflict' | 'unavailable' | 'outcome_unknown' | 'invalid'>;
  /** Reuse the Saved Secret owner and keep the successful revoke receipt if cleanup cannot settle. */
  deleteCreatedAccountSecrets?(input: Readonly<{ account: QualifiedConnectedAccountCredentialSnapshotV4['ref'];
    resourceIds: readonly string[] }>): Promise<ConnectedAccountSavedSecretCleanupV1>;
  /** Authenticated transport for the invocation's exact Home. */
  request(input: Readonly<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: unknown; reviewOnly?: true;
    expectedEffect?: 'qualified-connected-group-delete' | 'qualified-connected-credential-create' | 'qualified-connected-credential-delete' }>): Promise<unknown>;
  /** One acknowledged purpose catalog CAS. */
  mutatePurposeBindings(mutate: ConnectedAccountPurposeMutationIntentV1): Promise<void>;
  resolveAgent(agentId: string, machineId?: string): Promise<AgentDefaultChoiceAgent | null>;
  /** The installed consumer projection admits the exact target and retains its currentness. */
  admitPurposeTarget?(input: ReturnType<(typeof inputs)['connectedServices.purposes.default.set']['parse']>
    & Readonly<{ target: QualifiedConnectedAccountPurposeBindingTargetV1 }>): Promise<(() => void) | null>;
  resetQuota(input: QuotaResetInput): Promise<unknown>;
  /** Open B only through the captured Account's canonical reader. */
  readQuota?(input: ConnectedServiceQuotaGetInputV1): Promise<unknown>;
  refreshAccountQuota?(account: QualifiedConnectedAccountCredentialSnapshotV4['ref']): Promise<{ applied: true } | ActionExecuteFailure>;
  readTeamCredentialQuota?(input: Readonly<{ resourceId: string }>): Promise<TeamCredentialQuotaReadResult>;
  setSubscriptionPrice?(input: ReturnType<(typeof inputs)['connectedServices.subscription.price.set']['parse']>): Promise<void>;
  /** Read the incumbent machine selector; never change its active account. */
  readPoolSelection?(input: ConnectedServicePoolSelectionGetRequestV1): Promise<unknown>;
  controlCommand?(machineId: string | undefined, command: ConnectedAccountDaemonControlCommand): Promise<unknown>;
  /** The shared authentication owner resolves continuations from their addressed record. */
  authenticationCommand?(machineId: string | undefined, command: ConnectedAccountDaemonCommand): Promise<unknown>;
  listPendingAuthenticationAttempts?(input: ReturnType<(typeof inputs)['connectedServices.authentication.pending.list']['parse']>): Promise<unknown>;
  /** The executing client's OS/browser boundary, never an authenticated provider mutation. */
  openBillingDestination?(url: string): Promise<void>;
  setIdentityPrivacy?: (hidden: boolean) => void;
  setConnectedLabel?(input: Readonly<{ subject: QualifiedConnectedEntityRef; label: string | null }>): Promise<void>;
  setConnectedAcknowledgement?(input: Readonly<{ subject: QualifiedAcknowledgementSubject; acknowledged: boolean | null }>): Promise<void>;
  /** Capture transfer inventory while the entity still exists; failure never blocks the primary delete. */
  prepareConnectedMetadataCleanup?(input: Readonly<{ subject: QualifiedConnectedEntityRef }>): Promise<void>;
  cleanupConnectedMetadata?(input: Readonly<{ subject: QualifiedConnectedEntityRef }>): Promise<void>;
  assertCurrent(): void;
}>;

function readGroup(value: unknown, expected: QualifiedConnectedAccountGroupRef) {
  const { group } = QualifiedConnectedAccountGroupResponseV4Schema.parse(value);
  if (!sameQualifiedConnectedAccountGroupRef(group.ref, expected)) {
    throw Object.assign(new Error('qualified_connected_accounts_inconsistent_peer'), { code: 'qualified_connected_accounts_inconsistent_peer' });
  }
  return group;
}

async function prepareMetadataCleanup(host: ConnectedServiceConfigurationActionHostV1, subject: QualifiedConnectedEntityRef): Promise<boolean> {
  if (!host.prepareConnectedMetadataCleanup) return false;
  try { await host.prepareConnectedMetadataCleanup({ subject }); return true; }
  catch { return false; }
}

async function cleanupDeletedSubject(host: ConnectedServiceConfigurationActionHostV1, subject: QualifiedConnectedEntityRef,
  prepared: boolean, mutatePurpose: ConnectedAccountPurposeMutationIntentV1): Promise<ConnectedMetadataCleanupV1> {
  let pending = !prepared || !host.cleanupConnectedMetadata;
  // Both owners get an attempt: failure in purpose cleanup must not hide an
  // independently writable presentation catalog, or erase the primary receipt.
  try { host.assertCurrent(); await host.mutatePurposeBindings(mutatePurpose); }
  catch { pending = true; }
  if (host.cleanupConnectedMetadata) {
    try { host.assertCurrent(); await host.cleanupConnectedMetadata({ subject }); }
    catch { pending = true; }
  }
  return pending ? { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } : { status: 'complete' };
}

/** Carry the host projector's diagnostic into the existing public Action envelope. */
function connectedAccountControlActionFailure(
  response: Extract<ConnectedAccountDaemonControlResponse, { status: 'unavailable' }>,
): ActionExecuteFailure {
  const diagnostic = PluginDiagnosticDataV1Schema.safeParse(response.diagnostic);
  return { ok: false, errorCode: response.code,
    error: diagnostic.success ? diagnostic.data.message ?? response.code : response.code,
    ...(diagnostic.success ? { details: { diagnostic: diagnostic.data } } : {}) };
}

/** Capture the incumbent revision for approval; never invoke the revoke writer here. */
export async function prepareConnectedServiceRevokeInputV1(
  host: ConnectedServiceConfigurationActionHostV1,
  input: unknown,
) {
  host.assertCurrent();
  const args = inputs['connectedServices.accounts.revoke'].parse(input);
  if (args.emergencyRevoke || args.expectedCredentialRevision !== undefined) return args;
  const brokerCredential = args.machineId && host.withdrawBrokerAccountCredential
    ? await host.readAccountCredential?.(args.account) : undefined;
  host.assertCurrent();
  if (!args.machineId || brokerCredential?.metadata.secretLocation === 'broker') {
    if (!host.readAccountCredential) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' } as const;
    const credential = brokerCredential ?? await host.readAccountCredential(args.account);
    host.assertCurrent();
    if (!credential || credential.revisionSemantics !== 'revisioned') {
      return { ok: false, errorCode: 'connected_account_control_unavailable', error: 'connected_account_control_unavailable' } as const;
    }
    return inputs['connectedServices.accounts.revoke'].parse({ ...args, expectedCredentialRevision: credential.credentialRevision });
  }
  if (!host.controlCommand) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' } as const;
  const admission = ConnectedAccountDaemonControlResponseSchema.parse(await host.controlCommand(args.machineId, {
    operation: 'describeService', service: args.account.service, requiredOperation: 'credential_delete',
  }));
  host.assertCurrent();
  if (admission.status === 'unavailable') return connectedAccountControlActionFailure(admission);
  try {
    assertConnectedAccountOperationTransportV1(admission, args.account.service, { kind: 'v4' });
  } catch {
    return { ok: false, errorCode: 'connected_account_v4_operation_unsupported', error: 'connected_account_v4_operation_unsupported' } as const;
  }
  if (admission.status !== 'described') return { ok: false, errorCode: 'connected_account_control_unavailable', error: 'connected_account_control_unavailable' } as const;
  const profile = admission.accounts.find((candidate) => sameQualifiedConnectedAccountRef(candidate.ref, args.account));
  if (!profile) return { ok: false, errorCode: 'connected_account_control_unavailable', error: 'connected_account_control_unavailable' } as const;
  if (profile.revisionSemantics !== 'revisioned') {
    return { ok: false, errorCode: 'connected_account_legacy_operation_unsupported', error: 'connected_account_legacy_operation_unsupported' } as const;
  }
  return inputs['connectedServices.accounts.revoke'].parse({ ...args, expectedCredentialRevision: profile.credentialRevision });
}

/** Read the exact requested pool and validate the Machine's response before disclosing it. */
export async function readConnectedServicePoolSelectionV1(
  host: Pick<ConnectedServiceConfigurationActionHostV1, 'assertCurrent' | 'readPoolSelection'>,
  input: unknown,
) {
  const actionId = 'connectedServices.pools.selection.get';
  const args = inputs[actionId].parse(input);
  if (!host.readPoolSelection) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' } as const;
  const value = await host.readPoolSelection(args);
  host.assertCurrent();
  const result = outputs[actionId].parse(value);
  if ('group' in result && !sameQualifiedConnectedAccountGroupRef(result.group, args.group)) {
    throw Object.assign(new Error('qualified_connected_accounts_inconsistent_peer'), { code: 'qualified_connected_accounts_inconsistent_peer' });
  }
  if ('group' in result && args.hypothetical && (!result.hypothetical
      || result.hypothetical.strategy !== result.selection.decisionTrace.strategy
      || (args.hypothetical.strategy !== undefined && result.hypothetical.strategy !== args.hypothetical.strategy)
      || (args.hypothetical.atMs !== undefined && result.hypothetical.atMs !== args.hypothetical.atMs))) {
    return { ok: false, errorCode: 'connected_account_daemon_response_invalid', error: 'connected_account_daemon_response_invalid' } as const;
  }
  return result;
}

/** Thin Action adapter over the existing settings writers, pool endpoints and reset RPC. */
export async function executeConnectedServiceConfigurationActionV1(
  host: ConnectedServiceConfigurationActionHostV1,
  actionId: ConnectedServiceConfigurationActionIdV1,
  input: unknown,
): Promise<unknown> {
  host.assertCurrent();
  for (const [operation, id] of Object.entries(CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION)) {
    if (id !== actionId) continue;
    if (!host.authenticationCommand) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const args = inputs[id].parse(input);
    const { machineId, ...operands } = { ...args, machineId: 'machineId' in args ? args.machineId : undefined };
    const command = ConnectedAccountDaemonCommandSchema.parse({ ...operands, operation });
    const response = ConnectedAccountAttemptResponseSchema.parse(await host.authenticationCommand(machineId, command));
    host.assertCurrent();
    return response;
  }
  try {
  switch (actionId) {
    case 'connectedServices.accounts.testConnection': {
      const args = inputs[actionId].parse(input);
      if (!host.controlCommand) return outputs[actionId].parse({ status: 'unsupported',
        code: 'connected_account_connection_test_unsupported', reason: 'This service does not provide a connection test.' });
      const response = ConnectedAccountDaemonControlResponseSchema.parse(await host.controlCommand(args.machineId,
        { operation: 'testConnection', account: args.account }));
      host.assertCurrent();
      if (response.status === 'unavailable') return connectedAccountControlActionFailure(response);
      if (response.status === 'connectionTested') return outputs[actionId].parse(response.result);
      return { ok: false, errorCode: 'code' in response ? response.code : 'connected_account_control_unavailable',
        error: 'code' in response ? response.code : 'connected_account_control_unavailable' };
    }
    case 'connectedServices.accounts.credentials.save': {
      const args = inputs[actionId].parse(input);
      if (!host.configurationCatalog || !host.sealAccountCredential) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const mode = await host.configurationCatalog.resolveMode({ kind: 'service', service: args.account.service, modeId: args.modeId });
      host.assertCurrent();
      if (!isAccountDirectConnectedAccountModeV1(mode)) return { ok: false, errorCode: 'connected_account_direct_save_unsupported', error: 'connected_account_direct_save_unsupported' };
      if (!areConnectedAccountManualFieldsValidV1(mode, args.fields, args.selectedSecrets)) return { ok: false, errorCode: 'connected_account_manual_fields_invalid', error: 'connected_account_manual_fields_invalid' };
      const fieldKeys = mode.accountDirectSave === true ? null : mode.accountDirectSave.fieldKeys;
      const secretKeys = listAccountDirectSecretCredentialKeysV1(mode);
      const entered = Object.entries(args.fields).map(([fieldId, value]) => [fieldKeys?.[fieldId] ?? fieldId, value] as const);
      const selected = Object.entries(args.selectedSecrets ?? {}).map(([fieldId, selection]) => {
        const resource = parseSavedSecretRefV1(selection.ref);
        if (resource.kind !== 'shared_resource') throw new Error('connected_account_manual_fields_invalid');
        return { key: fieldKeys?.[fieldId] ?? fieldId, ...selection, resourceId: resource.resourceId };
      });
      // A declared secret field is one Saved Secret resource; the credential keeps its reference only.
      const createResourceId = host.createSavedSecretResourceId;
      const promote = host.promoteAccountCredentialSecrets;
      let heldRefs: Readonly<Record<string, string>> = {};
      if (args.expectedCredentialRevision !== undefined && entered.some(([key]) => secretKeys.has(key))) {
        if (!host.readAccountCredential || !host.openAccountCredential) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const held = await host.readAccountCredential(args.account);
        host.assertCurrent();
        if (!held || !sameQualifiedConnectedAccountRef(held.ref, args.account) || held.authenticationModeId !== mode.id
          || held.revisionSemantics !== 'revisioned' || held.credentialRevision !== args.expectedCredentialRevision
          || held.configurationRevision !== null) return { ok: false, errorCode: 'connected_account_credential_changed', error: 'connected_account_credential_changed' };
        heldRefs = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: args.account, authenticationModeId: mode.id,
          plaintext: await host.openAccountCredential(held.content), metadata: held.metadata }).secretRefs ?? {};
      }
      const enteredSecretFields = entered.filter(([key]) => secretKeys.has(key));
      const createsSeveral = enteredSecretFields.filter(([key]) => !heldRefs[key]).length > 1;
      const enteredSecrets = await Promise.all(enteredSecretFields.map(async ([key, value]) => {
        const field = mode.fields.find(candidate => candidate.id === secretKeys.get(key));
        const title = typeof field?.title === 'string' ? field.title : field?.title?.fallback;
        const heldRef = heldRefs[key];
        const resource = heldRef ? parseSavedSecretRefV1(heldRef) : null;
        if (resource && resource.kind !== 'shared_resource') throw new Error('connected_account_credential_secret_unavailable');
        if (!resource && !createResourceId) throw new Error('unsupported_action');
        return { key, held: resource !== null, resourceId: resource?.resourceId ?? await createResourceId!(), kind: 'apiKey' as const, value,
          displayName: nameNewConnectedAccountSecretV1({ name: args.savedSecretName ?? args.displayName, fieldTitle: title ?? key, createsSeveral }) };
      }));
      host.assertCurrent();
      const secrets = enteredSecrets.filter(secret => !secret.held);
      const rotations = enteredSecrets.filter(secret => secret.held);
      if ((secrets.length && !promote) || (rotations.length && !host.prepareAccountCredentialSecretRotations)) {
        return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      }
      let savedSecretResourceUpdates: readonly SharedSavedSecretUpdateInputV1[] = [];
      // A credential keeps one record per key, so the Home refuses an edit that both
      // holds and adds keys; only a held-only edit carries its resource updates.
      if (rotations.length && !secrets.length && host.prepareAccountCredentialSecretRotations) {
        const prepared = await host.prepareAccountCredentialSecretRotations({ secrets: rotations.map(({ resourceId, value }) => ({ resourceId, value })) });
        host.assertCurrent();
        if (prepared.status !== 'prepared') {
          const code = prepared.status === 'conflict' ? 'connected_account_credential_changed' : 'connected_account_credential_persistence_unavailable';
          return { ok: false, errorCode: code, error: code };
        }
        savedSecretResourceUpdates = prepared.updates;
      }
      const references = [...selected.map(secret => [secret.key, secret.ref] as const),
        ...enteredSecrets.map(secret => [secret.key, formatSharedSavedSecretRefV1(secret.resourceId)] as const)];
      const savedSecretResourceIds = [...new Set([...selected, ...enteredSecrets].map(secret => secret.resourceId))];
      const selectedRevisions = selected.length ? { savedSecretRevisions: selected.map(secret => ({ resourceId: secret.resourceId,
        expectedRevision: secret.resourceRevision })) } : {};
      const payload = QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1,
        values: Object.fromEntries(entered.filter(([key]) => !secretKeys.has(key))),
        ...(references.length ? { secretRefs: Object.fromEntries(references) } : {}) });
      const metadata = { scopes: [], ...(args.displayName ? { displayName: args.displayName } : {}),
        ...(isConnectedAccountApiKeyModeV1(mode) ? { accessMode: 'apiKey' as const, kind: 'token' as const } : {}) };
      const content = await host.sealAccountCredential(projectQualifiedConnectedAccountCredentialPlaintextV1({ ref: args.account,
        authenticationModeId: mode.id, payload, metadata, now: Date.now() }));
      host.assertCurrent();
      // An edit replaces the exact current credential; an Account-direct mode has no configuration sidecar.
      if (args.expectedCredentialRevision !== undefined && !references.length) {
        return { ok: false, errorCode: 'connected_account_direct_save_unsupported', error: 'connected_account_direct_save_unsupported' };
      }
      const body = args.expectedCredentialRevision === undefined
        ? QualifiedConnectedAccountCredentialCreateV4Schema.parse({ ref: args.account, authenticationModeId: mode.id,
          expectedCredentialRevision: null, content, directExportContract: resolveConnectedAccountDirectExportContractV1(mode),
          metadata, ...selectedRevisions, ...(references.length ? { savedSecretResourceIds } : {}) })
        : QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref: args.account, authenticationModeId: mode.id,
          expectedCredentialRevision: args.expectedCredentialRevision, expectedConfigurationRevision: null, content,
          directExportContract: resolveConnectedAccountDirectExportContractV1(mode), metadata,
          ...selectedRevisions, savedSecretResourceIds,
          ...(savedSecretResourceUpdates.length ? { savedSecretResourceUpdates: [...savedSecretResourceUpdates] } : {}) });
      if (secrets.length && promote) {
        const outcome = await promote({ credential: body,
          secrets: secrets.map(({ resourceId, displayName, kind, value }) => ({ resourceId, displayName, kind, value })) });
        if (outcome !== 'applied') {
          const code = outcome === 'conflict' ? 'connected_account_credential_changed'
            : outcome === 'outcome_unknown' ? 'outcome_unknown' : 'connected_account_credential_persistence_unavailable';
          return { ok: false, errorCode: code, error: code };
        }
        return outputs[actionId].parse({ applied: true, account: args.account });
      }
      const acknowledgement = await host.request({ method: 'POST', path: '/v4/connect/qualified/credential', body,
        expectedEffect: 'qualified-connected-credential-create' });
      if (!QualifiedConnectedAccountCredentialMutationSuccessV4Schema.safeParse(acknowledgement).success) {
        return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
      }
      // A validated content-free durable ACK is a receipt for the captured
      // Account even if the caller's intent/lifetime ends immediately after it.
      return outputs[actionId].parse({ applied: true, account: args.account });
    }
    case 'connectedServices.accounts.list': {
      const args = inputs[actionId].parse(input);
      const raw = await host.request({ method: 'GET', path: '/v1/account/profile' });
      host.assertCurrent();
      // An older profile's missing V4 projection is not an authoritative empty inventory.
      if (!raw || typeof raw !== 'object' || !('connectedAccountsV4' in raw) || !('connectedAccountGroupsV4' in raw)) {
        return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      }
      const profile = AccountProfileSchema.parse(raw);
      const matches = (service: Readonly<{ pluginId: string; localId: string }>) => !args.service
        || service.pluginId === args.service.pluginId && service.localId === args.service.localId;
      const accounts = profile.connectedAccountsV4.filter(account => matches(account.ref.service))
        .map(account => ({ account, health: deriveAccountHealth({ status: account.status, capacityPct: null }) }));
      const source = { completeness: 'complete' as const, observedAtMs: 'timestamp' in raw ? profile.timestamp : null };
      if ('usableOnly' in args) {
        if (accounts.length === 0) return outputs[actionId].parse({ accounts, pools: [], source, healthBasis: 'credentials' });
        const catalog = await host.readSetupCatalog?.({});
        host.assertCurrent();
        const authentication = catalog?.services.find(entry => matches(entry.service))?.descriptor?.authentication;
        if (!authentication) return { ok: false, errorCode: 'connected_account_descriptor_unavailable', error: 'connected_account_descriptor_unavailable' };
        const now = Date.now();
        const usable = accounts.filter(({ account }) => isQualifiedConnectedAccountProfileUsableV4({ profile: account, authentication, now }));
        return outputs[actionId].parse({ accounts: usable, pools: [], source, healthBasis: 'credentials' });
      }
      const healthByAccount = new Map(accounts.map(({ account, health }) => [JSON.stringify([account.ref.service.pluginId, account.ref.service.localId, account.ref.accountId]), health]));
      const pools = profile.connectedAccountGroupsV4.filter(pool => matches(pool.ref.service)).map(pool => {
        const health = pool.members.filter(member => member.enabled).map(member => 'connectedAccountId' in member
          ? healthByAccount.get(JSON.stringify([pool.ref.service.pluginId, pool.ref.service.localId, member.connectedAccountId]))
          : undefined);
        return { pool, health: health.some(value => value === undefined) ? null : worstAccountHealth(health.filter(value => value !== undefined)) };
      });
      return outputs[actionId].parse({ accounts, pools, source, healthBasis: 'credentials' });
    }
    case CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1: {
      const selection = inputs[actionId].parse(input);
      if ('machineId' in selection) {
        if (!host.controlCommand) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const result = await host.controlCommand(selection.machineId, buildConnectedAccountListDescriptionCommand(selection.service));
        host.assertCurrent();
        // Keep the owner's typed refusal while excluding opaque RPC diagnostics from Action observations.
        const unavailable = typeof result === 'object' && result !== null
          && 'status' in result && result.status === 'unavailable' && 'code' in result;
        return outputs[actionId].parse(unavailable ? { status: 'unavailable', code: result.code } : result);
      }
      if (!host.readSetupCatalog) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const result = await host.readSetupCatalog(selection);
      host.assertCurrent();
      return outputs[actionId].parse(result);
    }
    case 'connectedServices.authentication.pending.list': {
      const args = inputs[actionId].parse(input);
      if (!host.listPendingAuthenticationAttempts) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const response = outputs[actionId].parse(await host.listPendingAuthenticationAttempts(args));
      host.assertCurrent();
      return response;
    }
    case 'connectedServices.subscription.price.set': {
      const args = inputs[actionId].parse(input);
      if (!host.setSubscriptionPrice) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      await host.setSubscriptionPrice(args);
      return { applied: true };
    }
    case 'connectedServices.configuration.get':
    case 'connectedServices.configuration.replace': {
      const replacement = actionId === 'connectedServices.configuration.replace'
        ? inputs[actionId].parse(input) : null;
      const args = replacement ?? inputs['connectedServices.configuration.get'].parse(input);
      if ('target' in args) {
        if (!host.controlCommand) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const command: ConnectedAccountDaemonControlCommand = replacement
          ? { operation: 'replaceConfiguration', target: args.target, expectedRevision: replacement.expectedRevision,
              values: Object.fromEntries(Object.entries(replacement.values)
                .map(([key, value]) => [key, PluginJsonValueV2Schema.parse(value)])),
              secretValues: replacement.secretValues }
          : { operation: 'readConfiguration', target: args.target };
        const response = ConnectedAccountDaemonControlResponseSchema.parse(await host.controlCommand('machineId' in args ? args.machineId : undefined, command));
        if (response.status === 'unavailable') return connectedAccountControlActionFailure(response);
        if (response.status !== (actionId === 'connectedServices.configuration.get' ? 'configuration' : 'configurationCommitted')) {
          const code = 'code' in response ? response.code : 'connected_account_configuration_target_unavailable';
          return { ok: false, errorCode: code, error: code };
        }
        if ((response.status !== 'configuration' && response.status !== 'configurationCommitted')
          || response.target.kind !== args.target.kind
          || (args.target.kind === 'account' && (response.target.kind !== 'account'
            || !sameQualifiedConnectedAccountRef(response.target.account, args.target.account)))
          || (args.target.kind === 'attempt' && (response.target.kind !== 'attempt' || response.target.attemptId !== args.target.attemptId))) {
          return { ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer', error: 'qualified_connected_accounts_inconsistent_peer' };
        }
        if (actionId === 'connectedServices.configuration.get') {
          host.assertCurrent();
          return outputs[actionId].parse({ target: response.target, mode: response.mode, configuration: response.configuration });
        }
        if (!response.configuration.revision) return { ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer', error: 'qualified_connected_accounts_inconsistent_peer' };
        // The daemon's acknowledged content-free receipt also survives Account retirement.
        return outputs[actionId].parse({ applied: true, revision: response.configuration.revision });
      }
      const owner = host.configurationCatalog;
      if (!owner) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const target = { kind: 'service' as const, service: args.service, modeId: args.modeId };
      const mode = await owner.resolveMode(target);
      host.assertCurrent();
      if (!mode || mode.id !== args.modeId || !('configuration' in mode) || mode.configuration?.scope !== 'service') {
        return { ok: false, errorCode: 'connected_account_configuration_target_unavailable', error: 'connected_account_configuration_target_unavailable' };
      }
      const catalog = await owner.read();
      host.assertCurrent();
      if (catalog.status !== 'ready' || catalog.record.key !== 'configurations') {
        const code = catalog.status === 'unavailable' ? catalog.reason : 'connected_account_configuration_persistence_unavailable';
        return { ok: false, errorCode: code, error: code };
      }
      const entry = catalog.record.value.entries.find(candidate => candidate.service.pluginId === args.service.pluginId
        && candidate.service.localId === args.service.localId && candidate.modeId === args.modeId) ?? null;
      const serviceReplacement = replacement && !('target' in replacement) ? replacement : null;
      try {
        const selectedSecrets = serviceReplacement?.selectedSecrets;
        const secretValues = serviceReplacement
          ? normalizeConnectedAccountConfigurationSecretValuesV1(mode, serviceReplacement.secretValues, selectedSecrets) : {};
        const retainedSecretRefs = Object.fromEntries(Object.entries(entry?.secretRefs ?? {})
          .filter(([field]) => !Object.hasOwn(secretValues, field)));
        const normalized = await normalizeConnectedAccountConfigurationV1({ target, mode, record: entry, hasSecret: owner.hasSecret,
          ...(serviceReplacement ? { replacement: { values: serviceReplacement.values, secretRefs: retainedSecretRefs,
            ...(selectedSecrets ? { selectedSecrets } : {}) } } : {}) });
        host.assertCurrent();
        if (actionId === 'connectedServices.configuration.get') return outputs[actionId].parse({ target, mode, configuration: {
          status: normalized.revision !== null && normalized.missingFieldIds.length === 0 ? 'ready' : 'configurationRequired',
          revision: normalized.revision, values: normalized.values, configuredSecretFieldIds: Object.keys(normalized.secretRefs).sort(),
          secretRefs: normalized.secretRefs,
          missingFieldIds: normalized.missingFieldIds,
        } });
        if (!serviceReplacement) throw new TypeError('Configuration replacement input unavailable');
        if (normalized.missingFieldIds.some(field => !Object.hasOwn(secretValues, field))) throw Object.assign(
          new Error('connected_account_configuration_invalid'), { code: 'connected_account_configuration_invalid' });
        const write = replaceConnectedServiceConfigurationCatalogV1({ catalog, target, expectedRevision: serviceReplacement.expectedRevision,
          values: normalized.values, secretRefs: normalized.secretRefs, secretValues, createRevision: owner.createRevision });
        if (!write) return { ok: false, errorCode: 'connected_account_configuration_changed', error: 'connected_account_configuration_changed' };
        const selected = Object.fromEntries(Object.entries(selectedSecrets ?? {}).flatMap(([field, selection]) => selection ? [[field, selection]] : []));
        const result = await owner.write({ ...write, ...(Object.keys(selected).length ? { selectedSecrets: selected } : {}) });
        if (result.status !== 'updated' && result.status !== 'applied') {
          const code = result.status === 'conflict' || result.status === 'settings-conflict' ? 'connected_account_configuration_changed' : result.status;
          return { ok: false, errorCode: code, error: code };
        }
        // Only the acknowledged content-free receipt survives Account retirement.
        return { applied: true, revision: write.record.value.entries.find(candidate => candidate.service.pluginId === args.service.pluginId
          && candidate.service.localId === args.service.localId && candidate.modeId === args.modeId)!.revision };
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'connected_account_configuration_invalid') {
          return { ok: false, errorCode: error.code, error: error.code };
        }
        throw error;
      }
    }
    case 'connectedServices.billing.open': {
      const args = inputs[actionId].parse(input);
      if (!host.controlCommand || !host.openBillingDestination) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const admission = ConnectedAccountDaemonControlResponseSchema.parse(await host.controlCommand(args.machineId, {
        operation: 'describeService', service: args.account.service,
      }));
      host.assertCurrent();
      if (admission.status === 'unavailable') return connectedAccountControlActionFailure(admission);
      if (admission.status !== 'described' || admission.service.pluginId !== args.account.service.pluginId
        || admission.service.localId !== args.account.service.localId || admission.descriptor.id !== args.account.service.localId
        || !admission.accounts.some(profile => sameQualifiedConnectedAccountRef(profile.ref, args.account)) || !admission.descriptor.billingUrl) {
        return { ok: false, errorCode: 'connected_service_billing_unavailable', error: 'connected_service_billing_unavailable' };
      }
      await host.openBillingDestination(admission.descriptor.billingUrl);
      return outputs[actionId].parse({ opened: true });
    }
    case 'connectedServices.quota.get': {
      const args = inputs[actionId].parse(input);
      if ('teamCredential' in args) {
        if (!host.readTeamCredentialQuota) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const value = await host.readTeamCredentialQuota(args.teamCredential);
        host.assertCurrent();
        if (!value.ok) return { ok: false, errorCode: value.reasonCode, error: value.reasonCode,
          ...('reason' in value && value.reason ? { details: { reason: value.reason } } : {}) };
        return outputs[actionId].parse({ windows: value.windows });
      }
      if (!host.readQuota) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const value = await host.readQuota(args);
      host.assertCurrent();
      const result = ConnectedServiceQuotaGetResultV1Schema.parse(value);
      if (result.source.bindingKind !== args.source.bindingKind
          || !sameQualifiedConnectedAccountRef(result.source.ref, args.source.ref)
          || (result.source.bindingKind === 'group_member' && args.source.bindingKind === 'group_member'
            && (result.source.groupId !== args.source.groupId || result.source.groupGeneration !== args.source.groupGeneration))) {
        throw Object.assign(new Error('qualified_connected_accounts_inconsistent_peer'), { code: 'qualified_connected_accounts_inconsistent_peer' });
      }
      return result;
    }
    case 'connectedServices.pools.selection.get':
      return await readConnectedServicePoolSelectionV1(host, input);
    case 'connectedServices.accounts.revoke': {
      const { machineId, ...command } = inputs[actionId].parse(input);
      const subject = { kind: 'account' as const, account: command.account };
      const prepared = await prepareMetadataCleanup(host, subject);
      // Only the captured Home credential can attribute Saved Secret creation.
      // A Machine's remote revocation result supplies no such authority.
      const cleanup = host.deleteCreatedAccountSecrets;
      // Machine emergency revocation resolves its own current revision.
      const canCaptureForCleanup = cleanup && !(machineId && command.emergencyRevoke);
      const observed = canCaptureForCleanup || host.withdrawBrokerAccountCredential || (!machineId && !command.expectedCredentialRevision)
        ? await host.readAccountCredential?.(command.account).catch(error => {
          if (host.withdrawBrokerAccountCredential) throw error;
          return 'unavailable' as const;
        })
        : undefined;
      host.assertCurrent();
      const incumbent = observed && observed !== 'unavailable' && sameQualifiedConnectedAccountRef(observed.ref, command.account)
        ? observed : null;
      const expectedCredentialRevision = command.expectedCredentialRevision ?? incumbent?.credentialRevision ?? undefined;
      const createdSavedSecretResourceIds = incumbent?.revisionSemantics === 'revisioned'
        && incumbent.credentialRevision === expectedCredentialRevision ? incumbent.createdSavedSecretResourceIds : undefined;
      const brokerCredential = incumbent?.metadata.secretLocation === 'broker' ? incumbent : null;
      if (brokerCredential && brokerCredential.credentialRevision !== expectedCredentialRevision) {
        return { ok: false, errorCode: 'connect_credential_mutation_superseded', error: 'connect_credential_mutation_superseded' };
      }
      if (brokerCredential && !host.withdrawBrokerAccountCredential) {
        return { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' };
      }
      if (machineId && !host.controlCommand && !brokerCredential) {
        return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      }
      let result: ReturnType<typeof ConnectedAccountRevokeResponseV1Schema.parse>;
      if (machineId && host.controlCommand && !brokerCredential) {
        result = ConnectedAccountRevokeResponseV1Schema.parse(await host.controlCommand(machineId, {
          operation: 'revokeAccount', ...command, expectedCredentialRevision,
        }));
      } else {
        const { account: ref, ...fields } = command;
        const deletion = QualifiedConnectedAccountCredentialDeleteV4Schema.parse({ ...fields, ref, expectedCredentialRevision });
        const query = new URLSearchParams({ ref: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, deletion.ref),
          expectedCredentialRevision: deletion.expectedCredentialRevision, cleanupGroupReferences: String(deletion.cleanupGroupReferences) });
        if (deletion.emergencyRevoke !== undefined) query.set('emergencyRevoke', String(deletion.emergencyRevoke));
        if (deletion.managedResourceDispositions !== undefined) query.set('managedResourceDispositions',
          encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountCredentialDeleteV4Schema.shape.managedResourceDispositions, deletion.managedResourceDispositions));
        try {
          if (brokerCredential && host.withdrawBrokerAccountCredential) {
            const reviewQuery = new URLSearchParams(query);
            reviewQuery.set('reviewOnly', 'true');
            const review = QualifiedConnectedAccountCredentialDeleteResponseV4Schema.parse(await host.request({
              method: 'DELETE', path: `/v4/connect/qualified/credential?${reviewQuery.toString()}`, reviewOnly: true,
            }));
            if (!('status' in review) || review.status !== 'ready') {
              return { ok: false, errorCode: 'connected_account_control_unavailable', error: 'connected_account_control_unavailable' };
            }
            host.assertCurrent();
            await host.withdrawBrokerAccountCredential(brokerCredential);
          }
          QualifiedConnectedAccountSuccessV4Schema.parse(await host.request({ method: 'DELETE',
            path: `/v4/connect/qualified/credential?${query.toString()}`, expectedEffect: 'qualified-connected-credential-delete' }));
          result = { status: 'revoked', account: command.account, remoteStatus: 'remoteNotAttempted' };
        } catch (error) {
          const review = error && typeof error === 'object' && 'code' in error && error.code === 'managed_resources_review_required'
            && 'resources' in error ? ConnectedAccountRevokeResponseV1Schema.safeParse({ status: 'removalReviewRequired', account: command.account, resources: error.resources }) : null;
          if (review?.success) {
            host.assertCurrent();
            return review.data;
          }
          throw error;
        }
      }
      if ('account' in result && !sameQualifiedConnectedAccountRef(result.account, command.account)) {
        return { ok: false, errorCode: 'qualified_connected_accounts_inconsistent_peer', error: 'qualified_connected_accounts_inconsistent_peer' };
      }
      if (result.status === 'revoked') {
        const metadataCleanup = await cleanupDeletedSubject(host, subject, prepared, purposeBindings => {
          host.assertCurrent();
          const defaults = removeAgentConnectedAccountDefaultsForDeletedTarget({ purposeBindings,
            target: { kind: 'account', account: command.account } });
          if (!defaults) return null;
          const { connectedAccountPurposeBindingsV1 } = defaults;
          return { purposeBindings: connectedAccountPurposeBindingsV1 };
        });
        const savedSecretCleanup = cleanup && createdSavedSecretResourceIds?.length
          ? await cleanup({ account: result.account, resourceIds: createdSavedSecretResourceIds }).catch(() => 'incomplete' as const)
          : cleanup && (!canCaptureForCleanup || !incumbent
            || (incumbent.revisionSemantics === 'revisioned' && incumbent.credentialRevision !== expectedCredentialRevision))
            ? 'incomplete' : 'complete';
        return { ...result, metadataCleanup, ...(savedSecretCleanup === 'complete' ? {} : {
          savedSecretCleanup: 'incomplete' as const,
          ...(savedSecretCleanup === 'incomplete' ? {} : { savedSecretCleanupReason: savedSecretCleanup }),
        }) };
      }
      host.assertCurrent();
      return result;
    }
    case 'connectedServices.accounts.rename': {
      const { account, label } = inputs[actionId].parse(input);
      if (!host.setConnectedLabel) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      await host.setConnectedLabel({ subject: { kind: 'account', account }, label });
      // A received durable receipt is not erased by a subsequent Account switch.
      return { applied: true };
    }
    case 'connectedServices.pools.get': {
      const { group: ref } = inputs[actionId].parse(input);
      const encoded = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, ref));
      const group = readGroup(await host.request({ method: 'GET', path: `/v4/connect/qualified/group?group=${encoded}` }), ref);
      host.assertCurrent();
      return { group };
    }
    case 'connectedServices.pools.switchNow': {
      const body = inputs[actionId].parse(input);
      readGroup(await host.request({ method: 'POST', path: '/v4/connect/qualified/group/active-account', body }), body.group);
      break;
    }
    case 'connectedServices.pools.create': {
      const body = inputs[actionId].parse(input);
      const group = readGroup(await host.request(buildQualifiedConnectedAccountGroupMutationRequestV4('create', body)), { service: body.service, groupId: body.group.groupId });
      host.assertCurrent();
      return { group };
    }
    case 'connectedServices.pools.patch': {
      const body = inputs[actionId].parse(input);
      const group = readGroup(await host.request(buildQualifiedConnectedAccountGroupMutationRequestV4('patch', body)), { service: body.service, groupId: body.groupId });
      host.assertCurrent();
      return { group };
    }
    case 'connectedServices.pools.members.add':
    case 'connectedServices.pools.members.patch':
    case 'connectedServices.pools.members.remove': {
      const body = inputs[actionId].parse(input);
      const operation = actionId === 'connectedServices.pools.members.add' ? 'addMember' : actionId === 'connectedServices.pools.members.patch' ? 'patchMember' : 'removeMember';
      if (operation === 'addMember' && 'connectedAccountId' in body && body.connectedAccountId && host.renewPoolSharesForAccount) {
        const failure = await host.renewPoolSharesForAccount(body.group, body.connectedAccountId);
        if (failure) return failure;
        host.assertCurrent();
      }
      const group = readGroup(await host.request(buildQualifiedConnectedAccountGroupMutationRequestV4(operation, body)), body.group);
      host.assertCurrent();
      return { group };
    }
    case 'connectedServices.pools.delete': {
      const body = inputs[actionId].parse(input);
      const subject = { kind: 'group' as const, ...body.group };
      const prepared = await prepareMetadataCleanup(host, subject);
      host.assertCurrent();
      QualifiedConnectedAccountSuccessV4Schema.parse(await host.request({
        ...buildQualifiedConnectedAccountGroupMutationRequestV4('delete', body), expectedEffect: 'qualified-connected-group-delete',
      }));
      // Defaults identify a pool by ref, not incarnation. A recreated pool may
      // already own that same ref while the old DELETE acknowledgement is in flight.
      const encoded = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, body.group));
      try {
        host.assertCurrent();
        readGroup(await host.request({ method: 'GET', path: `/v4/connect/qualified/group?group=${encoded}` }), body.group);
        host.assertCurrent();
        return { applied: true };
      } catch (error) {
        // Only authoritative absence permits cleanup; transport/parse/peer failures
        // must not discard a potentially useful current default.
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'connect_group_not_found') {
          return { applied: true, metadataCleanup: { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } };
        }
      }
      const metadataCleanup = await cleanupDeletedSubject(host, subject, prepared, purposeBindings => {
        host.assertCurrent();
        const cleared = removeAgentConnectedAccountDefaultsForDeletedTarget({ purposeBindings, target: { kind: 'group', ...body.group } });
        if (!cleared) return null;
        const { connectedAccountPurposeBindingsV1 } = cleared;
        return { purposeBindings: connectedAccountPurposeBindingsV1 };
      });
      // This is only the acknowledged, content-free effect receipt. A retired
      // caller may not read or publish Account content, but cannot erase it.
      return { applied: true, metadataCleanup };
    }
    case 'connectedServices.pools.reorder': {
      const args = inputs[actionId].parse(input);
      const encoded = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, args.group));
      let group: ReturnType<typeof readGroup>;
      try {
        group = readGroup(await host.request({ method: 'GET', path: `/v4/connect/qualified/group?group=${encoded}` }), args.group);
      } catch (error) {
        host.assertCurrent();
        // No member write exists before this exact read. Do not lose that fact
        // to an executor's generic failure or the carrier's coarse network code.
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
        const errorCode = classifyHomeDomainHttpMutationFailureV1({ error, issued: false, aborted: false }) === 'cancelled'
          ? 'cancelled'
          : code && !['action_failed', 'server_unreachable', 'outcome_unknown'].includes(code) ? code : 'connect_group_read_failed';
        return { ok: false, errorCode, error: errorCode };
      }
      const keyFor = qualifiedConnectedAccountGroupMemberSelectorKeyV4;
      const ownedKey = (connectedAccountId: string) => keyFor({ connectedAccountId });
      const order = 'accountIds' in args ? { accountIds: args.accountIds.map(ownedKey) }
        : 'memberOrder' in args ? { accountIds: args.memberOrder.map(keyFor) }
          : 'member' in args.move
            ? { move: { accountId: keyFor(args.move.member), position: {
              anchorId: args.move.position.anchor === null ? null : keyFor(args.move.position.anchor),
              placement: args.move.position.placement,
            } } }
            : { move: { accountId: ownedKey(args.move.accountId), position: {
              anchorId: args.move.position.anchorId === null ? null : ownedKey(args.move.position.anchorId),
              placement: args.move.position.placement,
            } } };
      const memberSelectors = group.members.map(readQualifiedConnectedAccountGroupMemberSelectorV4);
      const selectorByKey = new Map(memberSelectors.map(selector => [keyFor(selector), selector]));
      await reorderConnectedServicePoolMembersV1({ group, ...order,
        members: current => current.members.map(member => ({
          accountId: keyFor(readQualifiedConnectedAccountGroupMemberSelectorV4(member)), priority: member.priority,
        })),
        patch: async (current, key, priority) => {
          host.assertCurrent();
          const selector = selectorByKey.get(key);
          if (!selector) return null;
          const request = buildQualifiedConnectedAccountGroupMutationRequestV4('patchMember', { group: current.ref, ...selector, priority,
            expectedGeneration: current.generation, expectedIncarnation: current.incarnation, expectedRuntimeStateRevision: current.runtimeStateRevision });
          return readGroup(await host.request(request), args.group);
        },
      });
      break;
    }
    case 'connectedServices.purposes.default.set': {
      const args = inputs[actionId].parse(input);
      const { target } = args;
      let assertDeclared: (() => void) | null = null;
      // Only a choice has a target to admit; taking one back also works once its plugin or account is gone.
      if (target) {
        if (!host.admitPurposeTarget) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        assertDeclared = await host.admitPurposeTarget({ ...args, target });
        host.assertCurrent();
        if (!assertDeclared) return { ok: false, errorCode: 'connected_account_purpose_unavailable', error: 'connected_account_purpose_unavailable' };
        assertDeclared();
      }
      await host.mutatePurposeBindings(purposeBindings => {
        host.assertCurrent(); assertDeclared?.();
        const { connectedAccountPurposeBindingsV1 } = writeConnectedAccountPurposeDefault({
          purposeBindings, purpose: args.purpose, target,
        });
        return { purposeBindings: connectedAccountPurposeBindingsV1 };
      });
      return { applied: true };
    }
    case 'connectedServices.accounts.purposeDefault.set': {
      const args = inputs[actionId].parse(input);
      const agent = await host.resolveAgent(args.agentId, args.machineId);
      host.assertCurrent();
      if (!agent?.identity) return { ok: false, errorCode: 'unknown_agent', error: 'unknown_agent' };
      const consumer = agent.identity;
      let changed = false;
      await host.mutatePurposeBindings(purposeBindings => {
        host.assertCurrent();
        if (args.onlyIfUnset && resolveAgentConnectedAccountPurposeDefaults({ purposeBindings,
          consumer, declarations: agent.connectedAccounts }).some(entry =>
            entry.service.pluginId === args.service.pluginId && entry.service.localId === args.service.localId
              && (args.purpose === undefined || entry.purpose.purpose === args.purpose)
              && (entry.target || entry.teamResource))) return null;
        const written = writeAgentConnectedServiceDefault({ purposeBindings, consumer, declarations: agent.connectedAccounts, serviceKey: buildQualifiedPluginContributionKey(args.service),
          selection: args.selection, ...(args.purpose !== undefined ? { purpose: args.purpose } : {}),
          ...(args.teamId ? { teamId: args.teamId } : {}) });
        if (!written) throw Object.assign(new Error('agent_connected_service_unavailable'), { code: 'agent_connected_service_unavailable' });
        const { connectedAccountPurposeBindingsV1 } = written;
        changed = true;
        return { purposeBindings: connectedAccountPurposeBindingsV1 };
      });
      return args.onlyIfUnset && !changed ? { applied: true, changed: false } : { applied: true };
    }
    case 'connectedServices.accounts.default.set':
    case 'connectedServices.pools.default.set': {
      const args = inputs[actionId].parse(input);
      const agent = await host.resolveAgent(args.agentId, args.machineId);
      host.assertCurrent();
      if (!agent) return { ok: false, errorCode: 'unknown_agent', error: 'unknown_agent' };
      await host.mutatePurposeBindings(purposeBindings => {
        host.assertCurrent();
        const written = writeAgentDefaultChoice({ agents: [agent], agentId: args.agentId, makeDefault: args.makeDefault,
          purposeBindings, target: 'account' in args ? { kind: 'account', account: args.account } : { kind: 'group', ...args.group } });
        if (!written) throw Object.assign(new Error('agent_connected_service_unavailable'), { code: 'agent_connected_service_unavailable' });
        const { connectedAccountPurposeBindingsV1 } = written;
        return connectedAccountPurposeBindingsV1 === purposeBindings ? null : { purposeBindings: connectedAccountPurposeBindingsV1 };
      });
      // Only this content-free acknowledgement survives caller retirement.
      // Private reads and group-response projections retain their currentness checks.
      return { applied: true };
    }
    case 'connectedServices.quota.reset': {
      const args = inputs[actionId].parse(input);
      const service = parseQualifiedPluginContributionKey(args.serviceId);
      // Keep the existing manual debit key when a bundled service arrives under its qualified alias.
      const serviceId = (service && readBuiltInLegacyConnectedServiceIdForQualifiedService(service)) ?? args.serviceId;
      const response = await host.resetQuota({ ...args, serviceId });
      const parsed = ConnectedServiceQuotaRecoveryCreditConsumeResponseV1Schema.safeParse(response);
      if (!parsed.success || parsed.data.ok || !parsed.data.receipt) return response;
      const { idempotencyKey, providerCreditId, status } = parsed.data.receipt;
      return { ...parsed.data, details: { receipt: { idempotencyKey, status,
        ...(providerCreditId === undefined ? {} : { providerCreditId }) } } };
    }
    case 'connectedServices.quota.refresh': {
      const request = inputs[actionId].parse(input);
      if ('scope' in request) {
        if (!host.refreshAccountQuota) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const result = await host.refreshAccountQuota(request.account);
        host.assertCurrent();
        return result;
      }
      const { account, machineId } = request;
      if (!host.controlCommand) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const admission = ConnectedAccountDaemonControlResponseSchema.parse(await host.controlCommand(machineId, {
        operation: 'describeService', service: account.service, requiredOperation: 'quota_refresh',
      }));
      host.assertCurrent();
      if (admission.status === 'unavailable') return connectedAccountControlActionFailure(admission);
      try {
        assertConnectedAccountOperationTransportV1(admission, account.service, { kind: 'v4' });
      } catch (error) {
        if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
          return { ok: false, errorCode: error.code, error: error.message };
        }
        throw error;
      }
      try {
        QualifiedConnectedAccountSuccessV4Schema.parse(await host.request({ method: 'POST', path: '/v4/connect/qualified/quotas/refresh', body: { ref: account } }));
      } catch (error) {
        if (error instanceof Error && 'code' in error) {
          const failure = QualifiedConnectedAccountQuotaNotFoundV4Schema.safeParse({ error: error.code });
          if (failure.success) return { ok: false, errorCode: failure.data.error, error: failure.data.error };
        }
        throw error;
      }
      break;
    }
    case 'connectedServices.identityPrivacy.set': {
      if (!host.setIdentityPrivacy) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      host.setIdentityPrivacy(inputs[actionId].parse(input).hidden);
      break;
    }
    case 'connectedServices.acknowledgements.set': {
      if (!host.setConnectedAcknowledgement) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const args = inputs[actionId].parse(input);
      await host.setConnectedAcknowledgement(args);
      return { applied: true };
    }
    case 'connectedServices.acknowledgements.reset': {
      if (!host.setConnectedAcknowledgement) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      await host.setConnectedAcknowledgement({ subject: inputs[actionId].parse(input).subject, acknowledged: null });
      return { applied: true };
    }
    case 'connectedServices.labels.set': {
      if (!host.setConnectedLabel) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const args = inputs[actionId].parse(input);
      await host.setConnectedLabel(args);
      return { applied: true };
    }
    case 'connectedServices.labels.reset': {
      if (!host.setConnectedLabel) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      await host.setConnectedLabel({ subject: inputs[actionId].parse(input).subject, label: null });
      return { applied: true };
    }
  }
  host.assertCurrent();
  return { applied: true };
  } catch (error) {
    if (actionId === 'connectedServices.quota.get' && error instanceof ProviderAccountUsageReadErrorV1) {
      return { ok: false, errorCode: error.code, error: error.code };
    }
    if (error instanceof Error && 'code' in error && typeof error.code === 'string'
      && (actionId === 'connectedServices.accounts.credentials.save' || actionId === 'connectedServices.pools.get'
        || error.code === 'qualified_connected_accounts_inconsistent_peer')) {
      return parseActionExecuteFailure(error) ?? { ok: false, errorCode: error.code, error: error.code };
    }
    throw error;
  }
}
