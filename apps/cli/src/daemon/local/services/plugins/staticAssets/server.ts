import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import type { LocalServicePreviewResourceV1, LocalServicePreviewTargetV1 } from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

import { createHostedWebStaticAssetPreviewResource } from '../hostedWeb';
import {
    createHostedWebFrameAncestorToken,
    resolveHostedWebFrameAncestors,
} from './frameAncestors';
import {
    resolveContainedFile,
    resolveHostedWebStaticAssetRequest,
    type HostedWebStaticAssetResolveInput,
} from './resolve';

export type HostedWebStaticAssetServerVerifyResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reasonCode: string }>;

type VerifiedHostedWebArtifactFiles = readonly Readonly<{ relativePath: string; bytes: Uint8Array }>[];
type ReadVerifiedHostedWebArtifactFiles = () => Promise<ReadonlyMap<string, Uint8Array>>;

export type HostedWebStaticAssetServerHandle = Readonly<{
    readVerifiedFiles: ReadVerifiedHostedWebArtifactFiles;
    baseUrl: string;
    endpoint: LocalServicePreviewTargetV1;
    previewResource: Omit<LocalServicePreviewResourceV1, 'browserTarget'>;
    previewRegistration: unknown;
    stop(): Promise<void>;
}>;

export type StartHostedWebStaticAssetServerInput =
    Omit<HostedWebStaticAssetResolveInput, 'requestPath'> & Readonly<{
        host?: string;
        /** Load and verify once across all Session servers for this installed page. */
        readVerifiedFiles?: ReadVerifiedHostedWebArtifactFiles;
        verifyArtifact: (input: Readonly<{
            files: readonly Readonly<{
                relativePath: string;
                bytes: Uint8Array;
            }>[];
            digest: string;
        }>) => HostedWebStaticAssetServerVerifyResult | Promise<HostedWebStaticAssetServerVerifyResult>;
        preview: Readonly<{
            pluginId: string;
            contributionId: string;
            sessionId: string;
            machineId: string;
            title: string;
        }>;
        registerPreview?: (
            resource: Omit<LocalServicePreviewResourceV1, 'browserTarget'>,
            occurrence: Readonly<{ isCurrent(): boolean }>,
        ) => unknown | Promise<unknown>;
        unregisterPreview?: (
            previewId: string,
        ) => unknown | Promise<unknown>;
    }>;

function listen(server: Server, host: string): Promise<LocalServicePreviewTargetV1> {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, host, () => {
            server.off('error', reject);
            const address = server.address();
            if (!address || typeof address === 'string') {
                reject(new Error('Hosted-web static asset server did not bind a TCP address'));
                return;
            }
            resolve(Object.freeze({
                scheme: 'http' as const,
                host,
                port: address.port,
            }));
        });
    });
}

function stopServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });
}

function sendFailure(response: ServerResponse, status: number, code: string): void {
    if (response.headersSent) {
        response.destroy();
        return;
    }
    response.statusCode = status;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Happier-Static-Asset-Error', code);
    response.end();
}

function rawRequestPath(request: IncomingMessage): string {
    // `resolveHostedWebStaticAssetRequest` owns decoding and path safety.  Do
    // not send this through WHATWG URL first: it normalizes encoded dot
    // segments, which would turn a rejected request into an SPA fallback.
    const requestTarget = request.url ?? '/';
    const queryOffset = requestTarget.indexOf('?');
    const pathname = queryOffset === -1
        ? requestTarget
        : requestTarget.slice(0, queryOffset);
    // Node normally supplies origin-form request targets.  An absolute-form or
    // otherwise malformed target is deliberately made invalid for the canonical
    // policy rather than being reinterpreted as a root request.
    return pathname.startsWith('/') ? pathname : '/%00';
}

const VERIFY_READ_CONCURRENCY = 16;

type VerifyArtifactInput = Pick<StartHostedWebStaticAssetServerInput, 'installedRoot' | 'assetRootId' | 'files' | 'digest' | 'verifyArtifact'>;

async function readVerifiedArtifactFiles(
    input: VerifyArtifactInput,
): Promise<VerifiedHostedWebArtifactFiles> {
    const declaredFiles = input.files;
    const files = new Array<Readonly<{ relativePath: string; bytes: Uint8Array }>>(declaredFiles.length);
    let nextIndex = 0;
    let firstFailure: Readonly<{ index: number; error: unknown }> | null = null;
    const workerCount = Math.min(VERIFY_READ_CONCURRENCY, declaredFiles.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (true) {
            const index = nextIndex;
            if (index >= declaredFiles.length || (firstFailure !== null && index > firstFailure.index)) {
                return;
            }
            nextIndex += 1;
            const relativePath = declaredFiles[index]!;
            try {
                const resolved = await resolveContainedFile({
                    installedRoot: input.installedRoot,
                    assetRootId: input.assetRootId,
                    relativePath,
                });
                if (!resolved.ok) {
                    throw new Error(`Hosted-web static asset verification could not resolve '${relativePath}'`);
                }
                const bytes = await readFile(resolved.filePath);
                files[index] = Object.freeze({
                    relativePath,
                    bytes,
                });
            } catch (error) {
                if (firstFailure === null || index < firstFailure.index) {
                    firstFailure = { index, error };
                }
                return;
            }
        }
    }));
    if (firstFailure !== null) {
        throw (firstFailure as Readonly<{ index: number; error: unknown }>).error;
    }

    const verification = await input.verifyArtifact({
        files,
        digest: input.digest,
    });
    if (!verification.ok) {
        throw new Error(`Hosted-web static asset verification failed: ${verification.reasonCode}`);
    }
    return Object.freeze(files);
}

export function createHostedWebStaticAssetFilesLoader(
    input: VerifyArtifactInput,
): ReadVerifiedHostedWebArtifactFiles {
    let verifiedFiles: ReturnType<ReadVerifiedHostedWebArtifactFiles> | undefined;
    return () => {
        verifiedFiles ??= readVerifiedArtifactFiles(input)
            .then((files) => new Map(files.map(({ relativePath, bytes }) => [relativePath, bytes] as const)))
            .catch((error: unknown) => {
                verifiedFiles = undefined;
                logger.warnLocalFile('[Local service] Static asset server Start failed', projectActionFailureCauseV1(error, 'static_assets.start', { allowUnknownErrorCode: false }));
                throw error;
            });
        return verifiedFiles;
    };
}

export async function startHostedWebStaticAssetServer(
    input: StartHostedWebStaticAssetServerInput,
): Promise<HostedWebStaticAssetServerHandle> {
    const host = input.host ?? '127.0.0.1';
    if (!isLoopbackHostname(host)) {
        throw new Error(`Hosted-web static asset server must bind loopback only, received '${host}'`);
    }
    const readVerifiedFiles = input.readVerifiedFiles ?? createHostedWebStaticAssetFilesLoader(input);
    // One capability per server instance. It dies with the server, so a stale
    // URL cannot authorize an ancestor for the next generation's assets.
    const frameAncestorToken = createHostedWebFrameAncestorToken();

    const server = createServer(async (request, response) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            sendFailure(response, 405, 'method_not_allowed');
            return;
        }

        try {
            const resolved = await resolveHostedWebStaticAssetRequest({
                ...input,
                requestPath: rawRequestPath(request),
                frameAncestors: resolveHostedWebFrameAncestors({
                    expectedToken: frameAncestorToken,
                    requestUrl: request.url ?? '/',
                }),
            }, readVerifiedFiles);
            if (!resolved.ok) {
                sendFailure(response, resolved.status, resolved.code);
                return;
            }

            const bytes = (await readVerifiedFiles()).get(resolved.relativePath);
            if (!bytes) {
                sendFailure(response, 500, 'static_asset_not_verified');
                return;
            }
            response.statusCode = 200;
            response.setHeader('Content-Type', resolved.contentType);
            for (const [name, value] of Object.entries(resolved.headers)) {
                response.setHeader(name, value);
            }
            if (request.method === 'HEAD') {
                response.end();
                return;
            }
            response.end(bytes);
        } catch (error) {
            logger.warnLocalFile('[static-assets] request failed', projectActionFailureCauseV1(error, 'static_assets.request', { allowUnknownErrorCode: false }));
            sendFailure(response, 500, 'static_asset_server_error');
        }
    });
    server.once('clientError', (_error, socket) => {
        if (!socket.writable) {
            return;
        }
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    });
    server.unref();

    const endpoint = await listen(server, host);
    const previewResource = createHostedWebStaticAssetPreviewResource({
        ...input.preview,
        endpoint,
        frameAncestorToken,
    });
    let previewRegistration: unknown = null;
    let stopPromise: Promise<void> | null = null;
    try {
        previewRegistration = input.registerPreview
            ? await input.registerPreview(previewResource, { isCurrent: () => server.listening && stopPromise === null })
            : null;
    } catch (error) {
        await stopServer(server).catch((cleanupError) => {
            logger.warnLocalFile('[static-assets] cleanup failed', projectActionFailureCauseV1(cleanupError, 'static_assets.cleanup', { allowUnknownErrorCode: false }));
        });
        throw error;
    }
    const stopOnce = async (): Promise<void> => {
        let unregisterError: unknown = null;
        try {
            if (input.unregisterPreview) {
                await input.unregisterPreview(previewResource.previewId);
            }
        } catch (error) {
            unregisterError = error;
        }

        await stopServer(server);
        if (unregisterError) {
            throw unregisterError;
        }
    };

    return Object.freeze({
        readVerifiedFiles,
        baseUrl: `${endpoint.scheme}://${endpoint.host}:${endpoint.port}`,
        endpoint,
        previewResource,
        previewRegistration,
        stop: async () => {
            stopPromise ??= stopOnce();
            await stopPromise;
        },
    });
}
