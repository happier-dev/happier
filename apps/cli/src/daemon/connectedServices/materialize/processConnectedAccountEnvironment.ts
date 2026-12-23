import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { isProjectFiniteActionIdV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import type { DaemonConnectedAccountPurposeBindingRuntime } from '../purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import type { resolveSystemToolLaunchPurposeDeclarations } from '../requestAuth/agentPurposeDeclarations';
import type { ActionPurposeBindingAdmissionInput } from '../purposeBindings/teamDirectMaterialAdmission';
import { assertLaunchPurposeDeliverySupported, mergeLaunchPurposeDeclarationSnapshots, selectBoundSystemToolLaunchPurposeDeclarations } from '../requestAuth/agentPurposeDeclarations';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import { materializeQualifiedConnectedAccountLaunchUses } from './materializeQualifiedConnectedAccountLaunchUses';
import { stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { createExternalActionRequesterServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';

export type ConnectedAccountProcessEnvironment = Readonly<Record<string, string>>;
export type ConnectedAccountProcessEnvironmentMaterialization = Readonly<{
  environment: ConnectedAccountProcessEnvironment;
  secretValues: readonly string[];
}>;
export type ConnectedAccountProcessEnvironmentProducer = (environment: ConnectedAccountProcessEnvironment,
  signal: AbortSignal) => Promise<ConnectedAccountProcessEnvironmentMaterialization>;
type ToolDeclarations = ReturnType<typeof resolveSystemToolLaunchPurposeDeclarations>;
export type SessionConnectedAccountProcessEnvironmentInput = Readonly<{
  sessionId: string;
  requesterAccountId: string;
  environment: ConnectedAccountProcessEnvironment;
  signal: AbortSignal;
}>;
export type SessionConnectedAccountProcessEnvironmentProducer = (input: SessionConnectedAccountProcessEnvironmentInput) => Promise<ConnectedAccountProcessEnvironmentMaterialization>;

async function materializeProcessEnvironment(input: Pick<Parameters<typeof materializeQualifiedConnectedAccountLaunchUses>[0],
  'connectedAccountsOwner' | 'snapshot' | 'exactPurposeBindingSubjectId' | 'sessionId' | 'signal'> & Readonly<{
  processEnvironment: ConnectedAccountProcessEnvironment;
}>): Promise<ConnectedAccountProcessEnvironmentMaterialization> {
  const secretValues = new Set<string>();
  const materialized = await materializeQualifiedConnectedAccountLaunchUses({
    ...input,
    observeMaterializationSecretValues(values) {
      for (const value of values) secretValues.add(value);
    },
  });
  return {
    environment: stripUnsetEnvironmentVariables({ ...input.processEnvironment, ...materialized.env }, materialized.unsetEnvKeys),
    secretValues: [...secretValues],
  };
}

/**
 * Checks whether an already-ready Connected Account purposes catalog binds any
 * declared system-tool launch purpose (either direct account/group binding or
 * team resource selection). Fails closed (`null`) whenever the catalog is
 * absent, loading, or unavailable so callers keep the full materialization path.
 */
export function hasBoundDeclaredSystemToolLaunchPurposes(
  catalog: ConnectedAccountCatalogSnapshotV1 | undefined,
  declarations: ToolDeclarations,
): boolean | null {
  if (!declarations.length) return false;
  if (!catalog || catalog.status !== 'ready' || catalog.record.key !== 'purposes') return null;
  const declaredKeys = new Set(
    declarations.flatMap(declaration => declaration.snapshot.authorizedPurposes.map(scope => qualifiedPurposeKey(scope.purpose))),
  );
  const { bindings, teamResourceSelections } = catalog.record.value;
  return bindings.some(entry => declaredKeys.has(qualifiedPurposeKey(entry.purpose)))
    || (teamResourceSelections?.some(entry => declaredKeys.has(qualifiedPurposeKey(entry.purpose))) ?? false);
}

/** Selection is captured once by the finite operation. Each actual child
 * process then acquires material through that same admitted purpose subject. */
export async function prepareFiniteConnectedAccountProcessEnvironment(input: Readonly<{
  runtime: Pick<DaemonConnectedAccountPurposeBindingRuntime, 'owner' | 'resolveCurrentSessionPurposeBindingSnapshot' | 'admitActionPurposeBindings'>;
  declarations: ToolDeclarations;
  subject: Omit<ActionPurposeBindingAdmissionInput['subject'], 'consumer' | 'consumers'>;
  actionContext?: ActionExecutorContext;
  signal: AbortSignal;
}>): Promise<Readonly<{ produce: ConnectedAccountProcessEnvironmentProducer; dispose(): void }>> {
  if (!input.declarations.length) return { produce: async environment => ({ environment, secretValues: [] }), dispose() {} };
  const declarations = mergeLaunchPurposeDeclarationSnapshots(input.declarations.map(declaration => declaration.snapshot));
  const selected = await input.runtime.resolveCurrentSessionPurposeBindingSnapshot({
    authorizedPurposes: declarations.authorizedPurposes, signal: input.signal });
  const deliveryByPurpose = new Map(selected.teamResourceSelections.map(entry => [qualifiedPurposeKey(entry.purpose), entry.selection.deliveryMode]));
  assertLaunchPurposeDeliverySupported({ declarations: input.declarations,
    readDeliveryMode: scope => deliveryByPurpose.get(qualifiedPurposeKey(scope.purpose)) ?? null });
  const authorization = input.actionContext?.externalActionExecutionAuthorization;
  const resolveRequestHeaders = authorization && selected.directMaterialOrigins.length > 0
    && isProjectFiniteActionIdV1(input.subject.actionId)
    ? createExternalActionRequesterServerRequestHeaders(input.actionContext) : undefined;
  const admission = await input.runtime.admitActionPurposeBindings({
    subject: { ...input.subject, consumer: input.declarations[0]!.consumer,
      consumers: input.declarations.map(declaration => declaration.consumer) },
    purposes: selected.purposes, bindings: selected.bindings, directMaterialOrigins: selected.directMaterialOrigins,
    ...(authorization && resolveRequestHeaders ? { resolveRequestHeaders,
      directMaterialOperation: { requestId: authorization.binding.requestId, pluginVersions: new Map(
        input.declarations.flatMap(declaration => declaration.pluginVersion
          ? [[declaration.consumer.pluginId, declaration.pluginVersion] as const] : [])) } } : {}),
    signal: input.signal,
  });
  if (admission.kind !== 'local') throw new PluginError({ code: 'credential_unavailable',
    message: 'Process credentials require direct material', retryable: false });
  const snapshot = { ...declarations, purposes: selected.purposes, bindings: selected.bindings };
  return {
    produce(environment, signal) {
      return materializeProcessEnvironment({ connectedAccountsOwner: input.runtime.owner,
        snapshot, exactPurposeBindingSubjectId: admission.lease.subjectId, processEnvironment: environment, signal });
    },
    dispose: () => admission.lease.dispose(),
  };
}

/** Associated processes consume the Session's admitted selection, including an
 * explicitly unbound choice. They never resolve current Account defaults. */
export async function materializeSessionConnectedAccountProcessEnvironment(input: Readonly<{
  runtime: Pick<DaemonConnectedAccountPurposeBindingRuntime, 'readSessionPurposeBindingSnapshot'>
    & Readonly<{ owner: StablePluginConnectedAccountsOwner }> | undefined;
  /** Exact retained Session selections, never current Account defaults. Read only after lost in-memory admission. */
  readSessionBindings?: () => Promise<ConnectedServiceBindingsV2 | null>;
  declarations: ToolDeclarations;
  sessionId: string;
  environment: ConnectedAccountProcessEnvironment;
  signal: AbortSignal;
}>): Promise<ConnectedAccountProcessEnvironmentMaterialization> {
  if (!input.declarations.length) return { environment: input.environment, secretValues: [] };
  const runtime = input.runtime;
  const admitted = runtime?.readSessionPurposeBindingSnapshot(input.sessionId);
  if (!runtime || !admitted) {
    const retained = await input.readSessionBindings?.();
    if (retained && !selectBoundSystemToolLaunchPurposeDeclarations(input.declarations, retained).length) {
      return { environment: input.environment, secretValues: [] };
    }
    throw new PluginError({ code: 'credential_unavailable',
      message: 'The admitted Session credential binding is unavailable', retryable: false });
  }
  const covered = new Set(admitted.purposes.map(qualifiedPurposeKey));
  const declarations = mergeLaunchPurposeDeclarationSnapshots(input.declarations.map(declaration => declaration.snapshot));
  // A tool added after this Session began has no admitted credential selection.
  const snapshot = { ...declarations, purposes: admitted.purposes, bindings: admitted.bindings,
    environmentUses: declarations.environmentUses?.filter(use => covered.has(qualifiedPurposeKey(use.purpose))),
    environmentUnsetUses: declarations.environmentUnsetUses?.filter(use => covered.has(qualifiedPurposeKey(use.purpose))) };
  return materializeProcessEnvironment({ connectedAccountsOwner: runtime.owner,
    snapshot, exactPurposeBindingSubjectId: admitted.subjectId, sessionId: input.sessionId,
    processEnvironment: input.environment, signal: input.signal });
}
