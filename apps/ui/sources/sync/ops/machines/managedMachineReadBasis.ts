import { SAVED_CONTENT_AUTHORSHIP_REQUIRED, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedOpaquePresetReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachineForegroundCreationSetupV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedMachinePresetContentV1, ManagedMachinePresetRecipientProjectionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { isResourceDataKeyAuthoredByAccount } from '@/sync/encryption/resourceDataKey';

/**
 * The sole resize-sealing basis: an exact recipient projection already opened
 * at an Account custody boundary. It deliberately contains no audience list
 * and is never sent to Home.
 */
export type ManagedMachinePresetResizeProjectionBasisV1 = Readonly<{
    presetId: string;
    contentEncryptionMode: 'plain' | 'e2ee';
    recipientProjection: ManagedMachinePresetRecipientProjectionV1;
    resize: ManagedMachinePresetContentV1['resize'];
}>;
/** Whose included hours pay: a Team's, or without one the person's own. Empty when the content that says so can't be opened. */
export type ManagedMachineIncludedHoursV1 = Readonly<Partial<Extract<NonNullable<ManagedMachinePresetContentV1['funding']>, { kind: 'home' }>>>;
type ManagedMachinePresetReadSnapshotBasisV1 = Readonly<{
    originalRead: ManagedOpaquePresetReadV1;
    resizeBasis?: ManagedMachinePresetResizeProjectionBasisV1;
    launchName?: string;
    imageRevision?: number;
    projectFiles?: ManagedMachinePresetContentV1['projectFiles'];
    includedHours?: ManagedMachineIncludedHoursV1;
    /** Undefined when the encrypted content could not open; null when it has no Setup. */
    foregroundCreationSetup?: ManagedMachineForegroundCreationSetupV1 | null;
}>;
const managedMachinePresetReadSnapshotBasisV1: unique symbol = Symbol('managedMachinePresetReadSnapshotBasisV1');
type ManagedMachineReadSnapshotWithBasisV1 = ManagedMachineReadSnapshotV1 & Readonly<{
    [managedMachinePresetReadSnapshotBasisV1]?: ManagedMachinePresetReadSnapshotBasisV1;
}>;

export function attachManagedMachineReadSnapshotBasis(machine: ManagedMachineReadSnapshotV1,
    basis: ManagedMachinePresetReadSnapshotBasisV1): ManagedMachineReadSnapshotV1 {
    const local = { ...machine } as ManagedMachineReadSnapshotWithBasisV1;
    Object.defineProperty(local, managedMachinePresetReadSnapshotBasisV1, {
        value: Object.freeze(basis), enumerable: false, configurable: false, writable: false,
    });
    return local;
}

export function readManagedMachineReadSnapshotBasis(machine: ManagedMachineReadSnapshotV1): ManagedMachinePresetReadSnapshotBasisV1 | null {
    const candidate = Object.getOwnPropertyDescriptor(machine, managedMachinePresetReadSnapshotBasisV1)?.value;
    if (!candidate || typeof candidate !== 'object') return null;
    const basis = candidate as ManagedMachinePresetReadSnapshotBasisV1;
    const original = basis.originalRead.machine;
    const preset = machine.preset;
    if (machine.id !== original.id || machine.homeId !== original.homeId || !preset
        || preset.id !== original.preset.id || preset.revision !== original.preset.revision
        || preset.contentEncryptionMode !== original.preset.contentEncryptionMode) return null;
    return basis;
}

/** The Home can seal content to the Account's public key itself, so only the Account's own envelope proves who wrote a Preset. */
export function readManagedMachinePresetAuthorshipRefusal(projection: ManagedMachinePresetRecipientProjectionV1): ActionExecuteFailure | null {
    return projection.recipientEnvelope && isResourceDataKeyAuthoredByAccount(projection.recipientEnvelope.encryptedDataKey) ? null
        : { ok: false, errorCode: SAVED_CONTENT_AUTHORSHIP_REQUIRED, error: SAVED_CONTENT_AUTHORSHIP_REQUIRED,
            details: { savedContentKind: 'preset' }, effectAttempted: false };
}

/** The Home stores the picked Preset unchanged, so a row that holds anything else isn't the computer the person asked for. */
export function readForegroundCreationRefusal(machine: ManagedMachineReadSnapshotV1,
    picked: ManagedMachinePresetRecipientProjectionV1['content']): ActionExecuteFailure | null {
    const returned = readManagedMachineReadSnapshotBasis(machine)?.originalRead.presetContent;
    return returned && sameStrictJsonValue(returned.content, picked) ? readManagedMachinePresetAuthorshipRefusal(returned)
        : { ok: false, errorCode: 'resource_mismatch', error: 'resource_mismatch' };
}

/** Whether this client opened the row at an Account custody boundary. */
export function hasManagedMachineReadSnapshotBasis(machine: ManagedMachineReadSnapshotV1): boolean {
    return Object.hasOwn(machine, managedMachinePresetReadSnapshotBasisV1);
}

/** The included hours that pay for this Machine; `null` when an account at its provider does. */
export function readManagedMachineIncludedHours(machine: ManagedMachineReadSnapshotV1): ManagedMachineIncludedHoursV1 | null {
    return readManagedMachineReadSnapshotBasis(machine)?.includedHours ?? null;
}
