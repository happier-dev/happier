import type { AgentProviderCredentialTransport } from '@happier-dev/plugin-sdk/agents/runtime';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { renderProviderCredentialDestinationV1 } from '@happier-dev/protocol/providers/credentials/v1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveProviderSecretBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ProviderErrorV1, ProviderSettingsV1, ProviderCredentialTransportV1 } from '@happier-dev/protocol';

import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ProviderProbeCredential } from '../probe/client';
import type { ResolvedProviderConnectionRecord } from '../registry/types';
import { awaitWithinProviderOperation, ProviderOperationAbandonedError, type ProviderOperationLifetime } from '../operationLifetime';
import { refreshSavedSecretCatalogAdmissionForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { SavedSecretOperationAdmissionError,
  acquireSavedSecretMaterializerForOperation,
  type SavedSecretCatalogOperationAdmissionV1 } from '@/settings/secrets/savedSecretCatalogRead';
import { createLaunchSecretReferenceOverlayProviderErrorV1 } from '@/settings/secrets/secretReferenceOverlay';
import {
  resolveProviderCredentialPlaintext,
  resolveProviderCredentialPlaintextAsync,
  type ProviderProbeHostCredentialReference,
} from './credentials';
import { TeamCredentialDirectMaterialOperationError } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import { createProviderRedactionLease } from './redaction';
import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import type { SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';

/**
 * The Saved Secret owner's admission outcome as a Provider refusal, through the
 * owner's launch projection. A failure without a typed reason means the Home
 * catalog could not be read, which is the owner's `reference_unavailable`.
 */
export function providerSavedSecretAdmissionError(
  error: unknown,
  context: Readonly<{ connectionId: string; machineId: string }>,
): ProviderErrorV1 {
  if (error instanceof SavedSecretOperationAdmissionError) {
    return createLaunchSecretReferenceOverlayProviderErrorV1(error, context);
  }
  const failureCause = projectActionFailureCauseV1(error);
  const hasTransportDiagnostic = failureCause.phase !== 'dispatch'
    || failureCause.errorCode !== null || failureCause.httpStatus !== null;
  return createLaunchSecretReferenceOverlayProviderErrorV1(
    'reference_unavailable',
    hasTransportDiagnostic ? { ...context, failureCause } : context,
  );
}

export type RuntimeProviderSavedSecretAdmission = SavedSecretCatalogOperationAdmissionV1 & Readonly<{
  primaryReference: string | null;
}>;

/** Refresh only the selected shared credential at a new Provider operation's admission. */
export async function admitRuntimeProviderSavedSecret(input: Readonly<{
  connection: Pick<ResolvedProviderConnectionRecord, 'connectionId' | 'machineId' | 'authorization' | 'deployment' | 'source'>;
  providerSettings: ProviderSettingsV1;
  snapshot: ActiveAccountSettingsSnapshot;
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
  lifetime: ProviderOperationLifetime;
  operationContext?: SavedSecretOperationContextV1 | null;
  /** The new Session is granted this connection's keys, so nothing is read for them here. */
  grantedToSession?: boolean;
  /** Selects a declared usage source; callers never supply an arbitrary secret slot. */
  usageSourceId?: string;
  /** Required companions of the operation's canonically selected transport only. */
  additionalCredentials?: readonly Readonly<{ slotId: string }>[];
  /** The same operation's primary acquisition, before its transport was selected. */
  admittedPrimaryCredential?: RuntimeProviderSavedSecretAdmission;
}>): Promise<Readonly<
  | ({ ok: true } & RuntimeProviderSavedSecretAdmission)
  | { ok: false; error: ProviderErrorV1 }
>> {
  const { connection, snapshot } = input;
  const context = { connectionId: connection.connectionId, machineId: connection.machineId };
  if (!connection.authorization.authorized) {
    return { ok: false, error: createProviderErrorV1(connection.authorization.errorCode, context) };
  }
  if (connection.deployment.kind === 'managedLocal') return { ok: true, snapshot, catalogRead: false, primaryReference: null };
  const definition = connection.source.kind === 'contribution' ? connection.source.definition : connection.source.template;
  const usageSource = input.usageSourceId === undefined ? undefined
    : connection.source.kind === 'contribution'
      ? connection.source.definition.usageSources?.find(source => source.id === input.usageSourceId)
      : undefined;
  if (input.usageSourceId !== undefined && !usageSource) {
    return { ok: false, error: createProviderErrorV1('provider_probe_authorization_invalid', context) };
  }
  const credential = usageSource?.billingCredential ?? definition.credential;
  if (!credential) return { ok: true, snapshot, catalogRead: false, primaryReference: null };
  let references: { ref: string }[];
  let primaryReference: string | null;
  try {
    primaryReference = resolveProviderSecretBindingIdV1(input.providerSettings, connection.connectionId, connection.machineId, credential.slotId);
    const admitted = input.admittedPrimaryCredential;
    if (admitted && (admitted.snapshot.scopeKey !== snapshot.scopeKey || admitted.primaryReference !== primaryReference)) {
      return { ok: false, error: createProviderErrorV1('provider_authorization_changed', context) };
    }
    const slotIds = [credential.slotId, ...(input.additionalCredentials ?? []).map(row => row.slotId)];
    references = [...new Set(slotIds)].flatMap(slotId => {
      const ref = slotId === credential.slotId ? primaryReference
        : resolveProviderSecretBindingIdV1(input.providerSettings, connection.connectionId, connection.machineId, slotId);
      return ref !== null && ref !== admitted?.primaryReference && parseSavedSecretRefV1(ref).kind === 'shared_resource' ? [{ ref }] : [];
    });
  } catch (error) {
    // An unparseable binding is a configuration fault, not a Home read.
    return { ok: false, error: createProviderErrorV1('provider_secret_missing', context, error) };
  }
  if (!references.length) {
    return { ok: true, snapshot: input.admittedPrimaryCredential?.snapshot ?? snapshot, catalogRead: false, primaryReference };
  }
  if (!snapshot.scopeKey || input.getAccountSettingsSnapshot()?.scopeKey !== snapshot.scopeKey) {
    return { ok: false, error: createProviderErrorV1('provider_authorization_changed', context) };
  }
  if (input.grantedToSession) return { ok: true, snapshot, catalogRead: false, primaryReference };
  // A requester's selected connection brings the keys it may use here. Nothing
  // on this Machine can read another from their withheld Account Settings.
  const selected = input.operationContext?.selectedProviderConnection;
  if (selected) {
    if (references.every(({ ref }) => selected.credentials?.some(credential => credential.ref === ref))) {
      return { ok: true, snapshot, catalogRead: false, primaryReference };
    }
    return { ok: false, error: createLaunchSecretReferenceOverlayProviderErrorV1('reference_unavailable', context) };
  }
  if (input.operationContext === null) {
    return { ok: false, error: createProviderErrorV1('provider_authorization_changed', context) };
  }
  try {
    const admission = await awaitWithinProviderOperation(refreshSavedSecretCatalogAdmissionForOperation({
      expectedScopeKey: snapshot.scopeKey,
      references,
      ...(input.operationContext ? { operationContext: input.operationContext } : {}),
      ...(input.lifetime.signal ? { signal: input.lifetime.signal } : {}),
    }), input.lifetime);
    const admitted = admission.snapshot;
    const current = input.getAccountSettingsSnapshot();
    // Home admits this secret acquisition. An Account switch withdraws custody;
    // edits within that Account do not re-admit an already captured operation.
    if (admitted.scopeKey !== snapshot.scopeKey || current?.scopeKey !== snapshot.scopeKey) {
      return { ok: false, error: createProviderErrorV1('provider_authorization_changed', context) };
    }
    return { ok: true, snapshot: { ...snapshot, ...admission.material,
      settingsSecretsReadKeys: admitted.settingsSecretsReadKeys }, catalogRead: admission.catalogRead, primaryReference };
  } catch (error) {
    if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
    return { ok: false, error: providerSavedSecretAdmissionError(error, context) };
  }
}

export function renderProviderProbeCredential(
  value: string,
  transport: Pick<ProviderCredentialTransportV1, 'destination'>,
): ProviderProbeCredential {
  return renderProviderCredentialDestinationV1(value, transport.destination);
}

export function readProviderLaunchCredentialRedactionValues(
  value: string,
  transport: Pick<ProviderCredentialTransportV1, 'destination'> | null,
): readonly string[] {
  const rendered = transport ? renderProviderProbeCredential(value, transport).value : value;
  return rendered === value ? [value] : [value, rendered];
}

export async function resolveRuntimeProviderCredential(
  input: Readonly<{
    credentialRef: Omit<ProviderProbeHostCredentialReference, 'transport'> & Readonly<{
      transport: Pick<AgentProviderCredentialTransport, 'destination' | 'additionalCredentials'>;
    }>;
    getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
    sourceKind?: 'inline';
    secretSources?: TargetSecretSourcesV1;
    resolveSavedSecretMaterializer?: (signal?: AbortSignal) => Promise<SavedSecretMaterializerV1>;
    operationContext?: SavedSecretOperationContextV1;
    signal?: AbortSignal;
    openTeamDirect?: Parameters<typeof resolveProviderCredentialPlaintextAsync>[0]['openTeamDirect'];
  }>,
) {
  let snapshot: ProviderProbeHostCredentialReference['admittedSnapshot'] | null | undefined;
  try {
    const current = input.getAccountSettingsSnapshot();
    snapshot = input.credentialRef.admittedSnapshot ?? current;
    if (input.credentialRef.admittedSnapshot && (!current || current.scopeKey !== snapshot?.scopeKey)) snapshot = null;
  } catch (error) {
    if (
      error instanceof TeamCredentialDirectMaterialOperationError
      || error instanceof ProviderOperationAbandonedError
      || (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error;
    }
    return {
      ok: false as const,
      error: createProviderErrorV1('provider_secret_missing', {
        connectionId: input.credentialRef.connectionId,
        machineId: input.credentialRef.machineId,
      }, error),
    };
  }
  if (!snapshot) {
    return {
      ok: false as const,
      error: createProviderErrorV1('provider_authorization_changed', {
        connectionId: input.credentialRef.connectionId,
        machineId: input.credentialRef.machineId,
      }),
    };
  }
  try {
    const reference = input.credentialRef.reference;
    const savedSecretMaterializer = input.resolveSavedSecretMaterializer
      ? await input.resolveSavedSecretMaterializer(input.signal)
      : reference.kind === 'apiKey' ? await acquireSavedSecretMaterializerForOperation({
        snapshot,
        references: [{ ref: reference.secretId }, ...(reference.additionalCredentials ?? []).map(row => ({ ref: row.secretId }))],
        operationContext: input.operationContext ?? input.credentialRef.admittedOperationContext,
        signal: input.signal,
        sourceKind: input.sourceKind,
        secretSources: input.secretSources,
        isCurrent: () => input.getAccountSettingsSnapshot()?.scopeKey === snapshot.scopeKey && !input.signal?.aborted,
      }) : undefined;
    const common = {
      accountSettings: snapshot.settings,
      savedSecretResources: snapshot.savedSecretResources,
      settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
      connectionId: input.credentialRef.connectionId,
      machineId: input.credentialRef.machineId,
      savedSecretMaterializer: savedSecretMaterializer ?? null,
    };
    const resolved = input.credentialRef.reference.kind === 'team_direct'
      ? await resolveProviderCredentialPlaintextAsync({
          ...common,
          reference: input.credentialRef.reference,
          openTeamDirect: input.openTeamDirect,
        })
      : resolveProviderCredentialPlaintext({
          ...common,
          reference: input.credentialRef.reference,
        });
    if (!resolved.ok) return resolved;
    if (resolved.credential.kind !== 'apiKey') {
      return {
        ok: false as const,
        error: createProviderErrorV1('provider_secret_missing', {
          connectionId: input.credentialRef.connectionId,
          machineId: input.credentialRef.machineId,
        }),
      };
    }
    const primary = renderProviderProbeCredential(resolved.credential.value, input.credentialRef.transport);
    const additionalCredentials = (input.credentialRef.transport.additionalCredentials ?? []).map(declaration => {
      if (resolved.credential.kind !== 'apiKey') throw new Error('Provider credential disappeared');
      const material = resolved.credential.additionalCredentials?.find(row => row.slotId === declaration.slotId);
      if (!material) throw new Error('Provider companion credential is missing');
      return renderProviderProbeCredential(material.value, { destination: declaration.destination });
    });
    const credential = { ...primary, ...(additionalCredentials.length ? { additionalCredentials } : {}) };
    const redaction = createProviderRedactionLease({
      values: [resolved.credential.value, credential.value,
        ...(resolved.credential.additionalCredentials ?? []).map(row => row.value), ...additionalCredentials.map(row => row.value)],
    });
    return {
      ok: true as const,
      lease: Object.freeze({
        credential,
        redact: redaction.redact,
        containsSensitiveValue: redaction.containsSensitiveValue,
        createStreamingSanitizer: redaction.createStreamingSanitizer,
        close: redaction.close,
      }),
    };
  } catch (error) {
    if (
      error instanceof TeamCredentialDirectMaterialOperationError
      || error instanceof ProviderOperationAbandonedError
      || (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error;
    }
    return {
      ok: false as const,
      error: error instanceof SavedSecretOperationAdmissionError ? providerSavedSecretAdmissionError(error, {
        connectionId: input.credentialRef.connectionId,
        machineId: input.credentialRef.machineId,
      }) : createProviderErrorV1('provider_secret_missing', {
        connectionId: input.credentialRef.connectionId,
        machineId: input.credentialRef.machineId,
      }, error),
    };
  }
}
