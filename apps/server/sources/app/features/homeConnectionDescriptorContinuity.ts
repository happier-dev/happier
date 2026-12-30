import type { ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
    resolvePersonalHomeRuntimeLayout,
    replacePersonalHomeFileDurably,
} from '@happier-dev/cli-common/firstPartyRuntime/server';
import { IrohEndpointIdV1Schema } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { HomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1, type HomeConnectionEndpointV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { compareAndSetSimpleCache, compareAndSetSimpleCacheInTx, readFromSimpleCache, writeToSimpleCache } from '@/storage/cache/simpleCache';
import { db } from '@/storage/db';
import { inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prismaErrors';
import { isPersonalHomeRuntimePurpose } from '@/app/runtime/personalHomeRuntimePurpose';
import { isSharedDatabaseConsumer, resolveServerPrivateRuntimeDir } from '@/config/sharedDatabaseConsumer';

export type HomeConnectionDescriptorContinuity = Readonly<{
    revision: number;
    contentKey: string;
    /** Last durably published native/service EndpointId, retained across explicit retirement. */
    irohEndpointId?: string;
}>;

export type HomeConnectionDescriptorContinuityStore = Readonly<{
    read: (tx?: Tx) => Promise<HomeConnectionDescriptorContinuity | null>;
    /** Returns null for a missing copy and throws when an existing copy cannot be read. */
    readPublishedDescriptor?: (tx?: Tx) => Promise<HomeConnectionDescriptorV1 | null>;
    clearPublishedDescriptor?: (tx?: Tx) => Promise<void>;
    write: (
        continuity: HomeConnectionDescriptorContinuity,
        tx?: Tx,
        holderDescriptor?: HomeConnectionDescriptorV1,
    ) => Promise<HomeConnectionDescriptorContinuityWriteResult>;
}>;

export type HomeConnectionDescriptorContinuityWriteResult = Readonly<{
    status: 'committed' | 'unchanged' | 'superseded';
    continuity: HomeConnectionDescriptorContinuity;
}>;

export class HomeConnectionDescriptorContinuityMalformedError extends Error {
    constructor() {
        super('Home connection descriptor continuity is malformed');
        this.name = 'HomeConnectionDescriptorContinuityMalformedError';
    }
}

export const HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY = 'home.connection-descriptor.continuity.v1';
export const HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY = 'home.connection-descriptor.published.v1';

export function resolveHomeConnectionDescriptorContinuityPath(irohEndpointKeyPath: string): string {
    return join(dirname(irohEndpointKeyPath), 'home.descriptor.json');
}

/**
 * Selects the server lifecycle's durable descriptor-continuity path once at
 * startup. Managed Personal Home consumes its canonical runtime layout and a
 * general file-backed server uses its already-owned light data directory.
 * Full PostgreSQL/MySQL servers use the existing namespaced `simpleCache`
 * owner, so the same full relay can publish as both Home and Account Service
 * without fabricating Personal Home filesystem state. Explicit Stack shared-DB
 * consumers retain their own descriptor continuity in their private data directory.
 */
type HomeConnectionDescriptorContinuityStoreDependencies = Readonly<{
    readSimpleCache: (key: string, tx?: Tx) => Promise<string | null>;
    compareAndSetSimpleCache: (key: string, expectedValue: string | null, nextValue: string, tx?: Tx) => Promise<boolean>;
}>;

const defaultStoreDependencies: HomeConnectionDescriptorContinuityStoreDependencies = {
    readSimpleCache: (key, tx) => readFromSimpleCache(key, tx),
    compareAndSetSimpleCache: (key, expectedValue, nextValue, tx) => tx
        ? compareAndSetSimpleCacheInTx(tx, key, expectedValue, nextValue)
        : compareAndSetSimpleCache(key, expectedValue, nextValue),
};

export function createHomeConnectionDescriptorContinuityStoreForServer(
    env: ServerConfigEnv,
    dependencies: HomeConnectionDescriptorContinuityStoreDependencies = defaultStoreDependencies,
): HomeConnectionDescriptorContinuityStore | null {
    const managedPurpose = String(env.HAPPIER_MANAGED_RELAY_PURPOSE ?? '').trim();
    if (isPersonalHomeRuntimePurpose(managedPurpose)) {
        return createFileHomeConnectionDescriptorContinuityStore(
            resolveHomeConnectionDescriptorContinuityPath(
                resolvePersonalHomeRuntimeLayout({ env }).irohEndpointKeyPath,
            ),
        );
    }

    const dbProvider = String(env.HAPPIER_DB_PROVIDER ?? env.HAPPY_DB_PROVIDER ?? '').trim();
    const sharedDbConsumer = isSharedDatabaseConsumer(env);
    if (!sharedDbConsumer && (dbProvider === 'postgres' || dbProvider === 'mysql')) {
        return createSimpleCacheHomeConnectionDescriptorContinuityStore(dependencies);
    }
    if (sharedDbConsumer || dbProvider === 'sqlite' || dbProvider === 'pglite') {
        const runtimeDir = resolveServerPrivateRuntimeDir(env);
        if (!runtimeDir) return null;
        return createFileHomeConnectionDescriptorContinuityStore(join(runtimeDir, 'home.descriptor.json'));
    }
    return null;
}

const CONTENT_KEY_PATTERN = /^v1:([in]):([0-9a-f]{64})$/;
const SIMPLE_CACHE_VALUE_MAX_LENGTH = 191;

function canonicalizeEndpointForContentKey(endpoint: HomeConnectionEndpointV1): HomeConnectionEndpointV1 {
    if (endpoint.kind === 'https') {
        return { kind: 'https', url: endpoint.url };
    }
    return {
        kind: 'iroh',
        endpointId: endpoint.endpointId,
        ...(endpoint.relayUrls ? { relayUrls: endpoint.relayUrls } : {}),
        ...(endpoint.directAddresses ? { directAddresses: endpoint.directAddresses } : {}),
    };
}

export function createHomeConnectionDescriptorContentKey(params: Readonly<{
    homeServerIdentityId: string;
    canonicalServerUrl: string;
    endpoints: readonly HomeConnectionEndpointV1[];
    machineRelayUrls?: readonly string[];
}>): string {
    // Preserve the canonical key order across raw composed endpoints and
    // Zod-parsed descriptors (z.extend places `kind` last on parsed Iroh entries).
    // When `machineRelayUrls` is absent/empty, keep the exact 3-element payload
    // so unconfigured Homes preserve existing continuity keys without revision churn.
    const canonicalEndpoints = params.endpoints.map(canonicalizeEndpointForContentKey);
    const canonicalMachineRelayUrls = params.machineRelayUrls && params.machineRelayUrls.length > 0
        ? [...params.machineRelayUrls].sort()
        : undefined;
    const canonicalContent = JSON.stringify(
        canonicalMachineRelayUrls
            ? [
                params.homeServerIdentityId,
                params.canonicalServerUrl,
                canonicalEndpoints,
                { machineRelayUrls: canonicalMachineRelayUrls },
            ]
            : [
                params.homeServerIdentityId,
                params.canonicalServerUrl,
                canonicalEndpoints,
            ],
    );
    const irohMarker = canonicalEndpoints.some((endpoint) => endpoint.kind === 'iroh') ? 'i' : 'n';
    return `v1:${irohMarker}:${createHash('sha256').update(canonicalContent).digest('hex')}`;
}

export function homeConnectionDescriptorContentKeyCarriesIroh(contentKey: string | undefined): boolean {
    return contentKey?.startsWith('v1:i:') === true && CONTENT_KEY_PATTERN.test(contentKey);
}

function parseHomeConnectionDescriptorContinuity(value: unknown): HomeConnectionDescriptorContinuity {
    if (!value || typeof value !== 'object') {
        throw new HomeConnectionDescriptorContinuityMalformedError();
    }
    const record = value as Record<string, unknown>;
    // Strict persisted shape: the only writer is this module's serializer and
    // it always emits `v1:[in]:[64 hex]` (compatibility confirmation for
    // Lane 06 A9 found no released or predecessor JSON-array producer).
    const contentKey = typeof record.contentKey === 'string' && CONTENT_KEY_PATTERN.test(record.contentKey)
        ? record.contentKey
        : null;
    const irohEndpointId = record.irohEndpointId === undefined
        ? undefined
        : IrohEndpointIdV1Schema.safeParse(record.irohEndpointId);
    const continuity = Number.isSafeInteger(record.revision) && Number(record.revision) > 0
        && contentKey !== null
        && (irohEndpointId === undefined || irohEndpointId.success)
        ? {
            revision: Number(record.revision),
            contentKey,
            ...(irohEndpointId === undefined ? {} : { irohEndpointId: irohEndpointId.data }),
        }
        : null;
    if (!continuity) throw new HomeConnectionDescriptorContinuityMalformedError();
    return continuity;
}

function parseSerializedContinuity(raw: string): HomeConnectionDescriptorContinuity {
    try {
        return parseHomeConnectionDescriptorContinuity(JSON.parse(raw));
    } catch (error) {
        if (error instanceof HomeConnectionDescriptorContinuityMalformedError) throw error;
        throw new HomeConnectionDescriptorContinuityMalformedError();
    }
}

function serializeContinuity(continuity: HomeConnectionDescriptorContinuity): string {
    const normalized = parseHomeConnectionDescriptorContinuity(continuity);
    if (normalized.contentKey !== continuity.contentKey) {
        throw new HomeConnectionDescriptorContinuityMalformedError();
    }
    return JSON.stringify(normalized);
}

function sameContinuity(
    a: HomeConnectionDescriptorContinuity,
    b: HomeConnectionDescriptorContinuity,
): boolean {
    return a.revision === b.revision
        && a.contentKey === b.contentKey
        && a.irohEndpointId === b.irohEndpointId;
}

function sameDescriptorGeneration(
    a: HomeConnectionDescriptorContinuity,
    b: HomeConnectionDescriptorContinuity,
): boolean {
    return a.revision === b.revision && a.contentKey === b.contentKey;
}

function resolveSameGenerationResult(
    current: HomeConnectionDescriptorContinuity,
    candidate: HomeConnectionDescriptorContinuity,
): HomeConnectionDescriptorContinuityWriteResult | null {
    if (!sameDescriptorGeneration(current, candidate)) return null;
    if (sameContinuity(current, candidate)) {
        return { status: 'unchanged', continuity: current };
    }
    // An A10 continuity record may predate the A12 EndpointId field.
    if (current.irohEndpointId === undefined && candidate.irohEndpointId !== undefined) {
        return null;
    }
    // Never erase or replace an already-pinned EndpointId at the same
    // generation. The publication owner will fail a live mismatch closed.
    return { status: current.irohEndpointId === candidate.irohEndpointId ? 'unchanged' : 'superseded', continuity: current };
}

export function createFileHomeConnectionDescriptorContinuityStore(
    path: string,
): HomeConnectionDescriptorContinuityStore {
    return {
        read: async () => await readHomeConnectionDescriptorContinuity(path),
        write: async (continuity) => {
            const normalized = parseHomeConnectionDescriptorContinuity(continuity);
            const current = await readHomeConnectionDescriptorContinuity(path);
            if (current) {
                const sameGenerationResult = resolveSameGenerationResult(current, normalized);
                if (sameGenerationResult) return sameGenerationResult;
            }
            if (current && current.revision >= normalized.revision
                && !sameDescriptorGeneration(current, normalized)) {
                return { status: 'superseded', continuity: current };
            }
            await writeHomeConnectionDescriptorContinuity(path, normalized);
            return { status: 'committed', continuity: normalized };
        },
    };
}

export function createSimpleCacheHomeConnectionDescriptorContinuityStore(
    dependencies: HomeConnectionDescriptorContinuityStoreDependencies = defaultStoreDependencies,
): HomeConnectionDescriptorContinuityStore {
    const writeContinuity = async (continuity: HomeConnectionDescriptorContinuity, tx?: Tx): Promise<HomeConnectionDescriptorContinuityWriteResult> => {
        const normalized = parseHomeConnectionDescriptorContinuity(continuity);
        const nextValue = serializeContinuity(normalized);
        // Preserve the legacy continuity payload budget. The separate descriptor
        // key uses the current PostgreSQL TEXT / MySQL LONGTEXT value column.
        if (nextValue.length > SIMPLE_CACHE_VALUE_MAX_LENGTH) {
            throw new HomeConnectionDescriptorContinuityMalformedError();
        }
        while (true) {
            const observedRaw = await dependencies.readSimpleCache(HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY, tx);
            const observed = observedRaw === null ? null : parseSerializedContinuity(observedRaw);
            if (observed) {
                const sameGenerationResult = resolveSameGenerationResult(observed, normalized);
                if (sameGenerationResult?.status === 'unchanged') {
                    if (observedRaw === nextValue) return sameGenerationResult;
                    if (await dependencies.compareAndSetSimpleCache(
                        HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY,
                        observedRaw,
                        serializeContinuity(sameGenerationResult.continuity),
                        tx,
                    )) {
                        return sameGenerationResult;
                    }
                    continue;
                }
                if (sameGenerationResult?.status === 'superseded') return sameGenerationResult;
            }
            if (observed && observed.revision >= normalized.revision
                && !sameDescriptorGeneration(observed, normalized)) {
                return { status: 'superseded', continuity: observed };
            }
            try {
                if (await dependencies.compareAndSetSimpleCache(
                    HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY,
                    observedRaw,
                    nextValue,
                    tx,
                )) {
                    return { status: 'committed', continuity: normalized };
                }
            } catch (error) {
                if (tx && observedRaw === null && isPrismaErrorCode(error, 'P2002')) {
                    throw new TransactionReplayRequiredError('home-connection-descriptor-initial-publication-raced');
                }
                throw error;
            }
        }
    };

    return {
        read: async (tx) => {
            const raw = await dependencies.readSimpleCache(HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY, tx);
            return raw === null ? null : parseSerializedContinuity(raw);
        },
        readPublishedDescriptor: async (tx) => {
            const raw = await dependencies.readSimpleCache(HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY, tx);
            return raw === null ? null : HomeConnectionDescriptorV1Schema.parse(JSON.parse(raw));
        },
        clearPublishedDescriptor: async (tx) => {
            await (tx ?? db).simpleCache.deleteMany({ where: { key: HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY } });
        },
        write: async (continuity, tx, holderDescriptor) => {
            if (!holderDescriptor) return await writeContinuity(continuity, tx);
            const commitPublication = async (publicationTx: Tx) => {
                const result = await writeContinuity(continuity, publicationTx);
                if (result.continuity.contentKey === continuity.contentKey) {
                    const value = JSON.stringify({ ...holderDescriptor, revision: result.continuity.revision });
                    await writeToSimpleCache(HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY, value, publicationTx);
                }
                return result;
            };
            return tx ? await commitPublication(tx) : await inTx(commitPublication);
        },
    };
}

export async function readHomeConnectionDescriptorContinuity(
    path: string,
): Promise<HomeConnectionDescriptorContinuity | null> {
    try {
        return parseSerializedContinuity(await readFile(path, 'utf8'));
    } catch (error) {
        if (
            error !== null
            && typeof error === 'object'
            && 'code' in error
            && error.code === 'ENOENT'
        ) {
            return null;
        }
        throw error;
    }
}

export async function writeHomeConnectionDescriptorContinuity(
    path: string,
    continuity: HomeConnectionDescriptorContinuity,
): Promise<void> {
    const serialized = serializeContinuity(continuity);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporaryPath, `${serialized}\n`, { encoding: 'utf8', mode: 0o600 });
        await replacePersonalHomeFileDurably(temporaryPath, path);
    } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw error;
    }
}
