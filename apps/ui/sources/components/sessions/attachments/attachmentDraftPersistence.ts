import { Platform } from 'react-native';
import { z } from 'zod/mini';
import { encodeBase64, decodeBase64 } from '@/encryption/base64';
import { resolveDeviceLocalSettingsSecretsKey } from '@/auth/storage/deviceLocalSecretKey';
import { encryptSecretString, decryptSecretString, EncryptedStringSchema } from '@/sync/encryption/secretSettings';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { listBrowserRecords, readBrowserRecord, readBrowserRecords, updateBrowserRecords } from '@/sync/domains/state/browserRecordStorage';
import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { AttachmentsUploadFileSource, AttachmentUploadSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';
import type { AttachmentDraft } from './attachmentDraftModel';
import { t } from '@/text';

const metadata = { name: z.string(), mimeType: z.optional(z.nullable(z.string())) };
const fileSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('memory'), ...metadata, base64: z.string(), pastedTextNumber: z.optional(z.number()) }),
    z.object({ kind: z.literal('capture'), ...metadata, captureRef: z.string(), content: z.enum(['prepared', 'source']) }),
    z.object({ kind: z.literal('native'), ...metadata, uri: z.string() }),
]);
const sourceSchema = z.union([fileSchema, z.object({ kind: z.literal('folder'), name: z.string(),
    entries: z.array(z.object({ relativePath: z.string(), source: fileSchema })), directories: z.optional(z.array(z.string())) })]);
// The single-envelope writer ran on dev devices before per-source storage landed.
const recordSchema = z.discriminatedUnion('v', [
    z.object({ v: z.literal(1), key: z.string(), drafts: z.array(z.object({ id: z.string(), source: sourceSchema })) }),
    z.object({ v: z.literal(2), key: z.string(), drafts: z.array(z.object({ id: z.string(), inline: z.optional(z.literal(true)) })) }),
]);
const sourceRecordSchema = z.object({ key: z.string(), id: z.string(), source: sourceSchema, sourceRevision: z.optional(z.string()) });
type SavedFile = z.infer<typeof fileSchema>;
type SavedSource = z.infer<typeof sourceSchema>;

// Upload progress and retries do not re-read or re-encode immutable source bytes.
const savedFiles = new WeakMap<AttachmentsUploadFileSource, Promise<SavedFile>>();
const savedSources = new WeakMap<AttachmentUploadSource, SavedSource>();
// The memory owner serializes writes per draft. Retain identities, never whole-record ciphertext.
type PersistedSource = Pick<AttachmentDraft, 'source' | 'inline'>;
const persistedSources = new Map<string, Map<string, PersistedSource>>();
function saveFile(source: AttachmentsUploadFileSource): Promise<SavedFile> {
    const existing = savedFiles.get(source);
    if (existing) return existing;
    const preparation = (async (): Promise<SavedFile> => {
        const name = source.kind === 'web' ? source.file.name : source.name;
        const mimeType = source.kind === 'web' ? source.file.type : source.mimeType;
        if (source.kind === 'native') return { kind: 'native', uri: source.uri, name, mimeType };
        if (source.kind === 'memory' && source.savedFile) return { ...source.savedFile, name, mimeType };
        const bytes = source.kind === 'memory' ? source.bytes : new Uint8Array(await source.file.arrayBuffer());
        return { kind: 'memory', name, mimeType, base64: encodeBase64(bytes),
            ...(source.pastedTextNumber === undefined ? {} : { pastedTextNumber: source.pastedTextNumber }) };
    })();
    savedFiles.set(source, preparation);
    return preparation;
}
async function saveSource(source: AttachmentUploadSource): Promise<SavedSource> {
    const saved = savedSources.get(source);
    if (saved) return saved;
    return source.kind === 'folder' ? { kind: 'folder', name: source.name,
        entries: await Promise.all(source.entries.map(async entry => ({ ...entry, source: await saveFile(entry.source) }))),
        ...(source.directories ? { directories: [...source.directories] } : {}) } : saveFile(source);
}

async function restoreFile(source: SavedFile): Promise<AttachmentsUploadFileSource> {
    if (source.kind === 'native') {
        const { resolveLocalUploadSourceSizeBytes } = await import('@/sync/runtime/files/localUploadSourceReader');
        const sizeBytes = await resolveLocalUploadSourceSizeBytes(source);
        if (sizeBytes === null) throw new Error('Attachment native source is unavailable');
        return { kind: 'native', uri: source.uri, name: source.name, mimeType: source.mimeType, sizeBytes };
    }
    let bytes: Uint8Array;
    if (source.kind === 'memory') bytes = decodeBase64(source.base64);
    else {
        const native = await import('@/desktop/capture/nativeCapture');
        bytes = await (source.content === 'prepared' ? native.readPreparedCapturePng(source.captureRef) : native.readCaptureSource(source.captureRef));
    }
    const previewBase64 = source.mimeType?.startsWith('image/')
        ? (source.kind === 'memory' ? source.base64 : encodeBase64(bytes))
        : null;
    return { kind: 'memory', name: source.name, mimeType: source.mimeType, bytes,
        ...(source.kind === 'memory' && source.pastedTextNumber !== undefined ? { pastedTextNumber: source.pastedTextNumber } : {}),
        ...(source.kind === 'memory' ? {} : { savedFile: { kind: 'capture', captureRef: source.captureRef, content: source.content } }),
        ...(previewBase64 !== null ? { previewUri: `data:${source.mimeType};base64,${previewBase64}` } : {}) };
}
async function restoreSource(source: SavedSource): Promise<AttachmentUploadSource> {
    return source.kind === 'folder' ? { kind: 'folder', name: source.name, mimeType: 'inode/directory',
        entries: await Promise.all(source.entries.map(async entry => ({ ...entry, source: await restoreFile(entry.source) }))),
        ...(source.directories ? { directories: source.directories } : {}) } : restoreFile(source);
}

function recordKey(key: string, scope: ServerAccountScope): string {
    return `${serverAccountScopedStorageKey('composer-attachment-sources-v1', scope)}:${key}`;
}
function sourcePrefix(storageKey: string): string {
    return `${storageKey}:source:`;
}
function sourceKey(storageKey: string, id: string): string {
    return `${sourcePrefix(storageKey)}${encodeURIComponent(id)}`;
}

/** Close the in-memory write index. The next open rebuilds it from the durable record. */
export function releaseAttachmentDraftRecordProjection(key: string, scope: ServerAccountScope): void {
    persistedSources.delete(recordKey(key, scope));
}

function readRecord(key: string): Promise<string | undefined> {
    return Platform.OS === 'web' ? readBrowserRecord(key) : Promise.resolve(getPersistenceStorage().getString(key));
}
async function deleteDraftRecords(storageKey: string): Promise<void> {
    const prefix = sourcePrefix(storageKey);
    if (Platform.OS === 'web') {
        await updateBrowserRecords([], () => ({
            deletePrefix: prefix,
            values: new Map([[storageKey, undefined]]),
            result: undefined,
        }));
        return;
    }
    const storage = getPersistenceStorage();
    storage.delete(storageKey);
    for (const key of storage.getAllKeys()) {
        if (key.startsWith(prefix)) storage.delete(key);
    }
}
async function deleteStaleSourceRecords(
    storageKey: string,
    nextIds: ReadonlySet<string>,
    warmPreviousIds: ReadonlySet<string> | null,
): Promise<void> {
    const prefix = sourcePrefix(storageKey);
    const keepKeys = new Set([...nextIds].map(id => sourceKey(storageKey, id)));
    if (Platform.OS === 'web') {
        const staleKeys = warmPreviousIds !== null
            ? [...warmPreviousIds].filter(id => !nextIds.has(id)).map(id => sourceKey(storageKey, id))
            : [...(await listBrowserRecords(prefix)).keys()].filter(key => !keepKeys.has(key));
        if (staleKeys.length === 0) return;
        await updateBrowserRecords([], () => ({
            values: new Map(staleKeys.map(key => [key, undefined] as const)),
            result: undefined,
        }));
        return;
    }
    const storage = getPersistenceStorage();
    const candidateKeys = warmPreviousIds !== null
        ? [...warmPreviousIds].filter(id => !nextIds.has(id)).map(id => sourceKey(storageKey, id))
        : storage.getAllKeys().filter(key => key.startsWith(prefix) && !keepKeys.has(key));
    for (const key of candidateKeys) storage.delete(key);
}
function openRecord(raw: string, secret: Uint8Array): unknown {
    const opened = decryptSecretString(EncryptedStringSchema.parse(JSON.parse(raw)), secret);
    if (opened === null) throw new Error('Attachment recovery record could not be opened');
    return JSON.parse(opened);
}
export async function readAttachmentDraftRecord(key: string, scope: ServerAccountScope): Promise<readonly AttachmentDraft[]> {
    const storageKey = recordKey(key, scope);
    const raw = await readRecord(storageKey);
    if (!raw) return [];
    const secret = await resolveDeviceLocalSettingsSecretsKey(scope);
    if (!secret) throw new Error('Attachment recovery key is unavailable');
    const record = recordSchema.parse(openRecord(raw, secret));
    if (record.key !== key) throw new Error('Attachment recovery record belongs to another draft');
    let drafts: readonly { id: string; source: SavedSource; sourceRevision?: string; inline?: true }[];
    if (record.v === 1) {
        drafts = record.drafts;
    } else if (Platform.OS === 'web') {
        const keys = record.drafts.map(({ id }) => sourceKey(storageKey, id));
        const rawByKey = keys.length > 0 ? await readBrowserRecords(keys) : new Map<string, string>();
        drafts = record.drafts.map(({ id, inline }, index) => {
            const rawSource = rawByKey.get(keys[index]!);
            if (!rawSource) throw new Error('Attachment recovery source record is missing');
            const saved = sourceRecordSchema.parse(openRecord(rawSource, secret));
            if (saved.key !== key || saved.id !== id) throw new Error('Attachment recovery source belongs to another draft');
            return { ...saved, inline };
        });
    } else {
        const storage = getPersistenceStorage();
        drafts = record.drafts.map(({ id, inline }) => {
            const rawSource = storage.getString(sourceKey(storageKey, id));
            if (!rawSource) throw new Error('Attachment recovery source record is missing');
            const saved = sourceRecordSchema.parse(openRecord(rawSource, secret));
            if (saved.key !== key || saved.id !== id) throw new Error('Attachment recovery source belongs to another draft');
            return { ...saved, inline };
        });
    }
    const restored = await Promise.all(drafts.map(async draft => {
        try {
            const source = await restoreSource(draft.source);
            savedSources.set(source, draft.source);
            return { id: draft.id, source, ...(draft.inline ? { inline: draft.inline } : {}), ...(draft.sourceRevision ? { sourceRevision: draft.sourceRevision } : {}), status: 'pending' as const };
        }
        catch {
            // Keep the occurrence visible and unsendable; never reinterpret a missing file as an empty image.
            const source: AttachmentUploadSource = draft.source.kind === 'folder'
                ? { kind: 'folder', name: draft.source.name, mimeType: 'inode/directory', entries: [] }
                : { kind: 'memory', name: draft.source.name, mimeType: draft.source.mimeType, bytes: new Uint8Array(),
                    ...(draft.source.kind === 'memory' ? { pastedTextNumber: draft.source.pastedTextNumber } : {}),
                    ...(draft.source.kind === 'capture' ? { savedFile: { kind: 'capture', captureRef: draft.source.captureRef, content: draft.source.content } } : {}),
                    ...(draft.source.kind === 'native' ? { savedFile: { kind: 'native', uri: draft.source.uri } } : {}) };
            savedSources.set(source, draft.source);
            return { id: draft.id, source, ...(draft.inline ? { inline: draft.inline } : {}), ...(draft.sourceRevision ? { sourceRevision: draft.sourceRevision } : {}), status: 'error' as const, errorCode: 'attachment_source_missing',
                error: t('attachments.alerts.sourceMissingBody') };
        }
    }));
    persistedSources.set(storageKey, record.v === 2 ? new Map(restored.map(draft => [draft.id, { source: draft.source, inline: draft.inline }])) : new Map());
    return restored;
}
export async function writeAttachmentDraftRecord(key: string, scope: ServerAccountScope, drafts: readonly AttachmentDraft[]): Promise<void> {
    const storageKey = recordKey(key, scope);
    const hasWarmProjection = persistedSources.has(storageKey);
    const previous = persistedSources.get(storageKey) ?? new Map<string, PersistedSource>();
    if (drafts.length === 0) {
        // Native removal can lose the manifest before a source deletion fails.
        persistedSources.delete(storageKey);
        await deleteDraftRecords(storageKey);
        return;
    }
    // Queued writes can reach the same final draft after an earlier write finishes.
    // Source identity and order already describe the durable manifest in that case.
    if (previous.size === drafts.length) {
        const saved = previous.entries();
        if (drafts.every(({ id, source, inline }) => {
            const entry = saved.next().value;
            return entry?.[0] === id && entry[1].source === source && entry[1].inline === inline;
        })) return;
    }
    const secret = await resolveDeviceLocalSettingsSecretsKey(scope);
    if (!secret) throw new Error('Attachment recovery key is unavailable');
    const next = new Map(drafts.map(draft => [draft.id, { source: draft.source, inline: draft.inline }]));
    const sealedSources = (await Promise.all(drafts.map(async draft => {
        if (previous.get(draft.id)?.source === draft.source) return null;
        const source = await saveSource(draft.source);
        return [
            sourceKey(storageKey, draft.id),
            JSON.stringify(encryptSecretString(JSON.stringify({ key, id: draft.id, source, sourceRevision: draft.sourceRevision }), secret)),
        ] as const;
    }))).filter((entry): entry is readonly [string, string] => entry !== null);
    const record = { v: 2, key, drafts: drafts.map(({ id, inline }) => ({ id, inline })) };
    const sealed = JSON.stringify(encryptSecretString(JSON.stringify(record), secret));
    if (Platform.OS === 'web') {
        const prefix = sourcePrefix(storageKey);
        const keepKeys = new Set([...next.keys()].map(id => sourceKey(storageKey, id)));
        const staleKeys = hasWarmProjection
            ? [...previous.keys()].filter(id => !next.has(id)).map(id => sourceKey(storageKey, id))
            : [...(await listBrowserRecords(prefix)).keys()].filter(existingKey => !keepKeys.has(existingKey));
        const values = new Map<string, string | undefined>();
        for (const [entryKey, entryValue] of sealedSources) values.set(entryKey, entryValue);
        values.set(storageKey, sealed);
        for (const staleKey of staleKeys) values.set(staleKey, undefined);
        await updateBrowserRecords([], () => ({ values, result: undefined }));
        persistedSources.set(storageKey, next);
        return;
    }
    const storage = getPersistenceStorage();
    for (const [entryKey, entryValue] of sealedSources) storage.set(entryKey, entryValue);
    storage.set(storageKey, sealed);
    persistedSources.set(storageKey, next);
    await deleteStaleSourceRecords(storageKey, new Set(next.keys()), hasWarmProjection ? new Set(previous.keys()) : null);
}
