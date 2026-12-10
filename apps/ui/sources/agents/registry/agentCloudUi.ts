import type { ComponentType } from 'react';
import type { MachineSpawnReadinessV1 } from '@happier-dev/protocol/machines/machineSpawnReadinessV1';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import type { SessionCredentialReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';

import type { CanonicalAgentId } from './registryCore';
import { isBundledAgentId } from './registryCore';
import { codexCloudUi } from './agentUiBehavior/codexCloudUi';
import { cursorCloudUi } from './agentUiBehavior/cursorCloudUi';
import { droidCloudUi } from './agentUiBehavior/droidCloudUi';
import { devinCloudUi } from './agentUiBehavior/devinCloudUi';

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
    Environment: ComponentType<AgentCloudEnvironmentProps>;
    credentialPurpose?: QualifiedConnectedAccountPurposeV1;
    Readiness: ComponentType<AgentCloudControllerProps & Readonly<{ credentialReadiness?: AgentCloudCredentialReadiness }>>;
    readHeader: (descriptor: RuntimeDescriptorV1, providerSessionId?: string | null) => AgentCloudHeaderPresentation | null;
}>;

const bundledCloudUi: Readonly<Partial<Record<CanonicalAgentId, AgentCloudUi>>> = {
    codex: codexCloudUi,
    cursor: cursorCloudUi,
    droid: droidCloudUi,
    devin: devinCloudUi,
};

export function resolveAgentCloudUi(agentId: string | null | undefined): AgentCloudUi | undefined {
    return isBundledAgentId(agentId) ? bundledCloudUi[agentId] : undefined;
}
