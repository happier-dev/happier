import type {
  ConnectedAccountServiceKey,
  ConnectedServiceCredentialRevisionV1,
  ConnectedServiceMaterializationIdentityV1,
} from '@happier-dev/protocol';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { AgentLaunchMaterialization, AgentLaunchMaterializationTarget } from '@/daemon/agentIsolation/agentLaunchMaterials';
import type { RequesterWorkAttributionV1 } from '../../lifecycle/requesterWorkAttribution';
import type { ConnectedServiceChildSelection } from '../connectedServiceChildEnvironment';

export type ConnectedServiceRecoveryScope = Readonly<{ kind: 'session'; sessionId: string }> | Readonly<{ kind: 'run'; runId: string }>;

export function connectedServiceRecoveryScopeKey(scope: ConnectedServiceRecoveryScope): string {
  return scope.kind === 'session' ? scope.sessionId : `run:${scope.runId}`;
}

export type ConnectedServiceRuntimeBoundProfile = Readonly<{
  serviceId: ConnectedAccountServiceKey;
  profileId: string;
}>;

export type ConnectedServiceRuntimeBindingIdentity = ConnectedServiceRuntimeBoundProfile & Readonly<{
  groupId: string | null;
  groupGeneration: number | null;
  credentialRevision: ConnectedServiceCredentialRevisionV1 | null;
}>;

export type ConnectedServicesRuntimeBindingsV1Like = Readonly<{
  v?: unknown;
  bindingsByServiceId?: Record<string, unknown>;
}>;

export type ConnectedServiceRuntimeTargetInput = Readonly<{
  agentLaunchMaterials?: AgentLaunchMaterialization | null;
  agentLaunchTarget?: AgentLaunchMaterializationTarget;
  pid: number;
  agentId?: CatalogAgentId | string | null;
  sessionId?: string | null;
  /**
   * The daemon's SessionTrackingKey of the spawn that registered this target before its runner
   * reported a Session id; several fresh Sessions of one session host stay apart by it.
   */
  spawnTrackingKey?: string;
  connectedServicesBindingsRaw?: unknown;
  connectedServiceSelectionsEnv?: Pick<NodeJS.ProcessEnv, string> | null;
  connectedServiceSelectionsEnvRaw?: string | null;
  materializationKey?: string | null;
  connectedServiceMaterializationIdentityV1?: unknown;
  sessionDirectory?: string | null;
  /** Exact active purpose lease; Run refresh never borrows its runner's Session binding. */
  exactPurposeBindingSubjectId?: string;
  /** Nonsecret ownership retained from the admitted host producer, never wire authority. */
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  delivery?: Omit<import('@happier-dev/cli-common/connectedAccounts').BrokerConnectedAccountCredentialDelivery, 'refresh'>;
}>;

export type ConnectedServiceRuntimeTargetUpdate = ConnectedServiceRuntimeTargetInput;

export type ConnectedServiceRuntimeTarget = Readonly<{
  agentLaunchMaterials?: AgentLaunchMaterialization;
  /** The incumbent lease's destination survives retiring its selected bytes. */
  agentLaunchTarget?: AgentLaunchMaterializationTarget;
  pid: number;
  agentId: string | null;
  sessionId: string | null;
  spawnTrackingKey?: string;
  connectedServicesBindingsRaw: ConnectedServicesRuntimeBindingsV1Like;
  connectedServiceSelectionsEnv: Readonly<Record<string, string>>;
  connectedServiceSelections: ReadonlyArray<ConnectedServiceChildSelection>;
  materializationKey: string | null;
  connectedServiceMaterializationIdentityV1: ConnectedServiceMaterializationIdentityV1 | null;
  sessionDirectory: string | null;
  exactPurposeBindingSubjectId?: string;
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  delivery?: Omit<import('@happier-dev/cli-common/connectedAccounts').BrokerConnectedAccountCredentialDelivery, 'refresh'>;
  boundProfiles: ReadonlyArray<ConnectedServiceRuntimeBoundProfile>;
  activeBindings: ReadonlyArray<ConnectedServiceRuntimeBindingIdentity>;
  runtimeIdentityKey: string;
  revision: number;
}>;

export type ConnectedServiceRuntimeRegisteredTarget = ConnectedServiceRuntimeTarget & Readonly<{
  bindings: ReadonlyArray<ConnectedServiceRuntimeBindingIdentity>;
}>;

export type ConnectedServiceRuntimeRefreshTarget = Readonly<Omit<ConnectedServiceRuntimeTarget, 'agentId' | 'bindings' | 'materializationKey'> & {
  agentId: CatalogAgentId;
  materializationKey: string;
  bindings: ReadonlyArray<ConnectedServiceRuntimeBoundProfile>;
  childSelectionsByServiceId: ReadonlyMap<ConnectedAccountServiceKey, ConnectedServiceChildSelection> | null;
}>;

export type ConnectedServiceRuntimeQuotaTarget = Readonly<Omit<ConnectedServiceRuntimeTarget, 'bindings'> & {
  bindings: ConnectedServicesRuntimeBindingsV1Like;
  connectedServiceSelectionsEnv: Readonly<Record<string, string>>;
}>;
