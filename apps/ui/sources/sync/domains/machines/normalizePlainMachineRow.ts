import type { Machine, MachineLockedReason } from '@/sync/domains/state/storageTypes';
import { MachineKindFromLegacyProjectionSchema } from '@happier-dev/protocol/machines/machineKind';
import { MachineAccessClassV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineOperationProtocolCapabilitiesV1StoredReadSchema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { StoredMachinePublishedMetadataV1Schema, StoredMachinePublishedDaemonStateV1Schema, projectMachinePublishedMetadataFromRowV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import type { DevcontainerChildProjectionV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import { MachineInstallationMlDsa65PublicKeySchema } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { haveSameMachineContentAuthority } from './machineContentAuthority';

type MachineIdentityFields = Pick<
    Machine,
    | 'kind'
    | 'presenceProtocolVersion'
    | 'presenceTransitions'
    | 'replacedByMachineId'
    | 'replacedAt'
    | 'replacementReason'
    | 'replacementSource'
    | 'replacementActorUserId'
    | 'accessClass'
    | 'installationId'
    | 'installationMlDsa65PublicKey'
    | 'contentPublicKeyFingerprint'
    | 'operationProtocolCapabilities'
    | 'operationProtocolCapabilitiesRevision'
>;

type MachineIdentityFieldSource = Readonly<Partial<Omit<MachineIdentityFields, 'operationProtocolCapabilities' | 'accessClass'>> & {
    operationProtocolCapabilities?: unknown;
    accessClass?: unknown;
}>;

export type FetchedMachineRow = Readonly<{
    id: string;
    managedMachineRef?: Machine['managedMachineRef'];
    managedInputRuntime?: Machine['managedInputRuntime'];
    rentalWakeOwnerAccountId?: Machine['rentalWakeOwnerAccountId'];
    deploymentApp?: Machine['deploymentApp'];
    devcontainerChild?: DevcontainerChildProjectionV1 | null;
    kind?: Machine['kind'];
    metadata: string | null;
    metadataVersion: number;
    daemonState?: string | null;
    daemonStateVersion?: number;
    dataEncryptionKey?: string | null;
    keyBasis?: Machine['keyBasis'];
    access?: Machine['access'];
    pairingRequired?: Machine['pairingRequired'];
    isShared?: boolean;
    historicalContentOmitted?: true;
    recipientWorkPending?: boolean;
    recipientWorkCursor?: number;
    storageMode?: Machine['storageMode'];
    runnerContentKeyBinding?: unknown;
    seq: number;
    active: boolean;
    activeAt: number;
    presenceProtocolVersion?: 1;
    presenceTransitions?: Machine['presenceTransitions'];
    revokedAt?: number | null;
    replacedByMachineId?: string | null;
    replacedAt?: number | string | null;
    replacementReason?: string | null;
    replacementSource?: string | null;
    replacementActorUserId?: string | null;
    /** Untrusted census field; `readMachineIdentityFields` admits only a known class. */
    accessClass?: unknown;
    installationId?: string | null;
    installationMlDsa65PublicKey?: string | null;
    contentPublicKeyFingerprint?: string | null;
    operationProtocolCapabilities?: unknown;
    operationProtocolCapabilitiesRevision?: number | null;
    createdAt: number;
    updatedAt: number;
}>;

export function readMachineIdentityFields(source: MachineIdentityFieldSource): MachineIdentityFields {
    const installationMlDsa65PublicKey = MachineInstallationMlDsa65PublicKeySchema.safeParse(source.installationMlDsa65PublicKey);
    const capabilities = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(source.operationProtocolCapabilities);
    const revision = source.operationProtocolCapabilitiesRevision;
    const accepted = capabilities.success && typeof revision === 'number' && Number.isInteger(revision) && revision > 0;
    const accessClass = MachineAccessClassV1Schema.safeParse(source.accessClass);
    return {
        kind: MachineKindFromLegacyProjectionSchema.parse(source.kind),
        ...(source.presenceProtocolVersion === 1 ? { presenceProtocolVersion: 1 as const } : {}),
        ...(source.presenceTransitions !== undefined ? { presenceTransitions: source.presenceTransitions } : {}),
        replacedByMachineId: source.replacedByMachineId ?? null,
        replacedAt: source.replacedAt ?? null,
        replacementReason: source.replacementReason ?? null,
        replacementSource: source.replacementSource ?? null,
        replacementActorUserId: source.replacementActorUserId ?? null,
        // Identity overlays must withdraw a previously Full class on malformed reads.
        accessClass: accessClass.success ? accessClass.data : undefined,
        installationId: source.installationId ?? null,
        installationMlDsa65PublicKey: installationMlDsa65PublicKey.success ? installationMlDsa65PublicKey.data : null,
        contentPublicKeyFingerprint: source.contentPublicKeyFingerprint ?? null,
        operationProtocolCapabilities: accepted ? capabilities.data : null,
        operationProtocolCapabilitiesRevision: accepted ? revision : null,
    };
}

export function readMachinePublishedContext(machine: FetchedMachineRow) {
    return {
        ...(machine.managedMachineRef !== undefined ? { managedMachineRef: machine.managedMachineRef } : {}),
        ...(machine.managedInputRuntime !== undefined ? { managedInputRuntime: machine.managedInputRuntime } : {}),
        ...(machine.rentalWakeOwnerAccountId !== undefined ? { rentalWakeOwnerAccountId: machine.rentalWakeOwnerAccountId } : {}),
        ...(machine.deploymentApp !== undefined ? { deploymentApp: machine.deploymentApp } : {}),
        dataEncryptionKey: machine.dataEncryptionKey ?? null,
        ...(machine.keyBasis !== undefined ? { keyBasis: machine.keyBasis } : {}),
        ...(machine.access !== undefined ? { access: machine.access } : {}),
        ...(machine.isShared !== undefined ? { isShared: machine.isShared } : {}),
        pairingRequired: machine.pairingRequired === true ? true as const : undefined,
    };
}

export function createLockedMachineView(
    machine: FetchedMachineRow,
    reason: MachineLockedReason,
    storageMode: 'plain' | 'e2ee' = 'e2ee',
    _previous?: Machine | null,
): Machine {
    return {
        id: machine.id,
        seq: machine.seq,
        createdAt: machine.createdAt,
        updatedAt: machine.updatedAt,
        active: machine.active,
        activeAt: machine.activeAt,
        revokedAt: machine.revokedAt ?? null,
        metadata: null,
        metadataVersion: machine.metadataVersion,
        daemonState: null,
        // Nothing is opened under a locked view; the published revision stays in `keyBasis`.
        daemonStateVersion: 0,
        ...readMachineIdentityFields(machine),
        ...readMachinePublishedContext(machine),
        storageMode,
        availability: {
            kind: 'locked',
            reason,
        },
    };
}

export function decodePlainMachineMetadata(value: string): Machine['metadata'] {
    const parsed = StoredMachinePublishedMetadataV1Schema.safeParse(decodePlainMachineStoredContent(value));
    return parsed.success ? parsed.data : null;
}

export function decodePlainMachineDaemonState(value: string): Machine['daemonState'] {
    const parsed = StoredMachinePublishedDaemonStateV1Schema.safeParse(decodePlainMachineStoredContent(value));
    return parsed.success ? parsed.data : null;
}

export function normalizePlainMachineRow(machine: FetchedMachineRow, previous?: Machine | null): Machine {
    // Versions identify already admitted content, not access. Callers resolve
    // the current mode/key/access first; absent content still withdraws a field.
    const canReuse = previous?.storageMode === 'plain' && canRetainOpenedMachineContent(machine, previous);
    let metadata = machine.metadata && canReuse && previous.metadataVersion === machine.metadataVersion
        ? previous.metadata : null;
    if (machine.metadata && !metadata) {
        metadata = decodePlainMachineMetadata(machine.metadata);
    }
    if (!metadata) return createLockedMachineView(machine, 'content_unreadable', 'plain', previous);
    let daemonState = machine.daemonState && canReuse && previous.daemonStateVersion === (machine.daemonStateVersion ?? 0)
        ? previous.daemonState : null;
    if (machine.daemonState && daemonState == null) {
        daemonState = decodePlainMachineDaemonState(machine.daemonState);
    }
    return {
        id: machine.id,
        seq: machine.seq,
        createdAt: machine.createdAt,
        updatedAt: machine.updatedAt,
        active: machine.active,
        activeAt: machine.activeAt,
        revokedAt: machine.revokedAt ?? null,
        metadata: projectMachinePublishedMetadataFromRowV1(metadata, machine.devcontainerChild),
        metadataVersion: machine.metadataVersion,
        daemonState,
        daemonStateVersion: machine.daemonStateVersion ?? 0,
        storageMode: 'plain',
        availability: { kind: 'available' },
        ...readMachineIdentityFields(machine),
        ...readMachinePublishedContext(machine),
    };
}

/** Same-key pending content retains presentation, never fresh execution authority. */
export function canRetainOpenedMachineContent(machine: Parameters<typeof haveSameMachineContentAuthority>[0], incumbent: Machine | null | undefined): boolean {
    return incumbent?.availability?.kind === 'available'
        && haveSameMachineContentAuthority(incumbent, machine);
}
