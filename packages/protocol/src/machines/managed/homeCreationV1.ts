import { lazyDefinition } from '../../lazyZodSchema.js';
import * as z from '../../zodRuntimePolicy.js';
import { SessionProjectFilesV1Schema } from '../machineIsolationV1.js';
import { ManagedAcquireAgentStartV1Schema } from './agentStartV1.js';
import type { ManagedMachinePresetContentV1 } from './managedMachinePresetContentV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));

/** The Home makes a computer by itself only from a Preset it can read and pay for: its owner allowed cloud runs, or credits fund it. */
export function canHomeCreateFromPresetContentV1(content: Pick<ManagedMachinePresetContentV1, 'launch' | 'hostedProviderSecretRef' | 'funding'>): boolean {
  return content.launch !== undefined
    && (content.hostedProviderSecretRef !== undefined || content.funding?.kind === 'happierCredits');
}

/** The computer's own question after it signed in: what does the press that made it still owe? */
export const MANAGED_HOME_CREATION_PATH_V1 = '/v1/machines/managed/home-creation';
export const ManagedHomeCreationInputV1Schema = lazyDefinition(() => z.strictObject({
  homeId: id(), machineId: id(),
  /** The computer is done with it. With a code, its setup or the Start was refused there and the person's App takes over. */
  settled: z.optional(z.strictObject({ requestId: id(), errorCode: z.optional(id()) })),
}));
export const ManagedHomeCreationOutputV1Schema = lazyDefinition(() => z.strictObject({
  creation: z.nullable(z.strictObject({ managedId: id(), requestId: id(), agentStart: z.optional(ManagedAcquireAgentStartV1Schema),
    /** The Preset's own files, for a Start that names none. */
    projectFiles: z.optional(SessionProjectFilesV1Schema) })),
}));
