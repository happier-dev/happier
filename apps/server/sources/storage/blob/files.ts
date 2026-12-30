import type { ClientOptions } from 'minio';
import type { FileStorageCapability, PublicFileStorageUnavailable } from '@happier-dev/protocol/features/payload/capabilities/serverCapabilities';
import { PRIVATE_BINARY_STORAGE_UNAVAILABLE_CODE_V1, type PrivateBinaryStorageUnavailableResponseV1 } from '@happier-dev/protocol/storage/binaryBlobV1';

import { deleteLightPublicFile, ensureLightFilesDir, getLightPublicUrl, readLightPublicFile, resolveLightPublicFilesDir, writeLightPublicFile } from '@/flavors/light/files';
import { createLocalPrivateFilesBackendFromEnv, resolveLocalPrivateFilesDir } from '@/storage/privateFiles/privateFilesLocal';
import { ACCOUNT_PET_DISK_PRIVATE_FILE_PREFIX, ACCOUNT_PET_S3_PRIVATE_FILE_PREFIX, normalizePrivateFileKey } from '@/storage/privateFiles/privateFileKeys';
import { Readable } from 'node:stream';
import type { PrivateFilesBackend, PrivateFileWrite } from '@/storage/privateFiles/privateFiles';
import { log } from '@/utils/logging/log';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

import { readS3StorageOptions } from './s3StorageOptions';

export type ImageRef = {
    width: number;
    height: number;
    thumbhash: string;
    path: string;
}

export type PublicFilesBackend = {
    init(): Promise<void>;
    writePublicFile(path: string, data: Uint8Array): Promise<void>;
    readPublicFile?(path: string): Promise<Uint8Array>;
    deletePublicFile(path: string): Promise<void>;
}

let backend: PublicFilesBackend | PublicStorageUnavailableError | null = null;
let publicUrlForPath: ((path: string) => string) | undefined;
let initializePrivateBackend: (() => Promise<void>) | undefined;
let diskAccountPetFiles: PrivateFilesBackend | undefined;

class PublicStorageUnavailableError extends Error {
    readonly code = 'public_storage_unavailable';
    readonly statusCode = 503;
    readonly reason: PublicFileStorageUnavailable['reason'];
    readonly setting?: InvalidS3Setting;

    constructor(readonly availability: PublicFileStorageUnavailable) {
        super('Public file storage is unavailable');
        this.reason = availability.reason;
        if (availability.reason === 's3_configuration_invalid') this.setting = availability.setting;
    }
}

type InvalidS3Setting = Extract<PublicFileStorageUnavailable, { reason: 's3_configuration_invalid' }>['setting'];

function invalidS3Setting(setting: InvalidS3Setting): PublicStorageUnavailableError {
    return new PublicStorageUnavailableError({ status: 'unavailable', reason: 's3_configuration_invalid', setting });
}

function markPublicStorageUnavailable(error: PublicStorageUnavailableError): void {
    backend = error;
    log({ module: 'files', level: 'warn', ...error.availability }, 'Public S3 storage unavailable');
}

export class PrivateStorageUnavailableError extends Error {
    readonly code: PrivateBinaryStorageUnavailableResponseV1['error'] = PRIVATE_BINARY_STORAGE_UNAVAILABLE_CODE_V1;
    constructor(readonly reason: PrivateBinaryStorageUnavailableResponseV1['reason']) { super('Private file storage is unavailable'); }
}

type PrivateFileOperations = Omit<PrivateFilesBackend, 'init'>;
type ConfiguredPrivateFiles = PrivateFileOperations & { accountPetKeyPrefix: string };
let privateBackend: ConfiguredPrivateFiles | PrivateStorageUnavailableError = new PrivateStorageUnavailableError('backend_unavailable');

function configurePrivateBackend(candidate: ConfiguredPrivateFiles, isAvailable: () => Promise<boolean>): void {
    privateBackend = new PrivateStorageUnavailableError('backend_unavailable');
    initializePrivateBackend = async () => {
        privateBackend = await isAvailable() ? candidate : new PrivateStorageUnavailableError('backend_unavailable');
    };
}

/** Reject public grants, including wildcard actions. Never change operator-owned bucket policy. */
function hasAnonymousGrant(policy: string): boolean {
    const parsed: unknown = JSON.parse(policy);
    if (!parsed || typeof parsed !== 'object' || !('Statement' in parsed)) return true;
    const statements = Array.isArray(parsed.Statement) ? parsed.Statement : [parsed.Statement];
    return statements.some((statement: unknown) => {
        if (!statement || typeof statement !== 'object') return true;
        if (!('Effect' in statement) || statement.Effect !== 'Allow') return false;
        if (!('Principal' in statement)) return true;
        const principal = statement.Principal;
        return principal === '*' || Boolean(principal && typeof principal === 'object' && 'AWS' in principal
            && (principal.AWS === '*' || (Array.isArray(principal.AWS) && principal.AWS.includes('*'))));
    });
}

const PRIVACY_PROBE_PREFIX = '.happier-privacy-probe/';

type PrivacyProbeObjects = {
    /** Resolves to the written version id on a versioned bucket. */
    write(key: string, body: Buffer): Promise<string | undefined>;
    remove(key: string, versionId: string | undefined): Promise<void>;
};

function writtenVersionId(result: unknown): string | undefined {
    const versionId = result && typeof result === 'object' && 'versionId' in result ? result.versionId : undefined;
    return typeof versionId === 'string' && versionId !== '' ? versionId : undefined;
}

function toZeroCopyBuffer(data: Uint8Array): Buffer {
    return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

async function removePrivateObjectsWithPrefix(
    client: InstanceType<typeof import('minio').Client>, bucket: string, prefix: string,
): Promise<number> {
    const objects: Array<{ name: string; versionId: string | undefined }> = [];
    for await (const item of client.listObjects(bucket, prefix, true, { IncludeVersion: true })) {
        if (item && 'name' in item && typeof item.name === 'string') {
            objects.push({ name: item.name, versionId: writtenVersionId(item) });
        }
    }
    for (const { name, versionId } of objects) {
        if (versionId) await client.removeObject(bucket, name, { versionId });
        else await client.removeObject(bucket, name);
    }
    return objects.length;
}

const PRIVATE_OBJECT_ACL = { 'x-amz-acl': 'private' };

/**
 * A probe object an earlier start could not delete is removed at the next admission,
 * every version and delete marker of it, so a versioned bucket keeps no copy.
 */
async function removeLeftoverPrivacyProbes(client: InstanceType<typeof import('minio').Client>, bucket: string): Promise<void> {
    try {
        const count = await removePrivateObjectsWithPrefix(client, bucket, PRIVACY_PROBE_PREFIX);
        if (count > 0) log({ module: 'files', level: 'warn', leftoverPrivacyProbes: count }, 'Removed private S3 storage probe objects left by an earlier start');
    } catch (error) {
        log({ module: 'files', level: 'warn', errorClass: error instanceof Error ? error.name : 'unknown' },
            'Could not list or remove leftover private S3 storage probe objects');
    }
}

/**
 * Proves a private bucket's objects are not anonymously readable, whatever grants
 * them (policy, ACL, public-access settings, a proxy). Only a 401/403 counts as
 * private; a readable object, a redirect or a failed request refuses the bucket.
 */
async function refusesAnonymousRead(objects: PrivacyProbeObjects, objectUrl: (key: string) => string): Promise<boolean> {
    const key = `${PRIVACY_PROBE_PREFIX}${randomUUID()}`;
    let outcome: number | 'write_failed' | 'request_failed' = 'write_failed';
    let versionId: string | undefined;
    try {
        versionId = await objects.write(key, Buffer.from('happier private storage probe'));
        outcome = 'request_failed';
        const response = await fetch(objectUrl(key), { redirect: 'manual' });
        outcome = response.status;
        await response.body?.cancel();
    } catch {
        // outcome names the step that failed
    } finally {
        if (outcome !== 'write_failed') {
            try {
                await objects.remove(key, versionId);
            } catch (error) {
                log({ module: 'files', level: 'warn', errorClass: error instanceof Error ? error.name : 'unknown' },
                    'Private S3 storage probe object cleanup failed');
            }
        }
    }
    const isPrivate = outcome === 401 || outcome === 403;
    log({ module: 'files', level: isPrivate ? 'info' : 'warn', privacyProbe: outcome },
        isPrivate ? 'Private S3 bucket refused an anonymous read' : 'Private S3 storage refused: its bucket did not prove it refuses anonymous reads');
    return isPrivate;
}

export async function initFilesS3FromEnv(env: NodeJS.ProcessEnv = process.env): Promise<void> {
    const { port, useSSL, publicReadAcl } = readS3StorageOptions(env);
    const s3bucket = env.S3_BUCKET?.trim();
    const privateBucket = env.S3_PRIVATE_BUCKET?.trim();
    const s3public = env.S3_PUBLIC_URL?.trim();
    publicUrlForPath = s3public ? (path) => `${s3public}/${path}` : undefined;
    // Disk-owned Pet locators remain on the original volume when the Home selects S3.
    diskAccountPetFiles = createLocalPrivateFilesBackendFromEnv(env);
    privateBackend = new PrivateStorageUnavailableError(privateBucket ? 'backend_unavailable' : 's3_private_bucket_missing');
    initializePrivateBackend = undefined;

    const Minio = await import('minio');
    let s3client: InstanceType<typeof Minio.Client>;
    let anonymousObjectUrl: (bucket: string, key: string) => string;
    try {
        if (privateBucket && privateBucket === s3bucket) throw invalidS3Setting('S3_PRIVATE_BUCKET');
        const endPoint = requiredEnv(env, 'S3_HOST');
        if (port === null) throw invalidS3Setting('S3_PORT');
        const credentials = resolveS3Credentials(env, Minio);
        const origin = `${useSSL ? 'https' : 'http'}://${endPoint}${port === undefined ? '' : `:${port}`}`;
        anonymousObjectUrl = (bucket, key) => `${origin}/${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
        try {
            s3client = new Minio.Client({
                endPoint,
                port,
                useSSL,
                region: env.S3_REGION?.trim() || 'us-east-1',
                ...credentials,
            });
        } catch (error) {
            if (error instanceof Minio.InvalidEndpointError) throw invalidS3Setting('S3_HOST');
            throw error;
        }
    } catch (error) {
        if (!(error instanceof PublicStorageUnavailableError)) throw error;
        markPublicStorageUnavailable(error);
        return;
    }

    // Some S3 services (OVHcloud) have no bucket policies, so a public bucket cannot
    // grant anonymous reads; the operator opts in to per-object public-read ACLs.
    // Off by default: AWS buckets with ACLs disabled reject them.
    const publicObjectMetadata = publicReadAcl ? { 'x-amz-acl': 'public-read' } : undefined;
    if (!s3bucket || !s3public) {
        markPublicStorageUnavailable(invalidS3Setting(s3bucket ? 'S3_PUBLIC_URL' : 'S3_BUCKET'));
    } else backend = {
        async init() {
            try {
                if (await s3client.bucketExists(s3bucket)) return;
            } catch (error: unknown) {
                const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                if (error instanceof Minio.InvalidBucketNameError) {
                    markPublicStorageUnavailable(invalidS3Setting('S3_BUCKET'));
                    return;
                }
                const permission = code === 'AccessDenied' || code === 'InvalidAccessKeyId' || code === 'SignatureDoesNotMatch';
                markPublicStorageUnavailable(new PublicStorageUnavailableError({
                    status: 'unavailable', reason: permission ? 's3_access_denied' : 'backend_unavailable',
                }));
                return;
            }
            markPublicStorageUnavailable(new PublicStorageUnavailableError({ status: 'unavailable', reason: 's3_public_bucket_missing' }));
        },
        async writePublicFile(path: string, data: Uint8Array) {
            const body = toZeroCopyBuffer(data);
            if (publicObjectMetadata) await s3client.putObject(s3bucket, path, body, body.byteLength, publicObjectMetadata);
            else await s3client.putObject(s3bucket, path, body);
        },
        async deletePublicFile(path: string) { await s3client.removeObject(s3bucket, path); },
    };
    if (privateBucket) {
        // Every private object is written with a private ACL so none can inherit a public
        // one. Admission drops it only for a bucket that has ACLs disabled, where an
        // object cannot carry an ACL at all.
        let privateObjectMetadata: Record<string, string> | undefined = PRIVATE_OBJECT_ACL;
        const putPrivateObject = async (key: string, body: Buffer | Readable, size: number): Promise<unknown> =>
            privateObjectMetadata ? await s3client.putObject(privateBucket, key, body, size, privateObjectMetadata)
                : await s3client.putObject(privateBucket, key, body, size);
        configurePrivateBackend({
            accountPetKeyPrefix: ACCOUNT_PET_S3_PRIVATE_FILE_PREFIX,
            async writePrivateFile(key, data) {
                const objectKey = normalizePrivateFileKey(key);
                if (data instanceof Uint8Array) {
                    const body = toZeroCopyBuffer(data);
                    await putPrivateObject(objectKey, body, body.byteLength);
                    return;
                }
                const { chunks, byteLength } = data;
                let sourceFailure: { error: unknown } | undefined;
                // MinIO's multipart pipe does not forward the source's error.
                // Let it settle on EOF and refuse the candidate if staging failed.
                const input = Readable.from((async function* () {
                    try {
                        yield* chunks;
                    } catch (error) {
                        sourceFailure = { error };
                    }
                })(), { objectMode: false });
                try {
                    await putPrivateObject(objectKey, input, byteLength);
                } catch (error) {
                    if (byteLength > s3client.calculatePartSize(byteLength)) {
                        try {
                            const uploadId = await s3client.findUploadId(privateBucket, objectKey);
                            if (uploadId) await s3client.abortMultipartUpload(privateBucket, objectKey, uploadId);
                        } catch (cleanupError) {
                            log({ module: 'files', level: 'warn',
                                errorClass: cleanupError instanceof Error ? cleanupError.name : 'unknown' },
                            'Incomplete private S3 multipart upload cleanup failed');
                        }
                    }
                    throw sourceFailure ? sourceFailure.error : error;
                } finally {
                    input.destroy();
                }
                if (sourceFailure) throw sourceFailure.error;
            },
            async readPrivateFile(key) {
                const stream = await s3client.getObject(privateBucket, normalizePrivateFileKey(key));
                const chunks: Buffer[] = [];
                for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                if (chunks.length === 0) return new Uint8Array(0);
                const combined = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
                return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
            },
            async deletePrivateFile(key) {
                await s3client.removeObject(privateBucket, normalizePrivateFileKey(key));
            },
            async deletePrivateFileTree(key) {
                await removePrivateObjectsWithPrefix(s3client, privateBucket, `${normalizePrivateFileKey(key)}/`);
            },
        }, async () => {
            try {
                if (!await s3client.bucketExists(privateBucket)) return false;
                if (hasAnonymousGrant(await s3client.getBucketPolicy(privateBucket))) return false;
            } catch (error: unknown) {
                // Only an explicit "no bucket policy" answer proves there is no anonymous
                // policy grant. A service that cannot report its policy (NotImplemented,
                // e.g. OVHcloud) may still expose objects through ACLs, so it is refused.
                const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                if (code !== 'NoSuchBucketPolicy') return false;
            }
            await removeLeftoverPrivacyProbes(s3client, privateBucket);
            privateObjectMetadata = PRIVATE_OBJECT_ACL;
            return await refusesAnonymousRead({
                async write(key, body) {
                    try {
                        return writtenVersionId(await putPrivateObject(key, body, body.byteLength));
                    } catch (error) {
                        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                        if (code !== 'AccessControlListNotSupported') throw error;
                        privateObjectMetadata = undefined;
                        return writtenVersionId(await putPrivateObject(key, body, body.byteLength));
                    }
                },
                remove: (key, versionId) => versionId ? s3client.removeObject(privateBucket, key, { versionId })
                    : s3client.removeObject(privateBucket, key),
            }, key => anonymousObjectUrl(privateBucket, key));
        });
    }
}

// Static keys win whenever either is set, so existing deployments keep their
// behavior. Without them, AWS web identity (EKS IRSA or any other projected
// token file) supplies credentials: MinIO's IamAwsProvider exchanges the token
// for temporary STS credentials and fetches new ones shortly before they
// expire. The provider reads AWS_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE,
// AWS_ROLE_SESSION_NAME and AWS_REGION from process.env itself, and uses the
// global STS endpoint when AWS_REGION is unset.
function resolveS3Credentials(
    env: NodeJS.ProcessEnv,
    Minio: typeof import('minio'),
): Pick<ClientOptions, 'accessKey' | 'secretKey' | 'credentialsProvider'> {
    const hasStaticKey = Boolean(env.S3_ACCESS_KEY?.trim() || env.S3_SECRET_KEY?.trim());
    const hasWebIdentity = Boolean(env.AWS_ROLE_ARN?.trim() && env.AWS_WEB_IDENTITY_TOKEN_FILE?.trim());
    if (!hasStaticKey && hasWebIdentity) {
        return { credentialsProvider: new Minio.IamAwsProvider({}) };
    }
    return {
        accessKey: requiredEnv(env, 'S3_ACCESS_KEY'),
        secretKey: requiredEnv(env, 'S3_SECRET_KEY'),
    };
}

export function initFilesLocalFromEnv(env: NodeJS.ProcessEnv = process.env): void {
    const localPrivate = createLocalPrivateFilesBackendFromEnv(env);
    diskAccountPetFiles = undefined;
    publicUrlForPath = (path) => getLightPublicUrl(env, path);
    configurePrivateBackend({ ...localPrivate, accountPetKeyPrefix: ACCOUNT_PET_DISK_PRIVATE_FILE_PREFIX }, async () => {
        try {
            await localPrivate.init();
            const publicRoot = await realpath(resolveLightPublicFilesDir(env));
            const privateRoot = await realpath(resolveLocalPrivateFilesDir(env));
            const contains = (parent: string, child: string) => {
                const path = relative(parent, child);
                return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
            };
            return !contains(publicRoot, privateRoot) && !contains(privateRoot, publicRoot);
        } catch { return false; }
    });
    backend = {
        async init() {
            await ensureLightFilesDir(env);
        },
        async writePublicFile(path: string, data: Uint8Array) {
            await writeLightPublicFile(env, path, data);
        },
        async readPublicFile(path: string) {
            return await readLightPublicFile(env, path);
        },
        async deletePublicFile(path: string) { await deleteLightPublicFile(env, path); },
    };
}

export function hasPublicFileRead(): boolean {
    return Boolean(backend && !(backend instanceof PublicStorageUnavailableError) && backend.readPublicFile);
}

export async function loadFiles(): Promise<void> {
    if (!backend) {
        throw new Error('Files backend not initialized');
    }
    if (!(backend instanceof PublicStorageUnavailableError)) await backend.init();
    await initializePrivateBackend?.();
}

export function readFileStorageAvailability(): FileStorageCapability | undefined {
    if (!backend) return undefined;
    return {
        public: backend instanceof PublicStorageUnavailableError ? backend.availability : { status: 'available' },
        private: privateBackend instanceof PrivateStorageUnavailableError
            ? { status: 'unavailable', reason: privateBackend.reason } : { status: 'available' },
    };
}

export function getPublicUrl(path: string): string | null {
    return publicUrlForPath?.(path) ?? null;
}

export function projectPublicImageRef(image: ImageRef | null | undefined): (ImageRef & { url: string }) | null {
    if (!image) return null;
    const { path, width, height, thumbhash } = image;
    const url = getPublicUrl(path);
    return url === null ? null : { path, width, height, thumbhash, url };
}

function requirePublicFilesBackend(): PublicFilesBackend {
    if (!backend) throw new Error('Files backend not initialized');
    if (backend instanceof PublicStorageUnavailableError) throw backend;
    return backend;
}

export async function writePublicFile(path: string, data: Uint8Array): Promise<void> {
    await requirePublicFilesBackend().writePublicFile(path, data);
}

export async function readPublicFile(path: string): Promise<Uint8Array> {
    const files = requirePublicFilesBackend();
    if (!files.readPublicFile) {
        throw new Error('Public file read is not supported');
    }
    return await files.readPublicFile(path);
}
export async function deletePublicFile(path: string): Promise<void> {
    await requirePublicFilesBackend().deletePublicFile(path);
}

let privateBackendRecheck: Promise<void> | undefined;

/** A file store that was full or not up at the last check is checked again by the next request that needs it. */
async function requirePrivateFilesBackend(): Promise<ConfiguredPrivateFiles> {
    if (privateBackend instanceof PrivateStorageUnavailableError) {
        await (privateBackendRecheck ??= initializePrivateBackend?.().finally(() => { privateBackendRecheck = undefined; }));
    }
    if (privateBackend instanceof PrivateStorageUnavailableError) throw privateBackend;
    return privateBackend;
}

export async function assertPrivateStorageAvailable(): Promise<void> {
    await requirePrivateFilesBackend();
}

export async function writePrivateFile(key: string, data: PrivateFileWrite): Promise<void> {
    try {
        await (await requirePrivateFilesBackend()).writePrivateFile(key, data);
    } catch (error: unknown) {
        if (error && typeof error === 'object' && 'code' in error
            && (error.code === 'XMinioStorageFull' || error.code === 'ENOSPC')) {
            throw new PrivateStorageUnavailableError('backend_unavailable');
        }
        throw error;
    }
}

export async function readPrivateFile(key: string): Promise<Uint8Array> {
    return await (await requirePrivateFilesBackend()).readPrivateFile(key);
}

export async function deletePrivateFile(key: string): Promise<void> {
    await deleteFromPrivateBackend(await requirePrivateFilesBackend(), key);
}

export async function deletePrivateFileTree(key: string): Promise<void> {
    const files = await requirePrivateFilesBackend();
    if (!files.deletePrivateFileTree) throw new PrivateStorageUnavailableError('backend_unavailable');
    await files.deletePrivateFileTree(key);
}

async function deleteFromPrivateBackend(files: PrivateFileOperations, key: string): Promise<void> {
    if (!files.deletePrivateFile) throw new PrivateStorageUnavailableError('backend_unavailable');
    await files.deletePrivateFile(key);
}

async function accountPetBackendForExistingLocator(key: string): Promise<PrivateFileOperations> {
    return diskAccountPetFiles && key.startsWith(ACCOUNT_PET_DISK_PRIVATE_FILE_PREFIX)
        ? diskAccountPetFiles : await requirePrivateFilesBackend();
}

export async function createAccountPetPrivateFileKey(path: string): Promise<string> {
    return `${(await requirePrivateFilesBackend()).accountPetKeyPrefix}${path}`;
}

export const accountPetPrivateFiles = {
    init: loadFiles,
    writePrivateFile,
    readPrivateFile: async (key: string) => (await accountPetBackendForExistingLocator(key)).readPrivateFile(key),
    deletePrivateFile: async (key: string) => deleteFromPrivateBackend(await accountPetBackendForExistingLocator(key), key),
} satisfies PrivateFilesBackend;

function requiredEnv(env: NodeJS.ProcessEnv, key: InvalidS3Setting): string {
    const v = env[key]?.trim();
    if (!v) {
        throw invalidS3Setting(key);
    }
    return v;
}
