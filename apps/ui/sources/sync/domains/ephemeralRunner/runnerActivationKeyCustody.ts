import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { RunnerActivationCreateRequestV1Schema, RunnerActivationSigningPrivateKeySchema } from '@happier-dev/protocol/ephemeralRunner/activation';
import { readDeviceLocalStorageString, writeDeviceLocalStorageString, removeDeviceLocalStorageString } from '@/auth/storage/deviceLocalStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { digest } from '@/platform/digest';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { createServerAccountScope, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { registerRunnerCreatorCustodyActivation } from './runnerCreatorLaunchCustody';

export type RunnerActivationKeyCustody = Readonly<{
    activationId: string;
    keyHandle: string;
    activationSigningPublicKey: string;
}>;

export class RunnerActivationKeyUnavailableError extends Error {
    readonly code = 'runner_activation_key_unavailable' as const;
    constructor() {
        super('Runner activation key custody is unavailable');
        this.name = 'RunnerActivationKeyUnavailableError';
    }
}

async function keyHandleFor(scope: ServerAccountScope, activationId: string): Promise<string> {
    const normalized = createServerAccountScope(scope.serverId, scope.accountId);
    if (!normalized || normalized.serverId !== scope.serverId || normalized.accountId !== scope.accountId
        || !RunnerActivationCreateRequestV1Schema.shape.activationId.safeParse(activationId).success) {
        throw new RunnerActivationKeyUnavailableError();
    }
    const scopeDigest = await digest('SHA-256', new TextEncoder().encode(serverAccountScopeKeySuffix(scope)));
    // Expo SecureStore permits only alphanumeric, dot, hyphen and underscore keys.
    return `happier-runner-activation-v1.${encodeBase64(scopeDigest, 'base64url')}.${activationId}`;
}

/** The stored value is the key's 32-byte seed. The ML-DSA library loads on first use, never at the App's start. */
async function readStoredKey(keyHandle: string): Promise<Readonly<{ privateKey: string; activationSigningPublicKey: string }>> {
    const parsed = RunnerActivationSigningPrivateKeySchema.safeParse(await readDeviceLocalStorageString(keyHandle));
    if (!parsed.success) throw new RunnerActivationKeyUnavailableError();
    const seed = decodeBase64(parsed.data, 'base64url');
    try {
        return { privateKey: parsed.data, activationSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') };
    } finally {
        seed.fill(0);
    }
}

async function verifyHandle(scope: ServerAccountScope, custody: RunnerActivationKeyCustody): Promise<void> {
    if (custody.keyHandle !== await keyHandleFor(scope, custody.activationId)) throw new RunnerActivationKeyUnavailableError();
}

/** Allocate once before activation creation and optionally bind its owning draft for failed-preparation recovery. */
export async function createRunnerActivationKeyCustody(
    scope: ServerAccountScope,
    draftId?: string,
): Promise<RunnerActivationKeyCustody> {
    const activationId = randomUUID();
    const keyHandle = await keyHandleFor(scope, activationId);
    const seed = getRandomBytes(32);
    try {
        const privateKey = encodeBase64(seed, 'base64url');
        await writeDeviceLocalStorageString(keyHandle, privateKey);
        const stored = await readStoredKey(keyHandle);
        if (stored.privateKey !== privateKey) throw new RunnerActivationKeyUnavailableError();
        await registerRunnerCreatorCustodyActivation(scope, activationId, draftId);
        return { activationId, keyHandle, activationSigningPublicKey: stored.activationSigningPublicKey };
    } catch {
        await removeDeviceLocalStorageString(keyHandle).catch(() => undefined);
        throw new RunnerActivationKeyUnavailableError();
    } finally {
        seed.fill(0);
    }
}

/** Reopen custody after remount from the synchronized public activation id. */
export async function openRunnerActivationKeyCustody(
    scope: ServerAccountScope,
    activationId: string,
): Promise<RunnerActivationKeyCustody> {
    const keyHandle = await keyHandleFor(scope, activationId);
    try {
        const { activationSigningPublicKey } = await readStoredKey(keyHandle);
        return { activationId, keyHandle, activationSigningPublicKey };
    } catch {
        throw new RunnerActivationKeyUnavailableError();
    }
}

/** Missing/corrupt custody never creates replacement material for an existing activation. */
export async function readRunnerActivationSigningKey(scope: ServerAccountScope, custody: RunnerActivationKeyCustody): Promise<string> {
    await verifyHandle(scope, custody);
    try {
        const stored = await readStoredKey(custody.keyHandle);
        if (stored.activationSigningPublicKey !== custody.activationSigningPublicKey) throw new RunnerActivationKeyUnavailableError();
        return stored.privateKey;
    } catch {
        throw new RunnerActivationKeyUnavailableError();
    }
}

/** The caller owns the discard decision; deleting a key never changes draft state. */
export async function removeRunnerActivationKeyCustody(scope: ServerAccountScope, custody: RunnerActivationKeyCustody): Promise<void> {
    await verifyHandle(scope, custody);
    try {
        await removeDeviceLocalStorageString(custody.keyHandle);
    } catch {
        throw new RunnerActivationKeyUnavailableError();
    }
}

/** Removes the exact key as part of creator custody cleanup by activation id. */
export async function removeRunnerActivationKeyCustodyByActivationId(
    scope: ServerAccountScope,
    activationId: string,
): Promise<void> {
    try {
        await removeDeviceLocalStorageString(await keyHandleFor(scope, activationId));
    } catch {
        throw new RunnerActivationKeyUnavailableError();
    }
}
