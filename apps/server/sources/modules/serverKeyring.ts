import { createHmac } from 'node:crypto';
import { parseBooleanEnv } from '@/config/env';

export type ServerKey = Readonly<{ id: string; secret: string }>;
export type ServerKeyring = Readonly<{ active: ServerKey; previous: readonly ServerKey[] }>;

/** Shared parser for independent server signing and storage keyrings. */
export function parseServerKeyring(value: unknown): ServerKeyring {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid server keyring');
    const record = value as Record<string, unknown>;
    const parseKey = (input: unknown): ServerKey => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid server key');
        const key = input as Record<string, unknown>;
        if (typeof key.id !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(key.id)
            || typeof key.secret !== 'string' || !key.secret.trim()) throw new Error('Invalid server key');
        return { id: key.id, secret: key.secret };
    };
    if (record.previous !== undefined && !Array.isArray(record.previous)) throw new Error('Invalid server keyring');
    const active = parseKey(record.active);
    const previous = (record.previous ?? []).map(parseKey);
    if (new Set([active.id, ...previous.map(key => key.id)]).size !== previous.length + 1) {
        throw new Error('Duplicate server key ID');
    }
    return { active, previous };
}

/** The original sealing derivation consumed the environment bytes verbatim. */
export function readLegacyServerSealingSecret(env: NodeJS.ProcessEnv): string | undefined {
    return env.HANDY_MASTER_SECRET;
}

export function readLegacyServerMasterSecret(env: NodeJS.ProcessEnv): string | undefined {
    return readLegacyServerSealingSecret(env)?.trim() || undefined;
}

export function readServerKeyring(raw: string | undefined): ServerKeyring | undefined {
    return raw ? parseServerKeyring(JSON.parse(raw) as unknown) : undefined;
}

/** Whether this Home seals storage with its own keyring (`initEncrypt` reads the same variable at startup). */
export function hasServerStorageKeyring(env: NodeJS.ProcessEnv): boolean {
    return readServerKeyring(env.HAPPIER_SERVER_STORAGE_KEYRING) !== undefined;
}

function assertIndependentServerKeyrings(
    signing: ServerKeyring | undefined, sealing: ServerKeyring | undefined, legacySecret: string,
): void {
    const storageSecrets = new Set([legacySecret]);
    for (const key of sealing ? [sealing.active, ...sealing.previous] : []) {
        if (key.secret === legacySecret) throw new Error('Storage sealing key must differ from the signing secret');
        storageSecrets.add(key.secret);
    }
    if (signing && [signing.active, ...signing.previous].some(key => storageSecrets.has(key.secret))) {
        throw new Error('Auth signing key must differ from storage sealing keys');
    }
}

export function readServerKeyrings(
    env: NodeJS.ProcessEnv,
    legacySecret = readLegacyServerMasterSecret(env) ?? '',
    storageOverride?: ServerKeyring,
): Readonly<{
    signing: ServerKeyring | undefined;
    storage: ServerKeyring | undefined;
    acceptLegacyAccountTokens: boolean;
}> {
    const signing = readServerKeyring(env.HAPPIER_SERVER_AUTH_KEYRING);
    const storage = storageOverride === undefined
        ? readServerKeyring(env.HAPPIER_SERVER_STORAGE_KEYRING) : parseServerKeyring(storageOverride);
    assertIndependentServerKeyrings(signing, storage, legacySecret);
    const retireLegacyAccountTokens = parseBooleanEnv(env.HAPPIER_SERVER_AUTH_RETIRE_LEGACY_TOKENS, false);
    if (retireLegacyAccountTokens && !signing) {
        throw new Error('HAPPIER_SERVER_AUTH_RETIRE_LEGACY_TOKENS requires HAPPIER_SERVER_AUTH_KEYRING');
    }
    return { signing, storage, acceptLegacyAccountTokens: !retireLegacyAccountTokens };
}

/** Reuse the derived keys while a process's configured signing keyring is unchanged. */
export function createServerAuthPurposeKeyReader(purpose: string) {
    let cached: Readonly<{ raw: string; keys: { active: Buffer; previous: readonly Buffer[] } }> | undefined;
    return (env: NodeJS.ProcessEnv = process.env) => {
        const raw = env.HAPPIER_SERVER_AUTH_KEYRING;
        if (!raw) return undefined;
        if (cached?.raw === raw) return cached.keys;
        const ring = parseServerKeyring(JSON.parse(raw) as unknown);
        const derive = (key: ServerKey) => createHmac('sha256', key.secret)
            .update('happier.server-auth.purpose.v1\0').update(purpose).digest();
        const keys = { active: derive(ring.active), previous: ring.previous.map(derive) };
        cached = { raw, keys };
        return keys;
    };
}
