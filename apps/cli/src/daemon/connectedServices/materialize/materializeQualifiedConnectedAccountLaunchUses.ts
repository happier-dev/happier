import { BrokerConnectedAccountNativeFileRequiredError, type BrokerConnectedAccountCredentialDelivery } from '@happier-dev/cli-common/connectedAccounts';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import type { QualifiedConnectedAccountRef, QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol';

import type {
  StablePluginConnectedAccountsOwner,
} from '@/plugins/runtime/invocation/services/connectedAccounts';
import type {
  ManagedServiceCredentialFileCleanup,
  ManagedServiceCredentialFileOwner,
} from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import type {
  AgentSpawnQualifiedPurposeBindingSnapshot,
} from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { normalizeUnsetEnvKeys } from '@/utils/processEnv/buildScopedProcessEnv';
import { join } from 'node:path';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import type { AgentLaunchMaterialization, AgentLaunchMaterializationTarget } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { appendGitConfigEnvironment } from '@/scm/gitConfigEnvironment';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';

type CredentialFileScope = Parameters<ManagedServiceCredentialFileOwner['materialize']>[0]['scope'];

/** A selected purpose must produce credentials across its applicable launch uses. */
export function assertQualifiedConnectedAccountLaunchUsesProduced(input: Readonly<{
  snapshot: AgentSpawnQualifiedPurposeBindingSnapshot;
  producedPurposeKeys: ReadonlySet<string>;
  nativeHomeUses?: 'defer' | 'include';
  isPurposeBound?(purpose: QualifiedConnectedAccountPurposeV1): boolean;
}>): void {
  const nativeHomeUses = input.snapshot.fileMaterializationPurposes ?? [];
  const deferredPurposes = input.nativeHomeUses === 'defer'
    ? new Set(nativeHomeUses.map(scope => qualifiedPurposeKey(scope.purpose)))
    : undefined;
  const uses = [
    ...(input.snapshot.environmentUses ?? []),
    ...(input.snapshot.fileEnvironmentUses ?? []),
    ...(input.nativeHomeUses === 'include' ? nativeHomeUses : []),
  ];
  for (const { purpose } of uses) {
    const key = qualifiedPurposeKey(purpose);
    const bound = input.isPurposeBound?.(purpose) ?? input.snapshot.bindings.some(binding => qualifiedPurposeKey(binding.purpose) === key);
    if (!bound || deferredPurposes?.has(key)) continue;
    if (!input.producedPurposeKeys.has(key)) throw new PluginError({
      code: 'credential_unavailable',
      message: 'Connected Account launch credential is unavailable',
      retryable: false,
      details: { failureCause: { phase: 'authentication', code: 'credential_unavailable',
        failureReason: 'authentication_required', retryable: false } },
    });
  }
}

/**
 * Host-owned projection of an Agent's qualified Connected Account launch uses.
 * Plugins declare purposes and the environment destinations; account selection,
 * materialization, path custody, and cleanup remain with the canonical host owners.
 */
export async function materializeQualifiedConnectedAccountLaunchUses(input: Readonly<{
  connectedAccountsOwner: Pick<StablePluginConnectedAccountsOwner, 'getBinding' | 'materialize'>;
  credentialFileOwner?: ManagedServiceCredentialFileOwner | null;
  snapshot: AgentSpawnQualifiedPurposeBindingSnapshot;
  exactPurposeBindingSubjectId?: string;
  processEnvironment?: Readonly<Record<string, string | undefined>>;
  sessionId?: string;
  requesterAccountId?: string;
  delivery?: BrokerConnectedAccountCredentialDelivery;
  signal: AbortSignal;
  agentLaunchTarget?: AgentLaunchMaterializationTarget;
  deferToNativeHome?: boolean;
  writeArtifacts?: <T>(write: () => Promise<T>) => Promise<T>;
  isPurposeBound?(purpose: QualifiedConnectedAccountPurposeV1): boolean;
  expectedAccountsByPurposeKey?: ReadonlyMap<string, QualifiedConnectedAccountRef>;
  credentialFileScope?: CredentialFileScope;
  retainCredentialFileCleanup?(cleanup: ManagedServiceCredentialFileCleanup): void;
  observeMaterializationSecretValues?(values: readonly string[]): void;
}>): Promise<Readonly<{
  env: Readonly<Record<string, string>>;
  unsetEnvKeys: readonly string[];
  producedPurposeKeys: readonly string[];
  agentLaunchMaterials?: AgentLaunchMaterialization;
}>> {
  const materializedEnvironment: Record<string, string> = Object.create(null);
  const producedPurposeKeys = new Set<string>();
  const expectedAccountsByPurposeKey = new Map(
    input.expectedAccountsByPurposeKey ?? [],
  );
  const expectedAccountPromisesByPurposeKey = new Map<string, Promise<QualifiedConnectedAccountRef>>();
  const boundPurposeKeys = input.isPurposeBound
    ? null
    : new Set(input.snapshot.bindings.map((binding) => qualifiedPurposeKey(binding.purpose)));
  const isPurposeBound = input.isPurposeBound ?? ((purpose) => boundPurposeKeys!.has(qualifiedPurposeKey(purpose)));

  const resolveExpectedAccount = async (
    purpose: QualifiedConnectedAccountPurposeV1,
    serviceRefs: Parameters<StablePluginConnectedAccountsOwner['getBinding']>[0]['serviceRefs'],
  ): Promise<QualifiedConnectedAccountRef> => {
    const purposeKey = qualifiedPurposeKey(purpose);
    const retained = expectedAccountsByPurposeKey.get(purposeKey);
    if (retained) return retained;
    const inFlight = expectedAccountPromisesByPurposeKey.get(purposeKey);
    if (inFlight) return inFlight;
    const pending = (async () => {
      const binding = await input.connectedAccountsOwner.getBinding({
        purpose,
        serviceRefs,
        requireSelected: true,
        ...(input.exactPurposeBindingSubjectId
          ? { exactPurposeBindingSubjectId: input.exactPurposeBindingSubjectId }
          : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        signal: input.signal,
      });
      if (!binding) {
        throw new Error('Connected Account launch binding is unavailable');
      }
      const expected = Object.freeze({
        service: Object.freeze({ ...binding.account.service }),
        accountId: binding.account.accountId,
      });
      expectedAccountsByPurposeKey.set(purposeKey, expected);
      return expected;
    })();
    expectedAccountPromisesByPurposeKey.set(purposeKey, pending);
    try {
      return await pending;
    } catch (error) {
      expectedAccountPromisesByPurposeKey.delete(purposeKey);
      throw error;
    }
  };

  const MATERIALIZE_USE_CONCURRENCY = 8;
  const boundEnvironmentUses = (input.snapshot.environmentUses ?? []).filter((use) => isPurposeBound(use.purpose));
  const nativeFilePurposeKeys = input.deferToNativeHome
    ? new Set((input.snapshot.fileMaterializationPurposes ?? []).map(scope => qualifiedPurposeKey(scope.purpose)))
    : null;
  const boundFileUses = (input.snapshot.fileEnvironmentUses ?? [])
    .map((use, index) => ({ index, use }))
    .filter(({ use }) => isPurposeBound(use.purpose));

  const [envMaterializations, fileMaterializations] = await Promise.all([
    mapWithConcurrency(boundEnvironmentUses, MATERIALIZE_USE_CONCURRENCY, async (use) => {
      const expectedAccount = await resolveExpectedAccount(use.purpose, use.serviceRefs);
      const materialization = await input.connectedAccountsOwner.materialize({
        purpose: use.purpose,
        serviceRefs: use.serviceRefs,
        ...(input.exactPurposeBindingSubjectId
          ? { exactPurposeBindingSubjectId: input.exactPurposeBindingSubjectId }
          : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.requesterAccountId ? { requesterAccountId: input.requesterAccountId } : {}),
        ...(input.delivery ? { delivery: input.delivery } : {}),
        expectedAccount,
        observeMaterializationSecretValues: input.observeMaterializationSecretValues,
        request: Object.freeze({
          kind: 'environment' as const,
          keys: Object.freeze([use.environmentKey]),
        }),
        signal: input.signal,
      }).catch((error: unknown) => {
        // This purpose's native writer acquires the Broker credential at the native
        // home boundary. A launch environment value could outlive later file updates.
        if (error instanceof BrokerConnectedAccountNativeFileRequiredError
          && nativeFilePurposeKeys?.has(qualifiedPurposeKey(use.purpose))) return null;
        throw error;
      });
      input.signal.throwIfAborted();
      return { use, materialization };
    }),
    mapWithConcurrency(boundFileUses, MATERIALIZE_USE_CONCURRENCY, async ({ index, use }) => {
      const expectedAccount = await resolveExpectedAccount(use.purpose, use.serviceRefs);
      const materialization = await input.connectedAccountsOwner.materialize({
        purpose: use.purpose,
        serviceRefs: use.serviceRefs,
        ...(input.exactPurposeBindingSubjectId
          ? { exactPurposeBindingSubjectId: input.exactPurposeBindingSubjectId }
          : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.requesterAccountId ? { requesterAccountId: input.requesterAccountId } : {}),
        ...(input.delivery ? { delivery: input.delivery } : {}),
        expectedAccount,
        observeMaterializationSecretValues: input.observeMaterializationSecretValues,
        request: Object.freeze({
          kind: 'files' as const,
          fileIds: Object.freeze([use.fileId]),
        }),
        signal: input.signal,
      });
      input.signal.throwIfAborted();
      return { index, use, materialization };
    }),
  ]);

  for (const { use, materialization } of envMaterializations) {
    if (!materialization) continue;
    if (materialization.kind !== 'environment') {
      throw new Error(
        `Connected Account launch environment '${use.environmentKey}' returned the wrong materialization kind`,
      );
    }
    const value = materialization.env[use.environmentKey];
    if (typeof value !== 'string' || value.length === 0) {
      continue;
    }
    materializedEnvironment[use.environmentKey] = value;
    if (use.gitCredentialHelper) {
      const helper = use.gitCredentialHelper;
      // Reset the inherited helper chain at this host before adding gh. Git
      // must never hand this process credential to an ambient store helper.
      const key = `credential.https://${helper.host}.helper`;
      const config = appendGitConfigEnvironment({ ...(input.processEnvironment ?? sessionProcessEnvironment()), ...materializedEnvironment },
        [[key, ''], [key, `!${[helper.executable, ...helper.args].map(safeBashSingleQuote).join(' ')}`]]);
      if (config) Object.assign(materializedEnvironment, config);
    }
    producedPurposeKeys.add(qualifiedPurposeKey(use.purpose));
  }

  const files: Record<string, Uint8Array> = Object.create(null);
  const environmentKeysByMaterializedId = new Map<string, string>();
  for (const { index, use, materialization } of fileMaterializations) {
    if (materialization.kind !== 'files') {
      throw new Error(
        `Connected Account launch file '${use.fileId}' returned the wrong materialization kind`,
      );
    }
    if (!Object.prototype.hasOwnProperty.call(materialization.files, use.fileId)
      || materialization.files[use.fileId]!.byteLength === 0) {
      continue;
    }
    producedPurposeKeys.add(qualifiedPurposeKey(use.purpose));
    const materializedId = String(index);
    files[materializedId] = materialization.files[use.fileId]!;
    environmentKeysByMaterializedId.set(materializedId, use.environmentKey);
  }

  assertQualifiedConnectedAccountLaunchUsesProduced({
    snapshot: input.snapshot, producedPurposeKeys, isPurposeBound,
    ...(input.deferToNativeHome ? { nativeHomeUses: 'defer' } : {}),
  });

  if (environmentKeysByMaterializedId.size > 0) {
    const { credentialFileOwner, credentialFileScope, retainCredentialFileCleanup } = input;
    if (
      !credentialFileOwner
      || !credentialFileScope
      || !retainCredentialFileCleanup
    ) {
      throw new Error('Connected Account credential-file authority is unavailable');
    }
    input.signal.throwIfAborted();
    const writeArtifacts = input.writeArtifacts ?? (async <T>(write: () => Promise<T>) => await write());
    const credentialFiles = await writeArtifacts(() => credentialFileOwner.materialize({
      scope: credentialFileScope,
      files: Object.freeze(files),
      retainCleanup: retainCredentialFileCleanup,
    }));
    for (const [materializedId, environmentKey] of environmentKeysByMaterializedId) {
      const path = credentialFiles.pathsByFileId[materializedId];
      if (!path) {
        throw new Error(
          `Connected Account launch file '${materializedId}' has no host path`,
        );
      }
      materializedEnvironment[environmentKey] = path;
    }
  }

  const agentLaunchMaterials = input.agentLaunchTarget ? Object.freeze({
    runtimeHome: input.agentLaunchTarget.runtimeHome,
    ...(input.agentLaunchTarget.memberIdentity ? { memberIdentity: input.agentLaunchTarget.memberIdentity } : {}),
    environment: Object.freeze({ ...materializedEnvironment,
      ...Object.fromEntries([...environmentKeysByMaterializedId].map(([id, key]) =>
        [key, join(input.agentLaunchTarget!.runtimeHome, 'files', id)])),
    }),
    selectedMaterials: Object.freeze(Object.entries(files).map(([id, contents]) => Object.freeze({
      relativePath: `files/${id}`, contentBase64: Buffer.from(contents).toString('base64'),
    }))),
  }) : undefined;
  // Purpose cleanup removes inherited alternatives, never the material just acquired.
  const materializedEnvironmentKeys = new Set(Object.keys(materializedEnvironment).map(key => key.toUpperCase()));
  return Object.freeze({
    env: Object.freeze(materializedEnvironment),
    producedPurposeKeys: Object.freeze([...producedPurposeKeys]),
    ...(agentLaunchMaterials ? { agentLaunchMaterials } : {}),
    unsetEnvKeys: normalizeUnsetEnvKeys((input.snapshot.environmentUnsetUses ?? [])
      .filter(use => isPurposeBound(use.purpose) && !materializedEnvironmentKeys.has(use.environmentKey.toUpperCase()))
      .map(use => use.environmentKey)),
  });
}
