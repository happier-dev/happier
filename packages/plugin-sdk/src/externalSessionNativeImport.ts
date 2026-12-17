/** @moduleRealm daemon */
import type { ExecService } from './exec.js';
import type { AgentExternalSessionSource, AgentExternalSessionsInvocation, AgentExternalSessionsResolvedIdentity, AgentExternalSessionsResolveLinkedIdentityRequest, AgentExternalSessionsResult } from './externalSessions.js';
import type { PluginContributionIdentity } from './identity.js';
import type { ManagedServices } from './managed-services/contract.js';

/** A primary native file resolved by the owning Agent, kept on the source Machine. */
export type AgentExternalSessionNativeImportSource = Readonly<{
  path: string;
  remoteSessionId: string;
}>;

export type AgentExternalSessionNativeImportSourceRequest = AgentExternalSessionsResolveLinkedIdentityRequest;

/** Native writes use the admitted requester's invocation, checkout and cancellation. */
export type AgentExternalSessionNativeImportRequest = Pick<AgentExternalSessionsInvocation, 'signal' | 'deadlineAtMs' | 'logger'> & Readonly<{
  sourceAgent: PluginContributionIdentity;
  nativeSource: AgentExternalSessionNativeImportSource;
  targetSource: AgentExternalSessionSource;
  checkout: string;
  /** Await after vendor discovery and immediately before the native write. */
  beforeWrite(): Promise<void>;
  exec: ExecService;
  managedServices: Pick<ManagedServices, 'supervise'>;
}>;

/** After submission, only a vendor-confirmed no-op can settle without a native ID. */
export type AgentExternalSessionNativeImportResult = AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>
  | Readonly<{ ok: false; code: 'native_import_source_not_detected' }>
  | Readonly<{ ok: false; code: 'native_import_no_identity'; writeEffect?: 'none' }>;

export type AgentExternalSessionNativeImport = Readonly<{
  importSession(request: AgentExternalSessionNativeImportRequest): Promise<AgentExternalSessionNativeImportResult>;
}>;
