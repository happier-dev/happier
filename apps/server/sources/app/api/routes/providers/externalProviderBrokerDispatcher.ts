import { randomUUID } from 'node:crypto';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/encoding';
import { PEER_TCP_TUNNEL_DEFAULT_INITIAL_WINDOW_BYTES } from '@happier-dev/protocol/machines/peer/mediation/tunnel/v1';
import { PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, type PeerTcpTunnelRelayEnvelope } from '@happier-dev/protocol/machines/peer/mediation/tunnel/relay';
import { decodePeerTcpTunnelBinaryFrameV2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/v2';
import { type AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';
import { TEAM_CREDENTIAL_EXTERNAL_PROVIDER_APPLICATION_HTTP_PATH_V1, TeamCredentialResourceTestApplicationRequestV1Schema, type TeamCredentialProviderBrokerApplicationCarrierRequestV1, type TeamCredentialResourceTestApplicationRequestV1 } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';
import { TeamCredentialUsageLimitDenialV1Schema, type TeamCredentialTestActionOutputV1 } from '@happier-dev/protocol/teams';
import { type TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, PROVIDER_BROKER_APPLICATION_LIMIT_METRIC_HEADER,
    PROVIDER_BROKER_APPLICATION_LIMIT_REMAINING_HEADER, PROVIDER_BROKER_APPLICATION_LIMIT_RESETS_AT_HEADER,
    type ProviderBrokerSourceApplicationBindingV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { ProviderBrokerRelayApplicationBindingV1 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/authorizationSchemas';

import { readMachineTunnelFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { resolvePeerMediationGrantSigningConfig } from '@/app/machines/peer/mediation/mintDirectRouteGrantV1';
import { mintProviderBrokerRelayAuthorizationV2 } from '@/app/machines/peer/mediation/tunnel';
import {
    createPeerTcpTunnelRelayStream,
    type PeerTcpTunnelRelayTransportFactory,
} from '@/app/machines/peer/mediation/tunnel/peerRelayStreamTransport';
import type { ExternalProviderBrokerDispatch } from './registerExternalProviderApiRoutes';
import { inTx } from '@/storage/inTx';
import { admitTeamCredentialBrokerMachineForResourceInTx } from '@/app/teams/credentials/brokerPlacementResolver';
import { logger } from '@/utils/logging/log';

const UTF8_ENCODER = new TextEncoder();
import { TeamCredentialBrokerApplicationFailureCodeV1Schema } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';
import { ProviderErrorCodeV1Schema } from '@happier-dev/protocol/providers/errors';

function send(transport: ReturnType<PeerTcpTunnelRelayTransportFactory>, envelope: PeerTcpTunnelRelayEnvelope) {
    transport.send(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, envelope);
}

type ProviderBrokerCarrierDispatchResult = Extract<Awaited<ReturnType<ExternalProviderBrokerDispatch>>, { ok: true }>
    | (Extract<Awaited<ReturnType<ExternalProviderBrokerDispatch>>, { ok: false }> & Readonly<{
        reason?: 'incompatible';
        failureDetail?: TeamCredentialTestActionOutputV1['failureDetail'];
    }>);

type ProviderBrokerCarrierDispatch = (input: Readonly<{
    request: TeamCredentialProviderBrokerApplicationCarrierRequestV1;
    binding: ProviderBrokerRelayApplicationBindingV1;
    target: Readonly<{ custodianAccountId: string; brokerMachineId: string }>;
    signal: AbortSignal;
}>) => Promise<ProviderBrokerCarrierDispatchResult>;

/** Map only the closed denial detail emitted by the trusted broker application. */
export function mapProviderBrokerApplicationFailure(
    statusCode: number,
    headers: Readonly<Record<string, string>>,
): Readonly<{
    error: 'invalid_request' | 'policy_denied' | 'broker_unavailable' | 'request_cancelled'
        | 'resource_unavailable' | 'team_credential_usage_limit' | 'cost_limit_unavailable' | 'upstream_unavailable'
        | 'connected_service_credential_reconnect_required';
    retryAtMs?: number;
    reason?: 'incompatible';
}> {
    const code = headers[PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER];
    if (statusCode === 413 && code === 'request_too_large') return { error: 'invalid_request' };
    if (statusCode === 499 && code === 'request_cancelled') return { error: 'request_cancelled' };
    if (statusCode === 403 && code === 'team_credential_usage_limit') {
        const detail = TeamCredentialUsageLimitDenialV1Schema.safeParse({
            metric: headers[PROVIDER_BROKER_APPLICATION_LIMIT_METRIC_HEADER],
            remaining: headers[PROVIDER_BROKER_APPLICATION_LIMIT_REMAINING_HEADER],
            resetsAtUtc: headers[PROVIDER_BROKER_APPLICATION_LIMIT_RESETS_AT_HEADER],
        });
        return detail.success
            ? { error: 'team_credential_usage_limit', retryAtMs: Date.parse(detail.data.resetsAtUtc) }
            : { error: 'team_credential_usage_limit' };
    }
    if (statusCode === 403 && code === 'cost_limit_unavailable') return { error: 'cost_limit_unavailable' };
    if (statusCode === 403 && code === 'connected_service_credential_reconnect_required') return { error: code };
    // Exact source codes remain in failureDetail; the external API keeps its
    // established public vocabulary without mislabelling a source failure as policy.
    if (statusCode === 403 && ProviderErrorCodeV1Schema.safeParse(code).success) return { error: 'upstream_unavailable' };
    if (statusCode === 403 && (code === 'source_unavailable' || code === 'source_invalid')) return { error: 'upstream_unavailable' };
    if (statusCode === 403 && (code === 'resource_changed' || code === 'resource_unavailable'
        || code === 'operation_not_current' || code === 'session_not_active')) return { error: 'resource_unavailable' };
    if (statusCode === 403 && code === 'update_required') return { error: 'broker_unavailable', reason: 'incompatible' };
    if ((statusCode === 403 || statusCode === 503) && code === 'broker_unavailable') return { error: 'broker_unavailable' };
    if (statusCode === 400) return { error: 'invalid_request' };
    if (statusCode === 403) return { error: 'policy_denied' };
    return { error: 'upstream_unavailable' };
}

/** The Test route has already admitted the person; only the share's revision and its computer are checked here. */
export type TeamCredentialResourceTestBrokerDispatch = (input: Readonly<{
    actorAccountId: string;
    resourceId: string;
    expectedResourceRevision: number;
    brokerMachineId: string;
    application: ProviderBrokerSourceApplicationBindingV1;
    source: TeamCredentialSourceBindingV1;
    verifiedCredentialEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
    request: TeamCredentialResourceTestApplicationRequestV1;
    signal: AbortSignal;
}>) => Promise<ProviderBrokerCarrierDispatchResult>;

/** The routes decide whether the feature is on; a request they admitted is carried to its end. */
function createProviderBrokerCarrierDispatch(input: Readonly<{
    env: NodeJS.ProcessEnv;
    createRelayTransport: PeerTcpTunnelRelayTransportFactory;
}>): ProviderBrokerCarrierDispatch {
    return async ({ request, binding, target, signal }) => {
        const config = readMachineTunnelFeatureEnv(input.env);
        const signing = resolvePeerMediationGrantSigningConfig(input.env);
        if (!signing.ok) {
            logger.warn({ module: 'provider-broker-carrier', stage: 'signing', code: signing.reasonCode });
            return { ok: false, error: 'broker_unavailable', failureDetail: { code: 'broker_unavailable', stage: 'signing' } };
        }
        const transport = input.createRelayTransport({ accountId: target.custodianAccountId });
        const tunnelId = `provider_broker_${randomUUID()}`;
        const authorization = mintProviderBrokerRelayAuthorizationV2({
            accountId: target.custodianAccountId,
            targetMachineId: target.brokerMachineId,
            relaySocketId: transport.relaySocketId,
            binding,
            tunnelId,
            nowMs: Date.now(),
            ttlMs: DIRECT_ROUTE_GRANT_TTL_MS.serverRelayedTcpTunnel,
            serverGateEnabled: true,
            serverCaps: {
                maxFrameBytes: config.serverRoutedMaxFrameBytes,
            },
            signingKey: { keyId: signing.keyId, secretKey: signing.secretKey },
        });
        if (!authorization.ok) {
            logger.warn({ module: 'provider-broker-carrier', stage: 'relay_authorization', code: authorization.reasonCode });
            transport.close();
            return { ok: false, error: 'broker_unavailable', failureDetail: { code: 'broker_unavailable', stage: 'relay_authorization' } };
        }
        let relay: ReturnType<typeof createPeerTcpTunnelRelayStream> | null = null;
        let admissionTimer: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = transport.subscribe((envelope) => {
            if (envelope.scopeUserId !== target.custodianAccountId) return;
            const fromBroker = envelope.sender.kind === 'machine' && envelope.sender.machineId === target.brokerMachineId
                && envelope.recipient.kind === 'user'
                && (envelope.recipient.socketId === undefined || envelope.recipient.socketId === transport.relaySocketId);
            if (envelope.v === 1) {
                const fromHome = envelope.sender.kind === 'user' && envelope.sender.socketId === transport.relaySocketId
                    && envelope.recipient.kind === 'machine' && envelope.recipient.machineId === target.brokerMachineId;
                if ((fromBroker || fromHome) && (envelope.frame.kind === 'close' || envelope.frame.kind === 'abort')
                    && envelope.frame.tunnelId === tunnelId) relay?.closeFromTunnel();
                return;
            }
            if (!fromBroker) return;
            const decoded = decodePeerTcpTunnelBinaryFrameV2({
                frame: envelope.frame,
                maxHeaderBytes: config.serverRoutedMaxBinaryHeaderBytes,
                maxPayloadBytes: config.serverRoutedMaxRawPayloadBytes,
            });
            if (decoded.ok && decoded.header.tunnelId === tunnelId && decoded.header.substreamId === undefined) {
                // Byte credit is the existing positive evidence that the broker
                // admitted the application stream. Response bytes prove it too.
                // Admission expiry must not cut off an accepted long request.
                if ((decoded.header.kind === 'ack' && decoded.header.direction === 'client_to_daemon' && (decoded.header.ack ?? 0) > 0)
                    || (decoded.header.kind === 'data' && decoded.header.direction === 'daemon_to_client')) clearTimeout(admissionTimer);
                relay?.acceptEnvelope(envelope);
            }
        });
        let cleaned = false;
        function abort() { void relay?.stream.abort('request_cancelled'); }
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            clearTimeout(admissionTimer);
            signal.removeEventListener('abort', abort);
            unsubscribe();
            transport.close();
        };
        relay = createPeerTcpTunnelRelayStream({
            tunnelId,
            initialWindowBytes: PEER_TCP_TUNNEL_DEFAULT_INITIAL_WINDOW_BYTES,
            maxFrameBytes: config.serverRoutedMaxFrameBytes,
            maxDecodedPayloadBytes: config.serverRoutedMaxRawPayloadBytes,
            maxSendChunkBytes: config.serverRoutedMaxRawPayloadBytes,
            sendEncodedBinaryFrame: (frame) => send(transport, {
                v: 2, encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                scopeUserId: target.custodianAccountId,
                sender: { kind: 'user', socketId: transport.relaySocketId },
                recipient: { kind: 'machine', machineId: target.brokerMachineId }, frame,
            }),
            onRelease: cleanup,
        });
        let handedOffToResponseBody = false;
        try {
        if (signal.aborted) {
            await relay.stream.abort('request_cancelled');
            return { ok: false, error: 'request_cancelled', failureDetail: { stage: 'relay_admission' } };
        }
        signal.addEventListener('abort', abort, { once: true });
        // The signed relay grant already owns the admission window. A lost
        // OPEN/reply cannot retain this request after that window expires.
        // An ACK/data frame clears it; there is no upstream response lifetime cap.
        admissionTimer = setTimeout(() => {
            logger.warn({ module: 'provider-broker-carrier', stage: 'relay_admission', code: 'authorization_expired' });
            void relay?.stream.abort('relay_authorization_invalid');
        }, Math.max(0, authorization.relayAuthorization.payload.exp - Date.now()));
        admissionTimer.unref?.();
        send(transport, {
            v: 1, scopeUserId: target.custodianAccountId,
            sender: { kind: 'user', socketId: transport.relaySocketId },
            recipient: { kind: 'machine', machineId: target.brokerMachineId },
            frame: { v: 1, kind: 'open', open: {
                v: 1, kind: 'open', tunnelId, targetMachineId: target.brokerMachineId,
                routeKind: 'server_relay', relayAuthorization: authorization.relayAuthorization,
                supportedEncodings: [PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2],
                selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
            } },
        });
        const body = JSON.stringify(request);
        const wire = UTF8_ENCODER.encode([
            `POST ${TEAM_CREDENTIAL_EXTERNAL_PROVIDER_APPLICATION_HTTP_PATH_V1} HTTP/1.1`,
            'Host: provider-broker.internal', 'Content-Type: application/json',
            `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close', '', body,
        ].join('\r\n'));
        const written = await relay.stream.write(wire);
        if (!written.ok) {
            logger.warn({ module: 'provider-broker-carrier', stage: 'request_write', code: 'write_failed' });
            cleanup();
            return { ok: false, error: 'broker_unavailable', failureDetail: { code: 'broker_unavailable', stage: 'request_write' } };
        }
        // Content-Length terminates the HTTP request. Keep TCP's write side
        // open until the response completes; an early FIN can make the HTTP
        // application close while its Provider request is still pending.
        const iterator = relay.stream.read()[Symbol.asyncIterator]();
        let buffered = Buffer.alloc(0);
        let boundary = buffered.indexOf('\r\n\r\n');
        while (boundary < 0) {
            // The header budget bounds the header segment, which is exactly the
            // delimiter-less prefix. A response whose headers and a legal body
            // arrive coalesced in one relay chunk is not an oversized header,
            // so the budget is checked before reading more rather than against
            // whatever the transport happened to coalesce.
            if (buffered.byteLength > config.serverRoutedMaxBinaryHeaderBytes) {
                logger.warn({ module: 'provider-broker-carrier', stage: 'response_headers', code: 'headers_too_large' });
                cleanup();
                return { ok: false, error: 'upstream_unavailable', failureDetail: { stage: 'response_headers' } };
            }
            const next = await iterator.next();
            if (next.done) {
                logger.warn({ module: 'provider-broker-carrier', stage: 'response_headers', code: 'response_incomplete' });
                cleanup(); return { ok: false, error: 'upstream_unavailable', failureDetail: { stage: 'response_headers' } };
            }
            buffered = Buffer.concat([buffered, Buffer.from(next.value)]);
            boundary = buffered.indexOf('\r\n\r\n');
        }
        const headerText = buffered.subarray(0, boundary).toString('latin1');
        const lines = headerText.split('\r\n');
        const status = /^HTTP\/1\.1 (\d{3})/u.exec(lines.shift() ?? '');
        if (!status) {
            logger.warn({ module: 'provider-broker-carrier', stage: 'response_headers', code: 'status_invalid' });
            cleanup(); return { ok: false, error: 'upstream_unavailable', failureDetail: { stage: 'response_headers' } };
        }
        const statusCode = Number(status[1]);
        const headers: Record<string, string> = {};
        for (const line of lines) { const split = line.indexOf(':'); if (split > 0) headers[line.slice(0, split).toLowerCase()] = line.slice(split + 1).trim(); }
        // External clients consume the Provider's HTTP response verbatim. Only
        // broker-authored refusals use the closed Happier mapper; resource Test
        // keeps its existing closed result rather than exposing Provider bytes.
        if (statusCode >= 400 && (binding.kind === 'resource_test'
            || Object.hasOwn(headers, PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER))) {
            await relay.stream.close();
            const applicationCode = TeamCredentialBrokerApplicationFailureCodeV1Schema.safeParse(headers[PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER]);
            logger.warn({ module: 'provider-broker-carrier', stage: 'application_response',
                code: applicationCode.success ? applicationCode.data : 'application_refusal_unclassified', statusCode });
            return { ok: false, ...mapProviderBrokerApplicationFailure(statusCode, headers),
                failureDetail: { stage: 'application_response', httpStatus: statusCode,
                    ...(applicationCode.success ? { code: applicationCode.data } : {}) } };
        }
        const initial = buffered.subarray(boundary + 4);
        async function* responseBody() {
            try {
                if (headers['transfer-encoding']?.toLowerCase() !== 'chunked') {
                    if (initial.byteLength > 0) yield new Uint8Array(initial);
                    while (true) { const next = await iterator.next(); if (next.done) return; yield next.value; }
                }
                let pending = initial;
                while (true) {
                    let lineEnd = pending.indexOf('\r\n');
                    if (lineEnd < 0) {
                        const headerSegments: Buffer[] = pending.byteLength > 0 ? [pending] : [];
                        let headerBytes = pending.byteLength;
                        while (lineEnd < 0) {
                            const next = await iterator.next();
                            if (next.done) throw new Error('truncated chunk header');
                            if (next.value.byteLength === 0) continue;
                            const piece = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
                            const prevEndedWithCr = headerSegments.length > 0 && headerSegments[headerSegments.length - 1]!.at(-1) === 0x0d;
                            const splitBoundary = prevEndedWithCr && piece[0] === 0x0a;
                            const inPiece = splitBoundary ? -1 : piece.indexOf('\r\n');
                            headerSegments.push(piece);
                            headerBytes += piece.byteLength;
                            if (splitBoundary) {
                                lineEnd = headerBytes - piece.byteLength - 1;
                            } else if (inPiece >= 0) {
                                lineEnd = headerBytes - piece.byteLength + inPiece;
                            }
                        }
                        pending = Buffer.concat(headerSegments, headerBytes);
                    }
                    const sizeText = pending.subarray(0, lineEnd).toString('ascii').split(';', 1)[0];
                    const size = Number.parseInt(sizeText ?? '', 16);
                    if (!Number.isSafeInteger(size) || size < 0) throw new Error('invalid chunk header');
                    pending = pending.subarray(lineEnd + 2);
                    if (size === 0) return;
                    const needed = size + 2;
                    if (pending.byteLength < needed) {
                        const bodySegments: Buffer[] = pending.byteLength > 0 ? [pending] : [];
                        let totalBytes = pending.byteLength;
                        while (totalBytes < needed) {
                            const next = await iterator.next();
                            if (next.done) throw new Error('truncated chunk');
                            if (next.value.byteLength === 0) continue;
                            const piece = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
                            bodySegments.push(piece);
                            totalBytes += piece.byteLength;
                        }
                        pending = Buffer.concat(bodySegments, totalBytes);
                    }
                    if (pending.subarray(size, size + 2).toString('ascii') !== '\r\n') throw new Error('invalid chunk terminator');
                    yield new Uint8Array(pending.subarray(0, size));
                    pending = pending.subarray(size + 2);
                }
            } finally {
                try { await relay?.stream.close(); }
                finally { cleanup(); }
            }
        }
        handedOffToResponseBody = true;
        return { ok: true, statusCode, headers, body: responseBody() };
        } finally {
            if (!handedOffToResponseBody) cleanup();
        }
    };
}

export function createExternalProviderBrokerDispatcher(input: Readonly<{
    env: NodeJS.ProcessEnv;
    createRelayTransport: PeerTcpTunnelRelayTransportFactory;
}>): (input: Parameters<ExternalProviderBrokerDispatch>[0]) => Promise<ProviderBrokerCarrierDispatchResult> {
    const dispatch = createProviderBrokerCarrierDispatch(input);
    return async ({ request, target, signal }) => {
        return await dispatch({
            request,
            target,
            signal,
            binding: {
                v: 1,
                kind: 'external_api_key',
                teamId: request.teamId,
                resourceId: request.resourceId,
                requestId: request.requestId,
                externalApiKeyId: request.caller.keyId,
                operationId: target.operationId,
                brokerPlacementFingerprint: target.brokerPlacementFingerprint,
                assignedAccountId: request.caller.assignedAccountId,
                assignedTeamMembershipId: request.caller.assignedTeamMembershipId,
            },
        });
    };
}

export function createTeamCredentialResourceTestBrokerDispatcher(input: Readonly<{
    env: NodeJS.ProcessEnv;
    createRelayTransport: PeerTcpTunnelRelayTransportFactory;
}>): TeamCredentialResourceTestBrokerDispatch {
    const dispatch = createProviderBrokerCarrierDispatch(input);
    return async ({ actorAccountId, resourceId, expectedResourceRevision, brokerMachineId, application, source, verifiedCredentialEvidence, request: rawRequest, signal }) => {
        const request = TeamCredentialResourceTestApplicationRequestV1Schema.safeParse(rawRequest);
        if (!request.success
            || request.data.resourceId !== resourceId
            || request.data.requestId.trim().length === 0) return { ok: false, error: 'invalid_request' };
        const target = await inTx(async (tx) => {
            const resource = await tx.teamCredentialResource.findUnique({
                where: { id: resourceId },
                select: { id: true, teamId: true, custodianAccountId: true, brokerMachineId: true, brokerPoolId: true, revision: true },
            });
            if (!resource || resource.revision !== expectedResourceRevision
                || request.data.teamId !== resource.teamId) return null;
            const broker = await admitTeamCredentialBrokerMachineForResourceInTx(tx, { resource, brokerMachineId });
            if (!broker.ok) return null;
            return {
                teamId: resource.teamId,
                custodianAccountId: resource.custodianAccountId,
                brokerMachineId,
            };
        });
        if (!target) return { ok: false, error: 'policy_denied' };
        return await dispatch({
            request: request.data,
            target,
            signal,
            binding: {
                v: 1,
                kind: 'resource_test',
                teamId: target.teamId,
                resourceId,
                requestId: request.data.requestId,
                actorAccountId,
                expectedResourceRevision,
                application,
                source,
                ...(verifiedCredentialEvidence && verifiedCredentialEvidence.length > 0
                    ? { verifiedCredentialEvidence: { v: 1 as const, evidence: [...verifiedCredentialEvidence] } }
                    : {}),
            },
        });
    };
}
