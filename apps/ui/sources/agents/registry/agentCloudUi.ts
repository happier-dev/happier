import type { ComponentType } from 'react';
import type { MachineSpawnReadinessV1 } from '@happier-dev/protocol/machines/machineSpawnReadinessV1';
import type { AgentCloudRepositoryV1 } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import type { SessionCredentialReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';

import { normalizeBundledAgentRoutingId, resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';

import type { CanonicalAgentId } from './registryCore';
import { isBundledAgentId } from './registryCore';
import { codexCloudUi } from './agentUiBehavior/codexCloudUi';
import { cursorCloudUi } from './agentUiBehavior/cursorCloudUi';
import { droidCloudUi } from './agentUiBehavior/droidCloudUi';
import { devinCloudUi } from './agentUiBehavior/devinCloudUi';
import { kiloCloudUi } from './agentUiBehavior/kiloCloudUi';
import { defaultCloudUi } from './agentUiBehavior/defaultCloudUi';

export type AgentCloudControllerProps = Readonly<{
    machineId: string | null;
    scope: Readonly<{ serverId: string; accountId: string }> | null;
    targetKey: string;
    controller: MachineSpawnReadinessV1['status'];
    awaitingWake: boolean;
    awaitingPreparation: boolean;
    openAgentSetup: () => void;
}>;

export type AgentCloudEnvironmentProps = AgentCloudControllerProps & Readonly<{
    value: string;
    onChange: (savedEnvironmentId: string) => void;
}>;

export type AgentCloudRepositoryProps = Readonly<{
    value: AgentCloudRepositoryV1 | undefined;
    onChange: (repository: AgentCloudRepositoryV1) => void;
}>;

export type AgentCloudHeaderPresentation = Readonly<{
    navigation?: Readonly<{ label: string; url: string }>;
    copy: readonly Readonly<{ id: 'id' | 'resume'; label: string; value: string }>[];
    waiting: string;
    paused: (accepted: boolean) => string;
}>;

export type AgentCloudCredentialReadiness =
    | Readonly<{ status: 'checking' | 'unavailable' }>
    | Readonly<{ status: 'observed'; fact: SessionCredentialReadinessV1 }>;

export type AgentCloudUi = Readonly<{
    label: () => string;
    title: () => string;
    environmentRequired: () => string;
    textOnlyReason?: () => string;
    consequence: (controllerName: string | null) => string;
    credentialPurpose?: QualifiedConnectedAccountPurposeV1;
    requiresLocalAgent?: true;
    supportsDefaultEnvironment?: true;
    Readiness: ComponentType<AgentCloudControllerProps & Readonly<{ credentialReadiness?: AgentCloudCredentialReadiness }>>;
    readHeader: (descriptor: RuntimeDescriptorV1, providerSessionId?: string | null) => AgentCloudHeaderPresentation | null;
}> & (
    | Readonly<{ Environment: ComponentType<AgentCloudEnvironmentProps>; Repository?: never }>
    | Readonly<{ Environment?: never; Repository: ComponentType<AgentCloudRepositoryProps> }>
);

const bundledCloudUi: Readonly<Partial<Record<CanonicalAgentId, AgentCloudUi>>> = {
    codex: codexCloudUi,
    cursor: cursorCloudUi,
    droid: droidCloudUi,
    devin: devinCloudUi,
    kilo: kiloCloudUi,
};

export function resolveAgentCloudUi(identity: unknown): AgentCloudUi | undefined {
    const agentId = typeof identity === 'string'
        ? normalizeBundledAgentRoutingId(identity) : resolveBundledAgentIdFromContributionIdentity(identity);
    return isBundledAgentId(agentId) ? bundledCloudUi[agentId] : undefined;
}

export function resolveCloudPlacementUi(entry: Readonly<{ cloudSession?: true; identity: unknown }>): AgentCloudUi | undefined {
    return entry.cloudSession ? resolveAgentCloudUi(entry.identity) ?? defaultCloudUi : undefined;
}
