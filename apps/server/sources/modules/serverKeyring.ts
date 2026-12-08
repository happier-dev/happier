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
