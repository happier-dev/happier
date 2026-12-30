import { rm } from 'node:fs/promises';
import type { AgentSessionConnectedAccountSelection } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentLaunchMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';

import type {
  ConnectedServiceCredentialRefreshFailureKindV1,
  ConnectedServiceCredentialRevisionV1,
  ConnectedAccountServiceKey,
  QualifiedConnectedAccountPurposeBindingV1,
  PluginSourceCustodyV1,
} from '@happier-dev/protocol';

/** Host-private custody captured from verified native state links during materialization. */
export type ConnectedServiceMaterializedStateObservationBinding = Readonly<{
  agentId: string;
  pluginId: string;
  sourceCustody: PluginSourceCustodyV1;
  nativeHomeRoot: string;
  entries: readonly Readonly<{
    entryPath: string;
    sourceEntryRoot: string;
    materializedEntryPath: string;
  }>[];
}>;

export type ConnectedServiceResolvedSelection =
  | Readonly<{
      kind: 'profile';
      serviceId: ConnectedAccountServiceKey;
      profileId: string;
      credentialRevision?: ConnectedServiceCredentialRevisionV1;
    }>
  | Readonly<{
      kind: 'group';
      serviceId: ConnectedAccountServiceKey;
      groupId: string;
      activeProfileId: string;
      fallbackProfileId: string;
      generation: number;
      credentialRevision?: ConnectedServiceCredentialRevisionV1;
      policy: unknown;
    }>;

export type ConnectedServicesMaterialization = Readonly<{
  env: Record<string, string>;
  producedConnectedAccountPurposes?: readonly string[];
  /** Context limits from the same Connected Account native home used for this probe. */
  modelContextWindows?: Readonly<Record<string, number>>;
  agentLaunchMaterials?: AgentLaunchMaterialization;
  sessionConnectedAccounts?: readonly AgentSessionConnectedAccountSelection[];
  unsetEnvKeys?: readonly string[];
  targetMaterializedRoot?: string | null;
  requestAuthMaterializedRoot?: string | null;
  materializedStateObservationBinding?: ConnectedServiceMaterializedStateObservationBinding;
  /** Direct grants that actually supplied a secret to the launched Agent's native home. */
  nativeHomeDirectCredentialResources?: readonly Readonly<{ resourceId: string; teamId?: string | null }>[];
  cleanupOnFailure: (() => void | Promise<void>) | null;
  cleanupOnExit: (() => void | Promise<void>) | null;
  diagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
  /**
   * Secret values this materialization injected into the Agent's env or wrote into its runtime
   * home (decided by the Connected Account credential owner). The launch owner adds them to its
   * redaction lease, which the runner registers for the Session transcript.
   */
  secretValues?: readonly string[];
}>;

export type ConnectedServiceMaterializationCredentialRefreshFailureCategory =
  ConnectedServiceCredentialRefreshFailureKindV1;

export type ConnectedServicesMaterializationDiagnostic = Readonly<{
  code: string;
  providerId?: string;
  serviceId?: ConnectedAccountServiceKey;
  severity?: 'info' | 'warning' | 'blocking';
  requestedStateMode?: string;
  effectiveStateMode?: string;
  reason?: string;
  entryName?: string;
  stateLinkFailure?: Readonly<{
    symlinkCode: string | null;
    hardLinkCode: string | null;
  }>;
  credentialRefreshFailure?: Readonly<{
    category: ConnectedServiceMaterializationCredentialRefreshFailureCategory;
    providerStatus?: number;
    providerErrorCode?: string;
  }>;
}>;

export function isBlockingConnectedServicesMaterializationDiagnostic(
  diagnostic: ConnectedServicesMaterializationDiagnostic,
): boolean {
  return diagnostic.severity === 'blocking';
}

export function collectBlockingConnectedServicesMaterializationDiagnostics(
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[] | undefined,
): readonly ConnectedServicesMaterializationDiagnostic[] {
  return (diagnostics ?? []).filter(isBlockingConnectedServicesMaterializationDiagnostic);
}

/**
 * Private host authority for the compatibility materializer. Revisioned launches carry the
 * complete manifest-derived qualified-purpose snapshot plus its request-auth subset. The sole raw
 * credential exception is the exact-v0.2.1 bounded one-shot adapter.
 */
export type ConnectedServicesMaterializationAuthority =
  | Readonly<{
      kind: 'qualified';
      purposeBindings: readonly QualifiedConnectedAccountPurposeBindingV1[];
      requestAuthPurposeBindings: readonly QualifiedConnectedAccountPurposeBindingV1[];
    }>
  | Readonly<{
      kind: 'legacy_unfenced_one_shot';
    }>;

/**
 * Idempotent cleanup receipt for one private materialized directory.
 *
 * The returned cleanup publishes an awaitable receipt: it resolves only after
 * the recursive removal completed. Best-effort callers suppress a failed
 * attempt and may retry; canonical custody callers opt into a typed, retryable
 * rejection when removal did not complete, so lifecycle owners can await real absence
 * before publishing their own settlement (terminal cleanup receipts, run
 * release, resource-scope retirement) instead of detaching the removal and
 * suppressing its outcome. Concurrent calls join the in-flight attempt; a
 * failed attempt stays retryable instead of latching success. The
 * connected-services orphan scheduler remains the crash backstop for callers
 * that never settle. `remove` is injected only by tests.
 */
export function createBestEffortCleanupDirectory(
  path: string,
  remove: (path: string) => Promise<void> = (target) =>
    rm(target, { recursive: true, force: true }),
  options: Readonly<{
    failureMode?: 'suppress' | 'reject';
  }> = {},
): () => Promise<void> {
  let removed = false;
  let inFlight: Promise<void> | null = null;
  return () => {
    if (removed) return Promise.resolve();
    inFlight ??= remove(path)
      .then(() => {
        removed = true;
      })
      .catch((cause: unknown) => {
        if (options.failureMode !== 'reject') return;
        throw Object.assign(
          new Error(
            'Connected-service materialized directory cleanup did not complete',
          ),
          { code: 'connected_service_materialized_cleanup_incomplete', cause },
        );
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
}
