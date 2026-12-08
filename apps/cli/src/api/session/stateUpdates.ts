import { isDeepStrictEqual } from 'node:util';

import { logger } from '@/ui/logger'
import { configuration } from '@/configuration';
import { normalizeSessionMetadataForRead, projectSessionMetadataForWire } from '@happier-dev/protocol';
import { backoff } from '@/utils/time';
import { emitSocketWithAck } from '@/session/transport/shared/socketAck';
import type { AgentState, Metadata } from '../types';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '../encryption';
import { deriveActivitySummaryFromAgentState } from './deriveActivitySummaryFromAgentState';

type AckableSocket = {
    emitWithAck(event: string, ...args: unknown[]): Promise<unknown>;
    timeout?: (ms: number) => AckableSocket;
    connected?: boolean;
};

type SessionStateUpdateError = Error & {
    code: string;
    retryable: boolean;
};

function createSessionStateUpdateError(message: string, code: string, retryable: boolean): SessionStateUpdateError {
    const error = new Error(message) as SessionStateUpdateError;
    error.code = code;
    error.retryable = retryable;
    return error;
}

/**
 * The relay drops the whole socket for a packet it cannot accept within its packet/heartbeat
 * budget, so an oversized state write would disconnect, reconnect and replay forever. Refuse
 * it here with a visible, non-retryable error instead.
 */
function assertStatePacketFits(params: Readonly<{
    payload: unknown;
    operation: 'update-state';
    sessionId: string;
    maxPacketBytes: number;
}>): void {
    const bytes = Buffer.byteLength(JSON.stringify(params.payload), 'utf8');
    if (bytes <= params.maxPacketBytes) return;
    logger.infoFile('[API] session_state_packet_too_large', {
        operation: params.operation,
        sessionId: params.sessionId,
        bytes,
        maxPacketBytes: params.maxPacketBytes,
    });
    throw createSessionStateUpdateError(
        `agent state packet of ${bytes} bytes exceeds the ${params.maxPacketBytes}-byte relay packet budget`,
        'agent_state_too_large',
        false,
    );
}

/** The whole-state write exceeds the relay packet budget; the caller must shrink, not resend, it. */
export function isAgentStateTooLargeError(error: unknown): boolean {
    return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'agent_state_too_large';
}

function describeAckFailure(answer: any): string {
    const reason = typeof answer?.error === 'string'
        ? answer.error
        : typeof answer?.message === 'string'
            ? answer.message
            : typeof answer?.result === 'string'
                ? answer.result
                : 'unknown result';
    return reason;
}

function readLoggedCurrentModeId(metadata: Record<string, unknown> | null | undefined): string | null {
    const genericCurrentModeId = typeof metadata?.sessionModesV1 === 'object'
        && typeof (metadata as any).sessionModesV1?.currentModeId === 'string'
        ? (metadata as any).sessionModesV1.currentModeId
        : null;
    if (genericCurrentModeId) {
        return genericCurrentModeId;
    }

    return typeof metadata?.acpSessionModesV1 === 'object'
        && typeof (metadata as any).acpSessionModesV1?.currentModeId === 'string'
        ? (metadata as any).acpSessionModesV1.currentModeId
        : null;
}

export async function updateSessionMetadataWithAck(opts: {
    socket: AckableSocket;
    getSocket?: () => AckableSocket;
    sessionId: string;
    sessionEncryptionMode: 'e2ee' | 'plain';
    encryptionKey: Uint8Array;
    encryptionVariant: 'legacy' | 'dataKey';
    getMetadata: () => Metadata | null;
    setMetadata: (metadata: Metadata | null) => void;
    getMetadataVersion: () => number;
    setMetadataVersion: (version: number) => void;
    syncSessionSnapshotFromServer: () => Promise<void>;
    handler: (metadata: Metadata) => Metadata;
}): Promise<void> {
    await updateSessionMetadataWithAckResult({
        ...opts,
        handler: (metadata) => ({ metadata: opts.handler(metadata), result: undefined }),
    });
}

export async function updateSessionMetadataWithAckResult<TResult>(opts: {
    socket: AckableSocket;
    getSocket?: () => AckableSocket;
    sessionId: string;
    sessionEncryptionMode: 'e2ee' | 'plain';
    encryptionKey: Uint8Array;
    encryptionVariant: 'legacy' | 'dataKey';
    getMetadata: () => Metadata | null;
    setMetadata: (metadata: Metadata | null) => void;
    getMetadataVersion: () => number;
    setMetadataVersion: (version: number) => void;
    syncSessionSnapshotFromServer: () => Promise<void>;
    handler: (metadata: Metadata) => Readonly<{ metadata: Metadata; result: TResult }>;
}): Promise<TResult> {
    return await backoff(async () => {
        if (opts.getMetadataVersion() < 0) {
            await opts.syncSessionSnapshotFromServer();
            if (opts.getMetadataVersion() < 0) {
                throw createSessionStateUpdateError(
                    'metadataVersion is still unknown after session snapshot sync',
                    'metadata_version_unknown',
                    false,
                );
            }
        }

        const current = opts.getMetadata() ?? ({} as Metadata);
        const update = opts.handler(current);
        const updated = update.metadata;
        const wireMetadata = projectSessionMetadataForWire(updated);
        // Producers publish only real changes. An E2EE ciphertext differs on every encrypt, so the
        // server cannot detect an equal re-publish (#832); the writer skips it: no emit, no version.
        if (isDeepStrictEqual(wireMetadata, projectSessionMetadataForWire(current))) {
            return update.result;
        }
        logger.debug('[API] updateMetadata attempting', {
            expectedVersion: opts.getMetadataVersion(),
            hasModeOverride: Boolean((updated as Record<string, unknown> | null)?.acpSessionModeOverrideV1),
            hasModelOverride: Boolean((updated as Record<string, unknown> | null)?.modelOverrideV1),
            hasOpenCodeSessionId: typeof (updated as Record<string, unknown> | null)?.opencodeSessionId === 'string',
            currentModeId: readLoggedCurrentModeId(updated as Record<string, unknown> | null),
        });
        const metadataPayload =
            opts.sessionEncryptionMode === 'plain'
                ? JSON.stringify(wireMetadata)
                : encodeBase64(encrypt(opts.encryptionKey, opts.encryptionVariant, wireMetadata));
        const answer = await emitSocketWithAck<any>({
            socket: opts.getSocket?.() ?? opts.socket,
            event: 'update-metadata',
            payload: {
                sid: opts.sessionId,
                expectedVersion: opts.getMetadataVersion(),
                metadata: metadataPayload,
            },
        });

        if (answer.result === 'success') {
            const next = normalizeSessionMetadataForRead<Metadata>(
                opts.sessionEncryptionMode === 'plain'
                    ? JSON.parse(String(answer.metadata ?? 'null'))
                    : decrypt(opts.encryptionKey, opts.encryptionVariant, decodeBase64(answer.metadata)));
            logger.debug('[API] updateMetadata success', {
                version: answer.version,
                hasModeOverride: Boolean((next as Record<string, unknown> | null)?.acpSessionModeOverrideV1),
                hasModelOverride: Boolean((next as Record<string, unknown> | null)?.modelOverrideV1),
                hasOpenCodeSessionId: typeof (next as Record<string, unknown> | null)?.opencodeSessionId === 'string',
                currentModeId: readLoggedCurrentModeId(next as Record<string, unknown> | null),
            });
            opts.setMetadata(next);
            opts.setMetadataVersion(answer.version);
            return update.result;
        }

        if (answer.result === 'version-mismatch') {
            if (answer.version > opts.getMetadataVersion()) {
                opts.setMetadataVersion(answer.version);
                const next = normalizeSessionMetadataForRead<Metadata>(
                    opts.sessionEncryptionMode === 'plain'
                        ? JSON.parse(String(answer.metadata ?? 'null'))
                        : decrypt(opts.encryptionKey, opts.encryptionVariant, decodeBase64(answer.metadata)));
                logger.debug('[API] updateMetadata version-mismatch', {
                    version: answer.version,
                    hasModeOverride: Boolean((next as Record<string, unknown> | null)?.acpSessionModeOverrideV1),
                    hasModelOverride: Boolean((next as Record<string, unknown> | null)?.modelOverrideV1),
                    hasOpenCodeSessionId: typeof (next as Record<string, unknown> | null)?.opencodeSessionId === 'string',
                    currentModeId: readLoggedCurrentModeId(next as Record<string, unknown> | null),
                });
                opts.setMetadata(next);
            }
            throw new Error('Metadata version mismatch');
        }

        throw createSessionStateUpdateError(
            `metadata update failed: ${describeAckFailure(answer)}`,
            'metadata_update_failed',
            false,
        );
    }).catch((error: unknown) => {
        // Report only the settled operation, never metadata or an untrusted ACK/transport payload.
        logger.infoFile('[API] session_metadata_update_failed', {
            phase: 'terminal_failure',
            operation: 'update-metadata',
            sessionId: opts.sessionId,
        });
        throw error;
    });
}

export async function updateSessionAgentStateWithAck(opts: {
    socket: AckableSocket;
    getSocket?: () => AckableSocket;
    sessionId: string;
    sessionEncryptionMode: 'e2ee' | 'plain';
    encryptionKey: Uint8Array;
    encryptionVariant: 'legacy' | 'dataKey';
    getAgentState: () => AgentState | null;
    setAgentState: (agentState: AgentState | null) => void;
    getAgentStateVersion: () => number;
    setAgentStateVersion: (version: number) => void;
    syncSessionSnapshotFromServer: () => Promise<void>;
    handler: (agentState: AgentState) => AgentState;
    /** Defaults to the relay packet budget the CLI already honors for RPC replies. */
    maxPacketBytes?: number;
}): Promise<void> {
    await backoff(async () => {
        if (opts.getAgentStateVersion() < 0) {
            await opts.syncSessionSnapshotFromServer();
            if (opts.getAgentStateVersion() < 0) {
                throw createSessionStateUpdateError(
                    'agentStateVersion is still unknown after session snapshot sync',
                    'agent_state_version_unknown',
                    false,
                );
            }
        }

        const updated = opts.handler(opts.getAgentState() || {});
        const agentStatePayload =
            opts.sessionEncryptionMode === 'plain'
                ? JSON.stringify(updated)
                : (updated ? encodeBase64(encrypt(opts.encryptionKey, opts.encryptionVariant, updated)) : null);
        const payload = {
            sid: opts.sessionId,
            expectedVersion: opts.getAgentStateVersion(),
            agentState: agentStatePayload,
            activitySummaryV1: deriveActivitySummaryFromAgentState(updated),
        };
        assertStatePacketFits({
            payload,
            operation: 'update-state',
            sessionId: opts.sessionId,
            maxPacketBytes: opts.maxPacketBytes ?? configuration.rpcResponseMaxBytes,
        });
        const answer = await emitSocketWithAck<any>({
            socket: opts.getSocket?.() ?? opts.socket,
            event: 'update-state',
            payload,
        });

        if (answer.result === 'success') {
            const next =
                !answer.agentState
                    ? null
                    : opts.sessionEncryptionMode === 'plain'
                        ? JSON.parse(String(answer.agentState))
                        : decrypt(opts.encryptionKey, opts.encryptionVariant, decodeBase64(answer.agentState));
            opts.setAgentState(next);
            opts.setAgentStateVersion(answer.version);
            logger.debug('Agent state updated', opts.getAgentState());
            return;
        }

        if (answer.result === 'version-mismatch') {
            if (answer.version > opts.getAgentStateVersion()) {
                opts.setAgentStateVersion(answer.version);
                const next =
                    !answer.agentState
                        ? null
                        : opts.sessionEncryptionMode === 'plain'
                            ? JSON.parse(String(answer.agentState))
                            : decrypt(opts.encryptionKey, opts.encryptionVariant, decodeBase64(answer.agentState));
                opts.setAgentState(next);
            }
            throw new Error('Agent state version mismatch');
        }

        throw createSessionStateUpdateError(
            `agent state update failed: ${describeAckFailure(answer)}`,
            'agent_state_update_failed',
            false,
        );
    }).catch((error: unknown) => {
        logger.infoFile('[API] session_agent_state_update_failed', {
            phase: 'terminal_failure',
            operation: 'update-state',
            sessionId: opts.sessionId,
        });
        throw error;
    });
}
