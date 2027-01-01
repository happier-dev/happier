import type { Machine } from '../state/storageTypes';

type MachineContentAuthority = Pick<Machine, 'id' | 'dataEncryptionKey' | 'keyBasis' | 'installationId'
    | 'installationMlDsa65PublicKey' | 'contentPublicKeyFingerprint' | 'access' | 'isShared' | 'revokedAt'
    | 'replacedByMachineId' | 'replacedAt'>;

/** Content versions are meaningful only within this admitted installation/access/key basis. */
export function haveSameMachineContentAuthority(previous: MachineContentAuthority, next: MachineContentAuthority): boolean {
    return previous.id === next.id
        && (previous.dataEncryptionKey ?? null) === (next.dataEncryptionKey ?? null)
        && (previous.keyBasis ? previous.keyBasis.dataEncryptionKey : previous.dataEncryptionKey ?? null)
            === (next.keyBasis ? next.keyBasis.dataEncryptionKey : next.dataEncryptionKey ?? null)
        && (previous.installationId ?? null) === (next.installationId ?? null)
        && (previous.installationMlDsa65PublicKey ?? null) === (next.installationMlDsa65PublicKey ?? null)
        && (previous.contentPublicKeyFingerprint ?? null) === (next.contentPublicKeyFingerprint ?? null)
        && (previous.revokedAt ?? null) === (next.revokedAt ?? null)
        && (previous.replacedByMachineId ?? null) === (next.replacedByMachineId ?? null)
        && (previous.replacedAt ?? null) === (next.replacedAt ?? null)
        && Boolean(previous.isShared) === Boolean(next.isShared)
        && (previous.access?.custodian.accountId ?? null) === (next.access?.custodian.accountId ?? null)
        && (previous.access?.role ?? null) === (next.access?.role ?? null)
        && (previous.access?.resourceMode ?? null) === (next.access?.resourceMode ?? null)
        && (previous.access?.accessState ?? null) === (next.access?.accessState ?? null);
}
