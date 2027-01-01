import type { DesignCoverAddressV1, DesignCoverPictureV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { PluginUiSurfaceBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { DESIGN_HOME_ID, DESIGN_PAGE_ID, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { retireNativeAccountCovers } from '@/sync/runtime/files/nativeCacheFileSink';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactSignedInLinkOpenedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { HostedWebArtifactBinaryClient, PluginUiPlatform } from '@happier-dev/plugin-sdk/ui';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ArtifactBinaryReadContinuation, DesignCoverWriteContinuation } from '@/sync/engine/artifacts/syncArtifacts';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';

/** A read may name only the body it wants. */
type RequestedArtifactRevision = Pick<ArtifactRevisionV1, 'bodyVersion'> & Partial<Pick<ArtifactRevisionV1, 'headerVersion'>>;
type ArtifactDestination = Readonly<{ artifactId: string; expectedRevision?: ArtifactRevisionV1 }>;
type Caller = Extract<NonNullable<ActionExecutorContext['actionCaller']>, { kind: 'plugin' }>;
type WriteBasis = Readonly<{ artifactId: string; revision: ArtifactRevisionV1; access: DecryptedArtifact['access']; caller: Caller }>;

/** A joined document lent to one hosted frame by its live recipient screen. */
export type HostedJoinedArtifact = Readonly<{
    scope: ServerAccountScope;
    artifact: ArtifactSignedInLinkOpenedV1['artifact'];
    ownerDisplayName?: string;
    readBinary?: ArtifactBinaryReadContinuation;
}>;

const unavailable = () => new PluginError({
    code: 'artifact_blob_stage_unavailable', message: 'Open the Artifact in this frame before transferring its package.',
});
const matches = (left: ArtifactRevisionV1, right: RequestedArtifactRevision) =>
    left.headerVersion === right.headerVersion && left.bodyVersion === right.bodyVersion;
const readKey = (artifactId: string, revision: ArtifactRevisionV1) =>
    JSON.stringify([artifactId, revision.headerVersion, revision.bodyVersion]);

type MountedArtifactBinaryReadMode = 'projectAttachment' | 'designCovers' | 'phoneDesignHomeCovers';

export function mountedArtifactBinaryReadMode(
    binding: PluginUiSurfaceBindingV1 | null,
    platform: PluginUiPlatform,
): MountedArtifactBinaryReadMode {
    if (binding?.kind === 'destination' && binding.container === 'appPage' && binding.destination.pluginId === DESIGN_PLUGIN_ID) {
        const live = platform === 'web' || platform === 'desktop';
        if (binding.destination.localId === DESIGN_HOME_ID) return live ? 'designCovers' : 'phoneDesignHomeCovers';
        if (live && binding.destination.localId === DESIGN_PAGE_ID) return 'designCovers';
    }
    return 'projectAttachment';
}

/** Transfers a new package or updates the exact opened revision of one trusted frame. */
export function createHostedWebArtifactBinary(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    pluginId: string;
    joinedArtifact?: HostedJoinedArtifact;
    mountedReads?: MountedArtifactBinaryReadMode;
}>) {
    let active: ReturnType<typeof newMount> | undefined;
    const retireMissingCover = input.mountedReads === 'phoneDesignHomeCovers';
    const parallelReads = retireMissingCover || input.mountedReads === 'designCovers';

    function newMount() {
        const retirement = new AbortController();
        let current: WriteBasis | undefined;
        let demand = new AbortController();
        const reads = new Map<string, ArtifactBinaryReadContinuation>();
        const coverWrites = new Map<string, DesignCoverWriteContinuation>();
        const staged = new Map<string, Readonly<{
            destination: ArtifactDestination;
            caller?: Caller;
            bytes: Uint8Array;
            mime: string;
            release(): void;
        }>>();
        const assertCurrent = (signal?: AbortSignal) => {
            throwIfAborted(signal);
            if (retirement.signal.aborted || !input.accountLifetime.isCurrent()) throw unavailable();
        };
        const releaseDemand = () => {
            demand.abort();
            current = undefined;
            reads.clear();
            coverWrites.clear();
            for (const stage of staged.values()) stage.release();
        };
        type ReadAddress = Parameters<HostedWebArtifactBinaryClient['read']>[0];
        const releaseRead = ({ artifactId, revision }: ReadAddress) => {
            assertCurrent();
            reads.delete(readKey(artifactId, revision));
        };
        const read = async ({ artifactId, revision }: ReadAddress, signal?: AbortSignal) => {
            assertCurrent(signal);
            const key = readKey(artifactId, revision);
            const readBinary = reads.get(key);
            if (!readBinary) throw unavailable();
            reads.delete(key);
            const operationSignal = mergeAbortSignals([signal, demand.signal]);
            try {
                const { captureActionAccountTransport } = await import('@/sync/ops/actions/actionAccountContext');
                const transport = await captureActionAccountTransport(input.accountLifetime.scope, operationSignal.signal);
                try {
                    const bytes = await readBinary({ ...transport, signal: operationSignal.signal });
                    assertCurrent(operationSignal.signal);
                    return bytes;
                } finally {
                    transport.dispose();
                }
            } finally {
                operationSignal.dispose();
            }
        };
        const readDesignCover = async (address: DesignCoverAddressV1, signal?: AbortSignal) => {
            assertCurrent(signal);
            if (input.pluginId !== DESIGN_PLUGIN_ID) throw unavailable();
            const operation = mergeAbortSignals([signal, retirement.signal]);
            try {
                const { readDesignCoverForAccount } = await import('@/sync/ops/actions/actionAccountContext');
                return await readDesignCoverForAccount(input.accountLifetime.scope, address, operation.signal);
            } finally { operation.dispose(); }
        };
        const saveDesignCover = async (picture: DesignCoverPictureV1, signal?: AbortSignal) => {
            assertCurrent(signal);
            const save = coverWrites.get(picture.artifactId);
            if (input.pluginId !== DESIGN_PLUGIN_ID || !save) return;
            const operation = mergeAbortSignals([signal, demand.signal, retirement.signal]);
            try {
                const { captureActionAccountTransport } = await import('@/sync/ops/actions/actionAccountContext');
                const transport = await captureActionAccountTransport(input.accountLifetime.scope, operation.signal);
                try { await save({ ...transport, signal: operation.signal }, picture); }
                finally { transport.dispose(); }
            } finally { operation.dispose(); }
        };
        return {
            read,
            readDesignCover,
            saveDesignCover,
            releaseRead,
            readJoinedArtifact(artifactId: string, revision: RequestedArtifactRevision | undefined, signal: AbortSignal | undefined) {
                const joined = input.joinedArtifact;
                if (!joined || !areServerAccountScopesEqual(input.accountLifetime.scope, joined.scope)
                    || joined.artifact.artifactId !== artifactId || revision && !matches(joined.artifact.revision, revision)) return undefined;
                assertCurrent(signal);
                if (joined.readBinary) reads.set(readKey(artifactId, joined.artifact.revision), joined.readBinary);
                return ArtifactDocumentV1Schema.parse({ seq: 0, createdAt: 0, updatedAt: 0, ...joined.artifact,
                    ...(joined.ownerDisplayName === undefined ? {} : { ownerDisplayName: joined.ownerDisplayName }),
                    access: 'view', publicAudience: 'retained', shared: true });
            },
            captureFor(artifactId: string, caller: Caller, exact: boolean, signal?: AbortSignal) {
                if (!exact && !parallelReads) {
                    releaseDemand();
                    demand = new AbortController();
                }
                const demandSignal = demand.signal;
                return (artifact: DecryptedArtifact | null, readBinary?: ArtifactBinaryReadContinuation, saveCover?: DesignCoverWriteContinuation) => {
                    if (demandSignal.aborted || signal?.aborted || retirement.signal.aborted || !input.accountLifetime.isCurrent()) return;
                    if (artifact === null && !exact && retireMissingCover) {
                        retireNativeAccountCovers(input.accountLifetime.scope, artifactId);
                    }
                    if (input.pluginId === DESIGN_PLUGIN_ID && !exact && (!input.mountedReads || input.mountedReads === 'designCovers')) {
                        if (saveCover) coverWrites.set(artifactId, saveCover);
                        else coverWrites.delete(artifactId);
                    }
                    if (!artifact?.isDecrypted || artifact.id !== artifactId || artifact.bodyVersion === undefined) return;
                    const revision = { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion };
                    if (!exact && !parallelReads) {
                        current = { artifactId, revision, access: artifact.access, caller };
                    }
                    if (readBinary) reads.set(readKey(artifactId, revision), readBinary);
                };
            },
            consume(uploadHandle: string, destination: ArtifactDestination, caller: Caller, signal?: AbortSignal) {
                assertCurrent(signal);
                const stage = staged.get(uploadHandle);
                if (!stage || stage.destination.artifactId !== destination.artifactId
                    || (stage.destination.expectedRevision
                        ? !destination.expectedRevision || !matches(stage.destination.expectedRevision, destination.expectedRevision)
                        : destination.expectedRevision !== undefined)
                    || (stage.caller && (stage.caller.pluginId !== caller.pluginId
                        || stage.caller.occurrenceId !== caller.occurrenceId
                        || stage.caller.contributionLocalId !== caller.contributionLocalId))) throw unavailable();
                stage.release();
                const entry = current;
                return { bytes: stage.bytes, mime: stage.mime, committed(revision: ArtifactRevisionV1) {
                    if (entry && current === entry && destination.expectedRevision && matches(entry.revision, destination.expectedRevision)) {
                        current = { ...entry, revision };
                    }
                } };
            },
            async handle(operation: PluginHostedWebArtifactBinaryOperationV1, signal?: AbortSignal) {
                if (operation.operation === 'artifact.designCover.read') {
                    const picture = await readDesignCover(operation.arguments[0], signal);
                    return picture ? JSON.stringify(picture) : '';
                }
                if (operation.operation === 'artifact.designCover.save') {
                    await saveDesignCover(operation.arguments[0], signal);
                    return '';
                }
                if (operation.operation === 'artifact.blob.read') {
                    return encodeBase64(await read(operation.arguments[0], signal));
                }
                assertCurrent(signal);
                if (operation.operation === 'artifact.blob.release') {
                    const [address] = operation.arguments;
                    if (typeof address === 'string') {
                        staged.get(address)?.release();
                        return address;
                    }
                    releaseRead(address);
                    return address.artifactId;
                }
                const { base64, mime, uploadHandle: id, ...destination } = operation.arguments[0];
                let caller: Caller | undefined;
                if (destination.expectedRevision) {
                    if (!current || current.artifactId !== destination.artifactId
                        || !matches(current.revision, destination.expectedRevision)) throw unavailable();
                    if (!current.access || current.access === 'view') {
                        throw new PluginError({ code: 'forbidden', message: 'The Artifact is view-only.' });
                    }
                    caller = current.caller;
                }
                if (staged.has(id)) throw unavailable();
                const release = () => {
                    staged.delete(id);
                    signal?.removeEventListener('abort', release);
                };
                staged.set(id, { destination, caller, bytes: decodeBase64(base64), mime, release });
                signal?.addEventListener('abort', release, { once: true });
                return id;
            },
            dispose() {
                retirement.abort();
                releaseDemand();
            },
        };
    }

    const mountedCaller = (context: ActionExecutorContext) => {
        const caller = context.actionCaller;
        return context.surface === 'plugin' && caller?.kind === 'plugin' && caller.pluginId === input.pluginId
            && caller.occurrenceId && caller.contributionLocalId && caller.mountedInvocationKind !== 'clientPluginAction'
            ? caller : undefined;
    };
    return {
        readJoinedArtifact(context: ActionExecutorContext, request: Readonly<{ artifactId: string; revision?: RequestedArtifactRevision }>) {
            return mountedCaller(context) ? active?.readJoinedArtifact(request.artifactId, request.revision, context.signal) : undefined;
        },
        captureFor(context: ActionExecutorContext, request: Readonly<{
            artifactId: string;
            revision?: RequestedArtifactRevision;
            projectSourceId?: string;
        }>) {
            // Native Project cards also open Work covers. Only Project attachments own binary read demand here.
            if (input.mountedReads === 'projectAttachment' && !request.projectSourceId) return undefined;
            const mount = active;
            const caller = mountedCaller(context);
            if (!mount || !caller || !input.accountLifetime.isCurrent()) return undefined;
            return mount.captureFor(request.artifactId, caller, request.revision !== undefined, context.signal);
        },
        consume(uploadHandle: string, destination: ArtifactDestination, context: ActionExecutorContext) {
            const caller = mountedCaller(context);
            if (!active || !caller) throw unavailable();
            return active.consume(uploadHandle, destination, caller, context.signal);
        },
        mountedReader(): HostedWebArtifactBinaryClient {
            return {
                async readDesignCover(address, options) {
                    if (!active) throw unavailable();
                    return active.readDesignCover(address, options?.signal);
                },
                async saveDesignCover(picture, options) {
                    if (!active) throw unavailable();
                    await active.saveDesignCover(picture, options?.signal);
                },
                async read(address, options) {
                    if (!active) throw unavailable();
                    return active.read(address, options?.signal);
                },
                async releaseRead(address) {
                    active?.releaseRead(address);
                },
                async withStagedUpload() {
                    throw unavailable();
                },
            };
        },
        mount() {
            active?.dispose();
            const mounted = newMount();
            active = mounted;
            const accountSubscription = input.accountLifetime.onRetire(mounted.dispose);
            return {
                handle: mounted.handle,
                dispose() {
                    mounted.dispose();
                    accountSubscription.dispose();
                    if (active === mounted) active = undefined;
                },
            };
        },
    };
}

export type HostedWebArtifactBinary = ReturnType<typeof createHostedWebArtifactBinary>;
