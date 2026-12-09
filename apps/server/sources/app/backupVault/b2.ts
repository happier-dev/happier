import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { formatBackupVaultStoragePrefix } from '@happier-dev/protocol/auth/accountIdForStorageKey';

const B2ConfigSchema = z.strictObject({
    v: z.literal(1),
    endpoint: z.url(),
    region: z.string().check(z.minLength(1)),
    bucket: z.string().check(z.minLength(1)),
    bucketId: z.string().check(z.minLength(1)),
    applicationKeyId: z.string().check(z.minLength(1)),
    applicationKey: z.string().check(z.minLength(1)),
});

export type BackupVaultB2Config = z.infer<typeof B2ConfigSchema>;

// B2 SDK's standard HTTP request budget. These calls list and delete metadata and never copy files.
const b2RequestTimeoutMs = 128_000;

/** A missing or malformed operator setup cannot grant a vault destination. */
export function readBackupVaultB2Config(env: NodeJS.ProcessEnv): BackupVaultB2Config | null {
    const raw = env.HAPPIER_BACKUP_VAULT__B2;
    if (!raw) return null;
    try {
        const parsed = B2ConfigSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) return null;
        const url = new URL(parsed.data.endpoint);
        if (url.protocol !== 'https:' || !url.hostname.endsWith('.backblazeb2.com')
            || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null;
        return { ...parsed.data, endpoint: url.origin };
    } catch { return null; }
}

const AuthorizeSchema = z.object({
    accountId: z.string(), authorizationToken: z.string(),
    apiInfo: z.object({ storageApi: z.object({ apiUrl: z.url() }) }),
});
const FileVersionsSchema = z.object({
    files: z.array(z.object({ fileName: z.string(), fileId: z.string(), action: z.string(), contentLength: z.number() })),
    nextFileName: z.optional(z.nullable(z.string())), nextFileId: z.optional(z.nullable(z.string())),
});
const CreatedKeySchema = z.object({
    applicationKeyId: z.string(), applicationKey: z.string(),
    namePrefix: z.string(), bucketIds: z.array(z.string()), expirationTimestamp: z.number(),
    capabilities: z.array(z.string()),
    options: z.optional(z.array(z.string())),
});
const KeysSchema = z.object({
    keys: z.array(z.object({ applicationKeyId: z.string(), keyName: z.string(), namePrefix: z.nullable(z.string()),
        bucketIds: z.nullable(z.array(z.string())), capabilities: z.array(z.string()) })),
    nextApplicationKeyId: z.optional(z.nullable(z.string())),
});

export function backupVaultPrefix(accountId: string, generation?: string): string {
    return `${formatBackupVaultStoragePrefix(accountId, generation)}/`;
}

/** B2 Native API v4 boundary; it never handles the restic repository password. */
export async function openBackupVaultB2(config: BackupVaultB2Config, fetchImpl: typeof fetch = fetch, signal?: AbortSignal) {
    const request = async (url: string, init: RequestInit, errorCode: string): Promise<unknown> => {
        signal?.throwIfAborted();
        const deadline = AbortSignal.timeout(b2RequestTimeoutMs);
        const response = await fetchImpl(url, {
            ...init,
            signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        });
        if (!response.ok) throw new Error(errorCode);
        return response.json();
    };
    const auth = AuthorizeSchema.parse(await request('https://api.backblazeb2.com/b2api/v4/b2_authorize_account', {
        headers: { authorization: `Basic ${Buffer.from(`${config.applicationKeyId}:${config.applicationKey}`).toString('base64')}` },
    }, 'backup_vault_b2_authorization_failed'));
    const apiUrl = new URL(auth.apiInfo.storageApi.apiUrl);
    if (apiUrl.protocol !== 'https:' || !apiUrl.hostname.endsWith('.backblazeb2.com') || apiUrl.pathname !== '/') {
        throw new Error('backup_vault_b2_api_url_invalid');
    }
    const call = (method: string, body: Record<string, unknown>) =>
        request(new URL(`/b2api/v4/${method}`, apiUrl).href, {
            method: 'POST', headers: { authorization: auth.authorizationToken, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }, `backup_vault_b2_${method}_failed`);
    const listVersions = async (prefix: string, startFileName: string | null, startFileId: string | null) =>
        FileVersionsSchema.parse(await call('b2_list_file_versions', {
            bucketId: config.bucketId, prefix,
            ...(startFileName ? { startFileName, startFileId } : {}),
        }));
    const listScopedKeyIds = async (prefix: string, writeOnly = false): Promise<string[]> => {
        const expectedKeyName = `happier-vault-${prefix.split('/')[1]}-`;
        let nextKeyId: string | null = null;
        const keyIds: string[] = [];
        do {
            const page = KeysSchema.parse(await call('b2_list_keys', {
                accountId: auth.accountId,
                ...(nextKeyId ? { startApplicationKeyId: nextKeyId } : {}),
            }));
            for (const key of page.keys) {
                if (key.keyName.startsWith(expectedKeyName) && key.namePrefix === prefix
                    && (!writeOnly || key.capabilities.includes('writeFiles'))
                    && key.bucketIds?.length === 1 && key.bucketIds[0] === config.bucketId) keyIds.push(key.applicationKeyId);
            }
            nextKeyId = page.nextApplicationKeyId ?? null;
        } while (nextKeyId !== null);
        return keyIds;
    };
    const revokeKeys = async (keyIds: readonly string[]): Promise<void> => {
        for (const applicationKeyId of keyIds) await call('b2_delete_key', { applicationKeyId });
    };
    return {
        async revokeScopedKeys(prefix: string, writeOnly = false) {
            await revokeKeys(await listScopedKeyIds(prefix, writeOnly));
        },
        async revokeKey(applicationKeyId: string): Promise<void> {
            await call('b2_delete_key', { applicationKeyId });
        },
        async readStorage(prefix: string, discoverRepository: boolean) {
            let total = 0;
            let repositoryPrefix: string | null = null;
            let lastConfig: string | null = null;
            let startFileName: string | null = null;
            let startFileId: string | null = null;
            do {
                const page = await listVersions(prefix, startFileName, startFileId);
                for (const file of page.files) {
                    if (!file.fileName.startsWith(prefix)) throw new Error('backup_vault_b2_prefix_mismatch');
                    if (!Number.isSafeInteger(file.contentLength) || file.contentLength < 0) {
                        throw new Error('backup_vault_b2_usage_invalid');
                    }
                    if (file.action === 'upload') total += file.contentLength;
                    if (discoverRepository && repositoryPrefix === null && file.fileName !== lastConfig) {
                        const relative = file.fileName.slice(prefix.length);
                        if (relative === 'config' || relative.endsWith('/config')) {
                            // B2 orders versions newest first for each name. A hide
                            // marker means the older config is no longer readable.
                            lastConfig = file.fileName;
                            if (file.action === 'upload') repositoryPrefix = relative === 'config' ? '' : relative.slice(0, -'/config'.length);
                        }
                    }
                }
                startFileName = page.nextFileName ?? null;
                startFileId = page.nextFileId ?? null;
                if (startFileName !== null && startFileId === null) throw new Error('backup_vault_b2_cursor_invalid');
            } while (startFileName !== null);
            if (!Number.isSafeInteger(total)) throw new Error('backup_vault_b2_usage_invalid');
            return { usageBytes: total, repositoryPrefix };
        },
        async createScopedKey(prefix: string, access: 'read' | 'write') {
            const capabilities = access === 'read'
                ? ['listAllBucketNames', 'listFiles', 'readFiles']
                : ['listAllBucketNames', 'listFiles', 'readFiles', 'writeFiles', 'deleteFiles'];
            const key = CreatedKeySchema.parse(await call('b2_create_key', {
                accountId: auth.accountId, bucketIds: [config.bucketId], namePrefix: prefix,
                keyName: `happier-vault-${prefix.split('/')[1]}-${randomUUID().replaceAll('-', '')}`,
                capabilities,
                validDurationInSeconds: 3600,
            }));
            if (key.namePrefix !== prefix || key.bucketIds.length !== 1 || key.bucketIds[0] !== config.bucketId
                || key.expirationTimestamp <= Date.now() || key.expirationTimestamp > Date.now() + 3_600_000
                || key.capabilities.length !== capabilities.length
                || !capabilities.every(capability => key.capabilities.includes(capability))) {
                await call('b2_delete_key', { applicationKeyId: key.applicationKeyId });
                throw new Error('backup_vault_b2_key_scope_invalid');
            }
            return { accessKeyId: key.applicationKeyId, secretAccessKey: key.applicationKey,
                expiresAt: new Date(key.expirationTimestamp).toISOString() };
        },
        async erasePrefix(prefix: string, admission?: Readonly<{
            beforeRevoke: () => Promise<boolean>;
            beforeDelete: () => Promise<boolean>;
        }>): Promise<boolean> {
            const keys = await listScopedKeyIds(prefix);
            if (keys.length && admission && !await admission.beforeRevoke()) return false;
            await revokeKeys(keys);
            // Restart from the beginning after each page of removals. A cursor over
            // deleted versions could skip another version of the same restic object.
            let firstPage = true;
            for (;;) {
                const page = await listVersions(prefix, null, null);
                if (page.files.length === 0) return true;
                for (const file of page.files) {
                    if (!file.fileName.startsWith(prefix)) throw new Error('backup_vault_b2_prefix_mismatch');
                    if (firstPage && admission && !await admission.beforeDelete()) return false;
                    firstPage = false;
                    await call('b2_delete_file_version', { fileName: file.fileName, fileId: file.fileId });
                }
            }
        },
    };
}
