import { transform } from 'esbuild';
import {
    DeploymentPagePreparationError, deploymentPageFileContentType, deploymentPageFileName,
    mapDeploymentPageRevisionAssets, prepareDeploymentPageFiles, type DeploymentPageDraftFileV1,
} from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import type { DeploymentVersionSaveInputV1Schema, DeploymentVersionServingV1 } from '@happier-dev/protocol';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { z } from 'zod';
import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import {
    deletePrivateFileTree, PrivateStorageUnavailableError, readPrivateFile, writePrivateFile,
} from '@/storage/blob/files';
import { db } from '@/storage/db';
import { afterTx, type Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import { DeploymentPageEditRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import { deploymentPagePublisherFileUrl } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { deploymentFailure } from './deploymentAdmission';

type PageFile = { filename: string; bytes: Buffer };

export async function prepareDeploymentPagePublication(
    input: z.infer<typeof DeploymentVersionSaveInputV1Schema>,
    serving: DeploymentVersionServingV1,
) {
    const versions = serving.versions.filter(version => version.value.kind === 'page');
    if (!versions.length && !input.pageFiles?.length) return { files: [] as PageFile[], retained: [] as string[] };
    const homeUrl = resolveConfiguredPublicServerUrl(process.env);
    if (!homeUrl) return deploymentFailure('deployment_invalid');
    const scope = { homeUrl, environmentId: input.environmentId };
    const submitted = new Map((input.pageFiles ?? []).map(page => [page.versionId, page.draft]));
    if (submitted.size !== (input.pageFiles?.length ?? 0)) return deploymentFailure('deployment_invalid');
    const files = new Map<string, PageFile>();
    const priorRevisions = new Set<string>();
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    try {
        for (const version of versions) {
            if (version.value.kind !== 'page') continue;
            const filename = deploymentPageFileName(version.value.address, scope);
            if (!filename || deploymentPageFileContentType(filename) !== 'application/json') {
                return deploymentFailure('deployment_invalid');
            }
            const draft = submitted.get(version.id);
            if (!draft) {
                priorRevisions.add(filename);
                continue;
            }
            submitted.delete(version.id);
            const prepared = prepareDeploymentPageFiles({ ...scope, draft });
            if (prepared.address !== version.value.address) return deploymentFailure('deployment_invalid');
            for (const file of prepared.files) {
                const name = deploymentPageFileName(file.address, scope);
                if (!name) return deploymentFailure('deployment_invalid');
                if (files.has(name)) continue;
                const bytes = Buffer.from(decodeBase64(file.bytesBase64));
                if (file.contentType === 'text/javascript') {
                    // Parse as a module without executing or serving transformed code.
                    await transform(utf8.decode(bytes), { loader: 'js', format: 'esm', sourcefile: 'revision.mjs', sourcemap: false });
                }
                files.set(name, { filename: name, bytes });
            }
        }
    } catch (error) {
        if (error instanceof Error && Array.isArray(Reflect.get(error, 'errors'))) return deploymentFailure('deployment_invalid');
        if (error instanceof TypeError || error instanceof DeploymentPagePreparationError) {
            return deploymentFailure('deployment_invalid');
        }
        throw error;
    }
    if (submitted.size) return deploymentFailure('deployment_invalid');
    const retained = [...priorRevisions].filter(filename => !files.has(filename));
    return { files: [...files.values()], retained };
}

function fileTree(environmentId: string): string {
    return `deployment-pages/${Buffer.from(environmentId).toString('base64url')}`;
}

export class DeploymentPageFileWriteError extends Error {}

async function readPageFile(environmentId: string, filename: string): Promise<Uint8Array | undefined> {
    try {
        return await readPrivateFile(`${fileTree(environmentId)}/${filename}`);
    } catch (error) {
        if (error instanceof PrivateStorageUnavailableError) throw error;
        if (error && typeof error === 'object' && 'code' in error
            && (error.code === 'ENOENT' || error.code === 'NoSuchKey')) return undefined;
        // Backend errors can contain private object keys. Never forward them to HTTP diagnostics.
        throw new DeploymentPageFileWriteError('Reading a page file failed');
    }
}

async function writePageFiles(environmentId: string, files: readonly PageFile[]) {
    for (const { filename, bytes } of files) {
        try {
            await writePrivateFile(`${fileTree(environmentId)}/${filename}`, bytes);
        } catch (error) {
            if (error instanceof PrivateStorageUnavailableError) throw error;
            throw new DeploymentPageFileWriteError('Writing a page file failed');
        }
    }
}

export async function storeDeploymentPageFiles(
    environmentId: string, { files, retained }: { files: readonly PageFile[]; retained: readonly string[] },
) {
    for (const filename of retained) {
        if (!await readPageFile(environmentId, filename)) throw new DeploymentPageFileWriteError('A retained page file is missing');
    }
    try {
        await writePageFiles(environmentId, files);
    } finally {
        // Removal can commit while private storage is writing. Its cleanup and this check
        // cover either order, including a write that only partially succeeded.
        try {
            if (files.length && !await environmentServesPageFiles(environmentId)) await removeDeploymentPageFiles(environmentId);
        } catch {
            log({ level: 'warn', module: 'deployment-page-files' }, 'Environment page file cleanup check failed');
        }
    }
}

export async function copyPublishedDeploymentPageFiles(
    sourceEnvironmentId: string, environmentId: string, addresses: readonly string[],
): Promise<Map<string, string>> {
    const homeUrl = resolveConfiguredPublicServerUrl(process.env);
    const copied = new Map<string, string>();
    if (!homeUrl) return copied;
    const source = { homeUrl, environmentId: sourceEnvironmentId };
    const destination = { homeUrl, environmentId };
    const assets = new Map<string, DeploymentPageDraftFileV1>();
    const written = new Set<string>();
    for (const address of addresses) {
        try {
            const filename = deploymentPageFileName(address, source);
            if (!filename || deploymentPageFileContentType(filename) !== 'application/json') continue;
            const bytes = await readPageFile(sourceEnvironmentId, filename);
            if (!bytes) continue;
            const revision = DeploymentPageEditRevisionV1Schema.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
            if (!revision.success) continue;
            const sources = new Set<string>();
            const relocated = mapDeploymentPageRevisionAssets(revision.data, (asset, type) => {
                const name = deploymentPageFileName(asset, source);
                if (!name && type === 'image') return asset;
                if (!name) throw new DeploymentPageFileWriteError('The copied page has an invalid asset');
                sources.add(name);
                return deploymentPagePublisherFileUrl(destination, name).href;
            });
            const files: DeploymentPageDraftFileV1[] = [];
            for (const name of sources) {
                let file = assets.get(name);
                if (!file) {
                    const contentType = deploymentPageFileContentType(name);
                    const bytes = await readPageFile(sourceEnvironmentId, name);
                    if (!bytes || !contentType || contentType === 'application/json') {
                        throw new DeploymentPageFileWriteError('The copied page has a missing asset');
                    }
                    file = { contentType, bytesBase64: encodeBase64(bytes) };
                    assets.set(name, file);
                }
                files.push(file);
            }
            const prepared = prepareDeploymentPageFiles({ ...destination, draft: { revision: relocated, files } });
            const incoming = prepared.files.flatMap(file => {
                const name = deploymentPageFileName(file.address, destination);
                return name && !written.has(name) ? [{ filename: name, bytes: Buffer.from(decodeBase64(file.bytesBase64)) }] : [];
            });
            await writePageFiles(environmentId, incoming);
            for (const file of incoming) written.add(file.filename);
            copied.set(address, prepared.address);
        } catch (error) {
            // Missing, malformed, or unavailable source bytes keep this version on its original address.
            if (error instanceof PrivateStorageUnavailableError) break;
            if (!(error instanceof DeploymentPageFileWriteError || error instanceof DeploymentPagePreparationError
                || error instanceof SyntaxError)) throw error;
        }
    }
    return copied;
}

async function environmentServesPageFiles(environmentId: string): Promise<boolean> {
    return !!await db.deploymentEnvironment.findFirst({ where: { id: environmentId, deletedAt: null }, select: { id: true } });
}

export async function readPublishedDeploymentPageFile(environmentId: string, filename: string) {
    if (!await environmentServesPageFiles(environmentId)) return undefined;
    return readPageFile(environmentId, filename);
}

async function removeDeploymentPageFiles(environmentId: string) {
    try {
        await deletePrivateFileTree(fileTree(environmentId));
    } catch (error) {
        log({ level: 'warn', module: 'deployment-page-files',
            ...(error instanceof PrivateStorageUnavailableError ? { reason: error.reason } : {}) },
        'Environment page file cleanup failed');
    }
}

export function scheduleDeploymentPageFileCleanupInTx(tx: Tx, environmentIds: readonly string[]) {
    if (environmentIds.length) afterTx(tx, async () => {
        for (const id of environmentIds) await removeDeploymentPageFiles(id);
    });
}

/** Hand storage work out of the transaction. The writer rechecks its existing admission and revision
 * on re-entry and only consumes bytes prepared for the current inputs. Nothing durable tracks the handoff.
 */
export class DeploymentPageFileEffect<T> {
    private result?: { key: string; value: T };

    read(key: string, perform: () => Promise<T>): T {
        if (this.result?.key === key) return this.result.value;
        throw new DeploymentPageFileEffectRequired(async () => {
            this.result = { key, value: await perform() };
        });
    }

    async run<Result>(write: () => Promise<Result>): Promise<Result> {
        while (true) {
            try {
                return await write();
            } catch (error) {
                if (!(error instanceof DeploymentPageFileEffectRequired)) throw error;
                await error.perform();
            }
        }
    }
}

class DeploymentPageFileEffectRequired extends Error {
    constructor(readonly perform: () => Promise<void>) { super('Page file effect required before writing'); }
}
