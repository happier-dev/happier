import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { RunBrowserSecretFillRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import type { ActionExecutorDeps, ActionExecuteResult } from '@happier-dev/protocol';
import type { PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
import { writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { ActionExecuteResultSchema, projectUnexpectedActionFailureV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { registerSensitiveDiagnosticValues, redactBugReportSensitiveText,
  type SensitiveDiagnosticValuesLease } from '@happier-dev/protocol/bugs/reports/redaction';
import { redactPluginInvocationResultData } from '@happier-dev/cli-common/plugins/registration';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretMaterializerV1, SavedSecretResolutionFailureStatusV1, SavedSecretResolutionV1 } from '@/settings/secrets/savedSecretCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { refreshSavedSecretCatalogForOperation, savedSecretOperationAdmissionStatus } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { acquireSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';

/** A physical target retained only by the current invocation; delivery owns its final proof. */
export type ConfidentialSecretFillTarget = Readonly<{
  /** Established only by the actual managed producer, never by public request data. */
  nativeObservation?: 'not_observable';
  isSafe?(): Promise<boolean>;
  fill(value: Uint8Array, signal?: AbortSignal): Promise<SecretFillSettlementV1>;
  submit?(signal?: AbortSignal): Promise<NonNullable<Extract<SecretFillSettlementV1, { status: 'filled' }>['submit']>>;
  /** Cleanup does not release observation while the filled document can reveal material. */
  finish(): Promise<void>;
}>;

type ConfidentialFillArgs = Parameters<NonNullable<ActionExecutorDeps['confidentialSecretFill']>>[0];
type RefusalCode = Extract<SecretFillSettlementV1, { status: 'refused' }>['code'];
const refused = (code: RefusalCode): SecretFillSettlementV1 => ({ status: 'refused', code });
const catalogRefusal: Record<SavedSecretResolutionFailureStatusV1, RefusalCode> = {
  missing: 'saved_secret_missing', temporarily_unavailable: 'saved_secret_unavailable', forbidden: 'saved_secret_forbidden',
  repair_required: 'saved_secret_repair_required', deleted: 'saved_secret_deleted',
  mode_incompatible: 'saved_secret_mode_incompatible', corrupt: 'saved_secret_corrupt',
};

type ConfidentialMaterialOwner = Readonly<{
  expectedScopeKey: string;
  expectedAccountId: string | null;
  serverId: string;
  machineId: string | (() => string | null);
  readHostIdentity?(signal?: AbortSignal): Promise<CurrentMachineExecutionOriginContext | null>;
  readAccountMode(signal?: AbortSignal): Promise<'plain' | 'e2ee'>;
  secretSources?: TargetSecretSourcesV1;
}>;

/** Both private delivery forms consume exactly the same catalog/mode/revision decision. */
function resolvePrivateChoice(materializer: SavedSecretMaterializerV1,
  choice: PrivateSecretChoiceV1, mode: 'plain' | 'e2ee'):
  Readonly<{ status: 'ready'; value: string }> | (Extract<SecretFillSettlementV1, { status: 'refused' }>
    & Pick<Exclude<SavedSecretResolutionV1, { status: 'ready' }>, 'sourceFailure'>) {
  if (choice.kind === 'once') return { status: 'ready', value: choice.value };
  const inspection = materializer.inspect(choice.ref);
  if (inspection.status !== 'ready') return { status: 'refused', code: catalogRefusal[inspection.status],
    ...('sourceFailure' in inspection && inspection.sourceFailure ? { sourceFailure: inspection.sourceFailure } : {}) };
  if (inspection.catalogFingerprint !== choice.fingerprint
    || (choice.revision !== null && !materializer.matchesSharedResourceRevision(choice.ref, choice.revision))) {
    return { status: 'refused', code: 'saved_secret_changed' };
  }
  if ((mode === 'plain' && inspection.storage === 'settings_encrypted')
    || (mode === 'e2ee' && inspection.storage === 'settings_plain')) {
    return { status: 'refused', code: 'saved_secret_mode_incompatible' };
  }
  const material = materializer.recheck(choice.ref, inspection.fingerprint);
  return material.status === 'ready' ? { status: 'ready', value: material.value }
    : { status: 'refused', code: catalogRefusal[material.status],
      ...(material.sourceFailure ? { sourceFailure: material.sourceFailure } : {}) };
}

export type RequesterConfidentialActionInputsExecutor = (
  args: Parameters<NonNullable<ActionExecutorDeps['confidentialActionInputs']>>[0],
  operationContext?: SavedSecretOperationContextV1,
) => Promise<ActionExecuteResult>;

/** Materializes admitted secret leaves only in the real consumer's invocation memory. */
export function createConfidentialActionInputsExecutor(input: ConfidentialMaterialOwner):
  RequesterConfidentialActionInputsExecutor {
  return async (args, requesterOperationContext) => {
    const { continuation, context } = args;
    const commandRequest = continuation.actionId === SECRET_REQUEST_ACTION_ID_V1;
    const operationContext = commandRequest ? requesterOperationContext : undefined;
    const references = continuation.choices.flatMap(({ choice }) => choice.kind === 'saved'
      ? [{ ref: choice.ref, ...(choice.revision === null ? {} : { revision: choice.revision }) }] : []);
    const failure = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    let privateInput: Record<string, unknown> = continuation.request;
    const values: string[] = [];
    let diagnosticLease: SensitiveDiagnosticValuesLease | undefined;
    let issued = false;
    try {
      if (context.signal?.aborted) return failure('cancelled');
      const ownerAccountId = operationContext ? readAccountIdFromToken(operationContext.credentials.token) : input.expectedAccountId;
      if ((commandRequest || references.length > 0) && (!ownerAccountId || context.runtimeAccountId !== ownerAccountId)) {
        return failure('saved_secret_forbidden');
      }
      const machineId = typeof input.machineId === 'function' ? input.machineId() : input.machineId;
      if (continuation.machineId !== machineId) return failure('target_changed');
      if (input.readHostIdentity) {
        const identity = await input.readHostIdentity(context.signal);
        if (!identity || identity.machineId !== machineId || identity.serverIdentityId !== context.serverIdentityId) {
          return failure('target_changed');
        }
      } else if (continuation.serverId !== input.serverId) return failure('target_changed');
      const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
      const mode = operationContext ? (await fetchAccountEncryptionCurrentness({
        token: operationContext.credentials.token, credentials: operationContext.credentials,
        serverBaseUrl: operationContext.serverHttpBaseUrl, signal: context.signal,
      })).mode : await input.readAccountMode(context.signal);
      if (mode !== continuation.accountEncryptionMode) return failure('saved_secret_mode_incompatible');
      const expectedScopeKey = operationContext
        ? resolveAccountSettingsScopeKey(operationContext.credentials) : input.expectedScopeKey;
      let materializer: SavedSecretMaterializerV1 | undefined;
      if (references.length > 0 || !commandRequest) {
        const snapshot = references.length > 0
          ? await refreshSavedSecretCatalogForOperation({ expectedScopeKey, references,
              ...(operationContext ? { operationContext } : {}), ...(context.signal ? { signal: context.signal } : {}) })
          : getActiveAccountSettingsSnapshot();
        if (!snapshot || snapshot.scopeKey !== expectedScopeKey
          || (!operationContext && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetime)) return failure('approval_changed');
        materializer = await acquireSavedSecretMaterializerForOperation({ snapshot, references,
          ...(operationContext ? { operationContext } : input.secretSources ? { secretSources: input.secretSources } : {}),
          ...(context.signal ? { signal: context.signal } : {}) });
      }
      if (context.signal?.aborted) return failure('cancelled');
      for (const { path, choice } of continuation.choices) {
        let value: string;
        if (choice.kind === 'once') value = choice.value;
        else {
          if (!materializer) return failure('approval_changed');
          const material = resolvePrivateChoice(materializer, choice, mode);
          if (material.status !== 'ready') return material.sourceFailure
            ? { ...failure(material.sourceFailure.code), details: { sourceFailure: material.sourceFailure } }
            : failure(material.code);
          value = material.value;
        }
        privateInput = writeInputPath(privateInput, path, value);
        values.push(value);
      }
      diagnosticLease = registerSensitiveDiagnosticValues(values);
      issued = true;
      const result = await args.execute(privateInput);
      if (commandRequest && result.ok) {
        // The delivery owner returns only a generated file locator and the requested variable.
        const receipt = getActionSpec(SECRET_REQUEST_ACTION_ID_V1).outputSchema!.parse(result.result);
        return { ok: true, result: receipt };
      }
      // Preserve the protocol's envelope keys even when a selected short value
      // matches one; all consumer data (including nested keys) is redacted.
      const envelope = projectNativeJsonValueForTransport(result);
      return ActionExecuteResultSchema.parse(Object.fromEntries(Object.entries(envelope ?? {})
        .map(([key, value]) => [key, redactPluginInvocationResultData(value, redactBugReportSensitiveText)])));
    } catch (error) {
      if (!issued && error instanceof SavedSecretOperationAdmissionError) {
        return failure(error.reason === 'reference_stale' ? 'saved_secret_changed'
          : catalogRefusal[savedSecretOperationAdmissionStatus(error.reason)]);
      }
      return context.signal?.aborted ? failure('cancelled') : projectUnexpectedActionFailureV1(issued);
    } finally {
      privateInput = {};
      for (const { choice } of continuation.choices) if (choice.kind === 'once') choice.value = '';
      values.fill('');
      diagnosticLease?.close();
    }
  };
}

/** The existing Saved Secret catalog is the material authority; the physical owner supplies its hold. */
export function createConfidentialSecretFillExecutor(input: ConfidentialMaterialOwner & Readonly<{
  prepareTarget(args: Pick<ConfidentialFillArgs, 'actionId' | 'request' | 'context'>): Promise<ConfidentialSecretFillTarget | SecretFillSettlementV1>;
}>): NonNullable<ActionExecutorDeps['confidentialSecretFill']> {
  return async (args) => {
    const machineId = typeof input.machineId === 'function' ? input.machineId() : input.machineId;
    const sealedRunAnswer = args.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
      && RunBrowserSecretFillRequestV1Schema.safeParse(args.request).success;
    if (sealedRunAnswer && args.choice.kind !== 'once') return refused('saved_secret_forbidden');
    // A personal reference is meaningful only in its deciding Account. Until a
    // requester-scoped catalog is supplied, never fall back to custodian material.
    if (args.choice.kind === 'saved'
      && (!input.expectedAccountId || args.context.runtimeAccountId !== input.expectedAccountId)) {
      return refused('saved_secret_forbidden');
    }
    const signal = args.context.signal;
    const hostIsCurrent = async () => {
      if (args.request.machineId !== machineId
        || (typeof input.machineId === 'function' ? input.machineId() : input.machineId) !== machineId) return false;
      if (!input.readHostIdentity) return args.request.serverId === input.serverId;
      const identity = await input.readHostIdentity(signal);
      return identity !== null && identity.machineId === machineId
        && identity.serverIdentityId === args.context.serverIdentityId;
    };
    const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
    const currentSnapshot = () => {
      const snapshot = getActiveAccountSettingsSnapshot();
      return snapshot?.scopeKey === input.expectedScopeKey
        && getActiveAccountSettingsSnapshotLifetimeToken() === lifetime ? snapshot : null;
    };
    if (signal?.aborted) return { status: 'canceled', code: 'canceled' };
    if ((!sealedRunAnswer && !currentSnapshot()) || !await args.isCurrent()) return refused('approval_changed');
    let target: ConfidentialSecretFillTarget | null = null;
    let bytes: Uint8Array | null = null;
    let issued = false;
    try {
      // Home profile ids are client-local. Only the host's fresh immutable Home identity
      // may bind a different profile alias to the already-reviewed execution origin.
      if (!await hostIsCurrent()) return refused('target_changed');
      const mode = sealedRunAnswer ? args.accountEncryptionMode : await input.readAccountMode(signal);
      if (mode !== args.accountEncryptionMode) return refused('saved_secret_mode_incompatible');
      const prepared = await input.prepareTarget({ actionId: args.actionId, request: args.request, context: args.context });
      if ('status' in prepared) return prepared;
      target = prepared;
      if (args.actionId === 'browser.automation.secret.fill' && target.nativeObservation !== 'not_observable') {
        return refused('observation_unavailable');
      }
      if (sealedRunAnswer && args.choice.kind === 'once') {
        bytes = Buffer.from(args.choice.value, 'utf8');
      } else {
        // Preparation has synchronously blocked and drained every unsafe observation before any material is resolved.
        if (args.choice.kind === 'saved') {
          await refreshSavedSecretCatalogForOperation({ expectedScopeKey: input.expectedScopeKey,
            references: [{ ref: args.choice.ref, ...(args.choice.revision === null ? {} : { revision: args.choice.revision }) }],
            ...(signal ? { signal } : {}) });
        }
        if (signal?.aborted) return { status: 'canceled', code: 'canceled' };
        const snapshot = currentSnapshot();
        if (!snapshot) return refused('approval_changed');
        const materializer = await acquireSavedSecretMaterializerForOperation({ snapshot,
          ...(input.secretSources ? { secretSources: input.secretSources } : {}),
          references: args.choice.kind === 'saved' ? [{ ref: args.choice.ref,
            ...(args.choice.revision === null ? {} : { revision: args.choice.revision }) }] : [],
          ...(signal ? { signal } : {}) });
        const material = resolvePrivateChoice(materializer, args.choice, mode);
        if (material.status !== 'ready') return refused(material.code);
        bytes = Buffer.from(material.value, 'utf8');
      }
      if (signal?.aborted) return { status: 'canceled', code: 'canceled' };
      issued = true;
      const filled = await target.fill(bytes, signal);
      if (filled.status !== 'filled' || !args.submit) return filled;
      try {
        if (!args.request.submit || !target.submit || signal?.aborted) {
          return { ...filled, submit: { status: 'refused', code: 'submit_refused' } };
        }
        return { ...filled, submit: await target.submit(signal) };
      } catch {
        // A separately approved submit cannot erase the acknowledged fill. Its
        // unknown settlement is terminal too, never a reason to repeat either effect.
        return { ...filled, submit: { status: 'unknown', code: 'submit_unknown' } };
      }
    } catch (error) {
      if (!issued && error instanceof SavedSecretOperationAdmissionError) {
        return refused(error.reason === 'reference_stale' ? 'saved_secret_changed'
          : catalogRefusal[savedSecretOperationAdmissionStatus(error.reason)]);
      }
      return issued ? { status: 'unknown', code: 'delivery_unknown' }
        : signal?.aborted ? { status: 'canceled', code: 'canceled' } : refused('saved_secret_unavailable');
    } finally {
      bytes?.fill(0);
      bytes = null;
      await target?.finish().catch(() => undefined);
      target = null;
    }
  };
}
