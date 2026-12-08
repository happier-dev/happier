/** @moduleRealm daemon */
import type {
    ExternalAgentObservationLinkEvidenceBatchV1 as ProtocolExternalAgentObservationLinkEvidenceBatchV1,
    ExternalAgentObservationLinkKeyV1 as ProtocolExternalAgentObservationLinkKeyV1,
    ExternalAgentObservationReconcilePurposeV1 as ProtocolExternalAgentObservationReconcilePurposeV1,
    ExternalAgentObservationReconcileRequestV1 as ProtocolExternalAgentObservationReconcileRequestV1,
    ExternalAgentObservationReconcileResultV1 as ProtocolExternalAgentObservationReconcileResultV1,
    ExternalAgentObservationResourceGroupingV1 as ProtocolExternalAgentObservationResourceGroupingV1,
    ExternalAgentObservationResourceDescriptorOutcomeV1 as ProtocolExternalAgentObservationResourceDescriptorOutcomeV1,
    ExternalAgentObservationResourceDescriptorV1 as ProtocolExternalAgentObservationResourceDescriptorV1,
    ExternalAgentObservationResourceKeyV1 as ProtocolExternalAgentObservationResourceKeyV1,
    ExternalAgentObservationWatchFileChangesV1 as ProtocolExternalAgentObservationWatchFileChangesV1,
} from '@happier-dev/protocol';

import type {
    AgentExternalSessionsManagedEndpointRead,
    AgentExternalSessionsResolvedIdentity,
} from './externalSessions.js';
import type { Disposable } from './lifecycle.js';

export type AgentExternalSessionObservationLinkEvidenceBatchV1 =
    ProtocolExternalAgentObservationLinkEvidenceBatchV1;
export type AgentExternalSessionObservationLinkKeyV1 =
    ProtocolExternalAgentObservationLinkKeyV1;
export type AgentExternalSessionObservationReconcilePurposeV1 =
    ProtocolExternalAgentObservationReconcilePurposeV1;
export type AgentExternalSessionObservationReconcileRequestV1 =
    ProtocolExternalAgentObservationReconcileRequestV1;
export type AgentExternalSessionObservationReconcileResultV1 =
    ProtocolExternalAgentObservationReconcileResultV1;
export type AgentExternalSessionObservationResourceGroupingV1 =
    ProtocolExternalAgentObservationResourceGroupingV1;
export type AgentExternalSessionObservationResourceDescriptorOutcomeV1 =
    ProtocolExternalAgentObservationResourceDescriptorOutcomeV1;
export type AgentExternalSessionObservationResourceDescriptorV1 =
    ProtocolExternalAgentObservationResourceDescriptorV1;
export type AgentExternalSessionObservationResourceKeyV1 =
    ProtocolExternalAgentObservationResourceKeyV1;
export type AgentExternalSessionObservationWatchFileChangesV1 =
    ProtocolExternalAgentObservationWatchFileChangesV1;

export type AgentExternalSessionObservationDescribeResourceRequest =
    AgentExternalSessionsResolvedIdentity;

/** A native event can change transcript or lifecycle facts without changing accounting. */
type ObservationRefreshOptions = Readonly<{
    accounting?: boolean;
    /** Inference changed within the supplied native Session. Omit for a Session-wide change. */
    accountingInferenceId?: string;
}>;

export type AgentExternalSessionObservationObserveResourceRequest = Readonly<{
    resourceKey: AgentExternalSessionObservationResourceKeyV1;
    signal: AbortSignal;
    managedEndpointRead: AgentExternalSessionsManagedEndpointRead;
    emit(batch: AgentExternalSessionObservationLinkEvidenceBatchV1): void;
    /** Optional native Session evidence narrows accounting while host lifecycle
     * reconciliation retains its resource-wide semantics. */
    requestReconcile(nativeSessionId?: string, options?: ObservationRefreshOptions): void;
    /** Native Session evidence also invalidates consented accounting, including
     * Sessions without a Happier link. Omission requests coarse accounting. */
    requestTranscriptRefresh(linkKey: AgentExternalSessionObservationLinkKeyV1, nativeSessionId?: string, options?: ObservationRefreshOptions): void;
}>;

export type AgentExternalSessionObservationReconcileLink = Readonly<{
    linkKey: AgentExternalSessionObservationLinkKeyV1;
    linkedSource: AgentExternalSessionsResolvedIdentity;
}>;

export type AgentExternalSessionObservationReconcileResourceRequest = Readonly<{
    purpose: AgentExternalSessionObservationReconcilePurposeV1;
    resourceKey: AgentExternalSessionObservationResourceKeyV1;
    links: readonly AgentExternalSessionObservationReconcileLink[];
    signal: AbortSignal;
    managedEndpointRead: AgentExternalSessionsManagedEndpointRead;
    /** Optional host watch facts. Omission requires native freshness checks.
     * Empty changedFiles means an unchanged observed tree; omission means full
     * invalidation. Facts may be retained only until this demand is retired. */
    observation?: Readonly<{ lifetime: AbortSignal; changedFiles?: readonly string[] }>;
}>;

export type AgentExternalSessionObservationContribution = Readonly<{
    describeResource(
        request: AgentExternalSessionObservationDescribeResourceRequest,
    ): AgentExternalSessionObservationResourceGroupingV1;
    observeResource(
        request: AgentExternalSessionObservationObserveResourceRequest,
    ): Disposable | Promise<Disposable>;
    reconcileResource(
        request: AgentExternalSessionObservationReconcileResourceRequest,
    ): AgentExternalSessionObservationReconcileResultV1
        | Promise<AgentExternalSessionObservationReconcileResultV1>;
}>;
