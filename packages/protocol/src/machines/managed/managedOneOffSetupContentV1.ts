import tweetnacl from 'tweetnacl';

import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import {
    openAccountScopedBlobCiphertext,
    sealAccountScopedBlobCiphertext,
    type AccountScopedContentCryptoMaterial,
    type AdmittedAccountWritePolicy,
} from '../../crypto/accountScopedCipher.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachineSetupV1Schema, type MachineSetupV1 } from './machineSetupV1.js';
import {
    MANAGED_ONE_OFF_SETUP_CIPHER_KIND_V1,
    ManagedOneOffSetupContentV1Schema,
    type ManagedOneOffSetupContentV1,
} from './managedOneOffSetupEnvelopeV1.js';

const bindingSchema = lazyZodSchema(() => z.strictObject({
    homeId: z.string().check(z.minLength(1)),
    requestId: z.string().check(z.minLength(1)),
    setup: MachineSetupV1Schema,
}));
const bindingStoredReadSchema = lazyZodSchema(() => createStoredReadSchema(bindingSchema));

export function sealManagedOneOffSetupContentV1(input: Readonly<{
    homeId: string;
    requestId: string;
    setup: MachineSetupV1;
    material: AccountScopedContentCryptoMaterial;
    writePolicy: AdmittedAccountWritePolicy;
    randomBytes?: (length: number) => Uint8Array;
}>): ManagedOneOffSetupContentV1 {
    const payload = bindingSchema.parse({ homeId: input.homeId, requestId: input.requestId, setup: input.setup });
    return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        kind: MANAGED_ONE_OFF_SETUP_CIPHER_KIND_V1,
        material: input.material,
        payload,
        writePolicy: input.writePolicy,
        randomBytes: input.randomBytes ?? tweetnacl.randomBytes,
    }) };
}

export function openManagedOneOffSetupContentV1(input: Readonly<{
    homeId: string;
    requestId: string;
    content: unknown;
    material: AccountScopedContentCryptoMaterial | null;
    predecessorHistory?: RecoverySelectedResealHistory | null;
}>): Readonly<{ status: 'opened'; setup: MachineSetupV1 }> | Readonly<{
    status: 'unavailable'; reason: 'encryption-material-unavailable' | 'invalid-stored-content';
}> {
    const content = ManagedOneOffSetupContentV1Schema.safeParse(input.content);
    if (!content.success) return { status: 'unavailable', reason: 'invalid-stored-content' };
    if (!input.material) return { status: 'unavailable', reason: 'encryption-material-unavailable' };
    const opened = openAccountScopedBlobCiphertext({
        kind: MANAGED_ONE_OFF_SETUP_CIPHER_KIND_V1,
        material: input.material,
        ciphertext: content.data.c,
        predecessorHistory: input.predecessorHistory,
    });
    const binding = bindingStoredReadSchema.safeParse(opened?.value);
    if (!binding.success || binding.data.homeId !== input.homeId || binding.data.requestId !== input.requestId) {
        return { status: 'unavailable', reason: 'invalid-stored-content' };
    }
    return { status: 'opened', setup: binding.data.setup };
}
