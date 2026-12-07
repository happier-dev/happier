import { KeyTree, crypto } from 'privacy-kit';

type SealingKey = Readonly<{ id: string; secret: string }>;
type SealingKeys = Readonly<{ active: SealingKey; previous: readonly SealingKey[] }>;

const marker = new TextEncoder().encode('happier-sealed:v2:');
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let legacyTree: KeyTree | null = null;
let activeKey: Readonly<{ id: string; tree: KeyTree; prefix: Uint8Array<ArrayBuffer> }> | null = null;
let previousKeys = new Map<string, KeyTree>();

export let symmetricEnvelopeOverheadBytes = KeyTree.symmetricEnvelopeOverheadBytes;

function parseSealingKeys(value: unknown): SealingKeys {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid server sealing keyring');
    const record = value as Record<string, unknown>;
    const parseKey = (input: unknown): SealingKey => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid server sealing key');
        const key = input as Record<string, unknown>;
        if (typeof key.id !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(key.id)
            || typeof key.secret !== 'string' || !key.secret.trim()) throw new Error('Invalid server sealing key');
        return { id: key.id, secret: key.secret };
    };
    if (record.previous !== undefined && !Array.isArray(record.previous)) throw new Error('Invalid server sealing keyring');
    const active = parseKey(record.active);
    const previous = (record.previous ?? []).map(parseKey);
    if (new Set([active.id, ...previous.map(key => key.id)]).size !== previous.length + 1) {
        throw new Error('Duplicate server sealing key ID');
    }
    return { active, previous };
}

function prefixFor(id: string): Uint8Array<ArrayBuffer> {
    const idBytes = encoder.encode(id + ':');
    const prefix = new Uint8Array(marker.length + idBytes.length);
    prefix.set(marker);
    prefix.set(idBytes, marker.length);
    return prefix;
}

function sealedPayload(encrypted: Uint8Array<ArrayBuffer>): Readonly<{ id: string; ciphertext: Uint8Array<ArrayBuffer> }> | null {
    if (encrypted.length < marker.length || !marker.every((byte, index) => encrypted[index] === byte)) return null;
    const end = encrypted.indexOf(58, marker.length);
    if (end < 0) throw new Error('Malformed server sealing envelope');
    const id = decoder.decode(encrypted.subarray(marker.length, end));
    if (!/^[A-Za-z0-9._-]+$/u.test(id)) throw new Error('Malformed server sealing envelope');
    return { id, ciphertext: encrypted.subarray(end + 1) as Uint8Array<ArrayBuffer> };
}

export function readSealedKeyId(encrypted: Uint8Array<ArrayBuffer>): string | null {
    return sealedPayload(encrypted)?.id ?? null;
}

export async function initEncrypt(masterSecret = process.env.HANDY_MASTER_SECRET!, sealingKeys?: SealingKeys) {
    const raw = sealingKeys ?? (process.env.HAPPIER_SERVER_STORAGE_KEYRING
        ? JSON.parse(process.env.HAPPIER_SERVER_STORAGE_KEYRING) as unknown : undefined);
    const configured = raw === undefined ? null : parseSealingKeys(raw);
    if (configured && [configured.active, ...configured.previous].some(key => key.secret === masterSecret)) {
        throw new Error('Storage sealing key must differ from the signing secret');
    }
    const nextLegacyTree = new KeyTree(await crypto.deriveSecureKey({ key: masterSecret, usage: 'happy-server-tokens' }));
    const nextActive = configured ? {
        id: configured.active.id,
        tree: new KeyTree(await crypto.deriveSecureKey({ key: configured.active.secret, usage: 'happy-server-sealing-v2' })),
        prefix: prefixFor(configured.active.id),
    } : null;
    const nextPrevious = new Map<string, KeyTree>();
    for (const key of configured?.previous ?? []) {
        nextPrevious.set(key.id, new KeyTree(await crypto.deriveSecureKey({ key: key.secret, usage: 'happy-server-sealing-v2' })));
    }
    legacyTree = nextLegacyTree;
    activeKey = nextActive;
    previousKeys = nextPrevious;
    symmetricEnvelopeOverheadBytes = KeyTree.symmetricEnvelopeOverheadBytes + (nextActive?.prefix.length ?? 0);
}

function wrap(ciphertext: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    if (!activeKey) return ciphertext;
    const wrapped = new Uint8Array(activeKey.prefix.length + ciphertext.length);
    wrapped.set(activeKey.prefix);
    wrapped.set(ciphertext, activeKey.prefix.length);
    return wrapped;
}

function opener(encrypted: Uint8Array<ArrayBuffer>): Readonly<{ tree: KeyTree; ciphertext: Uint8Array<ArrayBuffer> }> {
    const sealed = sealedPayload(encrypted);
    if (!sealed) return { tree: legacyTree!, ciphertext: encrypted };
    const tree = sealed.id === activeKey?.id ? activeKey.tree : previousKeys.get(sealed.id);
    if (!tree) throw new Error('Server sealing key ID unavailable');
    return { tree, ciphertext: sealed.ciphertext };
}

export function encryptString(path: string[], string: string) {
    return wrap((activeKey?.tree ?? legacyTree!).symmetricEncrypt(path, string));
}

export function encryptBytes(path: string[], bytes: Uint8Array<ArrayBuffer>) {
    return wrap((activeKey?.tree ?? legacyTree!).symmetricEncrypt(path, bytes));
}

export async function* encryptBytesChunks(path: string[], chunks: AsyncIterable<Uint8Array>) {
    if (activeKey) yield activeKey.prefix;
    yield* (activeKey?.tree ?? legacyTree!).symmetricEncryptChunks(path, chunks);
}

export function decryptString(path: string[], encrypted: Uint8Array<ArrayBuffer>) {
    const { tree, ciphertext } = opener(encrypted);
    return tree.symmetricDecryptString(path, ciphertext);
}

export function decryptBytes(path: string[], encrypted: Uint8Array<ArrayBuffer>) {
    const { tree, ciphertext } = opener(encrypted);
    return tree.symmetricDecryptBuffer(path, ciphertext);
}

export function resealBytes(path: string[], encrypted: Uint8Array<ArrayBuffer>) {
    if (!activeKey) throw new Error('Server sealing keyring is not configured');
    return encryptBytes(path, new Uint8Array(decryptBytes(path, encrypted)));
}
