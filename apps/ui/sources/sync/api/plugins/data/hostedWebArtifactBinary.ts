import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import { PluginError } from '@happier-dev/plugin-sdk';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ArtifactBinaryReadContinuation } from '@/sync/engine/artifacts/syncArtifacts';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';

type ArtifactDestination = Readonly<{ artifactId: string; expectedRevision: ArtifactRevisionV1 }>;
type Caller = Extract<NonNullable<ActionExecutorContext['actionCaller']>, { kind: 'plugin' }>;
type Opened = Readonly<{
    artifact: DecryptedArtifact; revision: ArtifactRevisionV1; caller: Caller; readBinary?: ArtifactBinaryReadContinuation;
}>;

const unavailable = () => new PluginError({
    code: 'artifact_blob_stage_unavailable', message: 'Open the Artifact in this frame before transferring its package.',
});
const matches = (left: ArtifactRevisionV1, right: ArtifactRevisionV1) =>
    left.headerVersion === right.headerVersion && left.bodyVersion === right.bodyVersion;

/** Bridges only the exact opened revision and staged bytes of one trusted frame. */
export function createHostedWebArtifactBinary(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    pluginId: string;
}>) {
    let active: ReturnType<typeof newMount> | undefined;

    function newMount() {
        const retirement = new AbortController();
        const opened = new Map<string, Opened>();
        const staged = new Map<string, Readonly<{
            destination: ArtifactDestination;
            caller: Caller;
            bytes: Uint8Array;
            mime: string;
            release(): void;
        }>>();
        const assertCurrent = (signal?: AbortSignal) => {
            throwIfAborted(signal);
            if (retirement.signal.aborted || !input.accountLifetime.isCurrent()) throw unavailable();
        };
        const take = (artifactId: string, revision: ArtifactRevisionV1) => {
            const entry = opened.get(artifactId);
            if (!entry || !matches(entry.revision, revision)) throw unavailable();
            return entry;
        };
        const dispose = () => {
            retirement.abort();
            for (const stage of staged.values()) stage.release();
            opened.clear();
        };
        return {
            capture(artifactId: string, artifact: DecryptedArtifact | null, caller: Caller, readBinary?: ArtifactBinaryReadContinuation) {
                if (retirement.signal.aborted || !input.accountLifetime.isCurrent()) return;
                if (artifact?.isDecrypted && artifact.bodyVersion !== undefined) opened.set(artifactId, {
                    artifact, caller, readBinary, revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
                });
                else opened.delete(artifactId);
            },
            consume(uploadHandle: string, destination: ArtifactDestination, caller: Caller, signal?: AbortSignal) {
                assertCurrent(signal);
                const stage = staged.get(uploadHandle);
                if (!stage || stage.destination.artifactId !== destination.artifactId
                    || stage.destination.expectedRevision.headerVersion !== destination.expectedRevision.headerVersion
                    || stage.destination.expectedRevision.bodyVersion !== destination.expectedRevision.bodyVersion
                    || stage.caller.pluginId !== caller.pluginId
                    || stage.caller.occurrenceId !== caller.occurrenceId
                    || stage.caller.contributionLocalId !== caller.contributionLocalId) throw unavailable();
                stage.release();
                const entry = opened.get(destination.artifactId);
                return { bytes: stage.bytes, mime: stage.mime, committed(revision: ArtifactRevisionV1) {
                    if (entry && opened.get(destination.artifactId) === entry && matches(entry.revision, destination.expectedRevision)) {
                        opened.set(destination.artifactId, { ...entry, revision });
                    }
                } };
            },
            async handle(operation: PluginHostedWebArtifactBinaryOperationV1, signal?: AbortSignal) {
                assertCurrent(signal);
                if (operation.operation === 'artifact.blob.read') {
                    const { artifactId, revision } = operation.arguments[0];
                    const { artifact, readBinary } = take(artifactId, revision);
                    if (!readBinary || artifact.bodyVersion !== revision.bodyVersion
                        || artifact.headerVersion !== revision.headerVersion) throw unavailable();
                    const operationSignal = mergeAbortSignals([signal, retirement.signal]);
                    try {
                        const { captureActionAccountTransport } = await import('@/sync/ops/actions/actionAccountContext');
                        const transport = await captureActionAccountTransport(input.accountLifetime.scope, operationSignal.signal);
                        try {
                            const bytes = await readBinary({ ...transport, signal: operationSignal.signal });
                            assertCurrent(signal);
                            return encodeBase64(bytes);
                        } finally {
                            transport.dispose();
                        }
                    } finally {
                        operationSignal.dispose();
                    }
                }
                if (operation.operation === 'artifact.blob.release') {
                    staged.get(operation.arguments[0])?.release();
                    return operation.arguments[0];
                }
                const { base64, mime, uploadHandle: id, ...destination } = operation.arguments[0];
                const { artifact, caller } = take(destination.artifactId, destination.expectedRevision);
                if (!artifact.access || artifact.access === 'view') {
                    throw new PluginError({ code: 'forbidden', message: 'The Artifact is view-only.' });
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
            dispose,
        };
    }

    const mountedCaller = (context: ActionExecutorContext) => {
        const caller = context.actionCaller;
        return context.surface === 'plugin' && caller?.kind === 'plugin' && caller.pluginId === input.pluginId
            && caller.occurrenceId && caller.contributionLocalId && caller.mountedInvocationKind !== 'clientPluginAction'
            ? caller : undefined;
    };
    return {
        captureFor(context: ActionExecutorContext, artifactId: string) {
            const mount = active;
            const caller = mountedCaller(context);
            if (!mount || !caller || !input.accountLifetime.isCurrent()) return undefined;
            return (artifact: DecryptedArtifact | null, readBinary?: ArtifactBinaryReadContinuation) => {
                mount.capture(artifactId, artifact, caller, readBinary);
            };
        },
        consume(uploadHandle: string, destination: ArtifactDestination, context: ActionExecutorContext) {
            const caller = mountedCaller(context);
            if (!active || !caller) throw unavailable();
            return active.consume(uploadHandle, destination, caller, context.signal);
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
