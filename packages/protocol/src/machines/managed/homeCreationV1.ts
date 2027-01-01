import { createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import * as z from '../../zodRuntimePolicy.js';
import { SessionProjectFilesV1Schema } from '../machineIsolationV1.js';
import { ManagedAcquireStartV1Schema } from './agentStartV1.js';
import type { ManagedMachinePresetContentV1 } from './managedMachinePresetContentV1.js';
import type { ManagedMachinePresetV1 } from './managedMachinePresetV1.js';
import type { ManagedMachineReadSnapshotV1 } from './managedMachineV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));

/** The Home makes a computer by itself only from a Preset it can read and pay for: its owner allowed cloud runs, or the Home provides it. */
export function canHomeCreateFromPresetContentV1(content: Pick<ManagedMachinePresetContentV1, 'launch' | 'hostedProviderSecretRef' | 'funding'>): boolean {
  return content.funding?.kind === 'home'
    || content.launch !== undefined && content.hostedProviderSecretRef !== undefined;
}

/** A personal Preset that names no computer is created by the Home; the Home reads only plain content. */
export function isHomeManagedPreset(preset: Pick<ManagedMachinePresetV1, 'owner' | 'contentEncryptionMode' | 'controller' | 'controllerPoolId'>): boolean {
  return preset.owner.kind === 'account' && preset.contentEncryptionMode === 'plain' && !preset.controller && !preset.controllerPoolId;
}

/**
 * Whether the Home made this computer for this Account. Such a record names no computer that controls it. The person's
 * choice of Agent and cloud computer is the consent to install the Agent there; every other computer keeps asking.
 */
export function isHomeMadeMachineOfAccount(machine: Pick<ManagedMachineReadSnapshotV1,
  'homeId' | 'enrolledMachineId' | 'controller' | 'custodianAccountId' | 'enrollmentAccountId'>, input: Readonly<{
    homeId: string; enrolledMachineId: string; accountId: string;
  }>): boolean {
  return machine.homeId === input.homeId && machine.enrolledMachineId === input.enrolledMachineId && !machine.controller
    && machine.custodianAccountId === input.accountId && (machine.enrollmentAccountId ?? input.accountId) === input.accountId;
}

/**
 * Its creation was cancelled or its Delete accepted: nothing continues it, and Home spends its request with it.
 * While the Home still works on it, a provider that made nothing hands over to the next one, so that isn't the end.
 */
export function isManagedMachineCreationEnded(machine: Pick<ManagedMachineReadSnapshotV1,
  'creationState' | 'allocation' | 'desired' | 'desiredWhen' | 'homeCreation'>): boolean {
  return machine.creationState !== 'active' || machine.allocation === 'confirmed-absent' && !machine.homeCreation?.pending
    || machine.desired === 'delete' && machine.desiredWhen === 'now';
}

/**
 * No computer is left and none will be made: it was deleted, or its creation was cancelled. One that a provider refused
 * can still be made by the next, for as long as the person wants it.
 */
export function isManagedMachineGoneForGood(machine: Readonly<{ allocation: string; desired: string; creationState: string }>): boolean {
  return machine.allocation === 'confirmed-absent' && (machine.desired === 'delete' || machine.creationState !== 'active');
}

/** The computer's own question after it signed in: what does the press that made it still owe? */
export const MANAGED_HOME_CREATION_PATH_V1 = '/v1/machines/managed/home-creation';
export const ManagedHomeCreationInputV1Schema = lazyDefinition(() => z.strictObject({
  homeId: id(), machineId: id(),
  /** The computer is done with it. With a code, its setup or the Start was refused there and the person's App takes over. */
  settled: z.optional(z.strictObject({ requestId: id(), errorCode: z.optional(id()) })),
}));
export const ManagedHomeCreationOutputV1Schema = createAnswerReadSchema(lazyDefinition(() => z.strictObject({
  creation: z.nullable(z.strictObject({ managedId: id(), requestId: id(), agentStart: z.optional(exactAnswerPart(ManagedAcquireStartV1Schema)),
    /** The Preset's own files, for a Start that names none. */
    projectFiles: z.optional(exactAnswerPart(SessionProjectFilesV1Schema)) })),
})));
