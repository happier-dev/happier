import { decodeBase64 } from '@/encryption/base64';
import { isMachineLiveStreamTerminalReceiptV1, MachineLiveStreamReceiptV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/receipts';
import type { MachineLiveStreamRelayEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import {
    MACHINE_VITALS_STREAM_FAMILY, MACHINE_VITALS_STREAM_SOURCES, MachineVitalsStreamUpdateV1Schema,
    type MachineVitalsStreamUpdateV1,
} from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';

import { randomUUID } from '@/platform/randomUUID';
import { decodeUTF8 } from '@/encryption/text';
import { getReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import {
    captureServerCredentialAccountScopeLifetime,
    readBoundServerCredentials,
    resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { resolveServerScopedMachineLiveStreamRelaySocket } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket';
import { resolveMachineDaemonReadServerId } from '../useMachineDaemonReadTarget';
import { createMachineLiveStreamGrantRenewal, openMachineLiveStreamRelayClient, type MachineLiveStreamRelayClientInput } from '../peer/mediation/stream/relayClient';
import { requestMachineLiveStreamSourceAdmission } from '../peer/mediation/stream/sourceAdmission';
import type { MachineVitalsReadInput } from './machineRpc';

type StreamOutcome = Readonly<{ kind: 'closed' | 'unsupported'; reasonCode: string }>;

function isUnsupportedVitalsStreamReason(reason: string): boolean {
    return reason === 'capture_source_unavailable' || reason === 'live_stream_relay_start_unavailable'
        || reason === 'stream_unsupported' || reason === 'server_relay_disabled' || reason === 'relay_cap_missing'
        || reason === 'agent_isolation_unavailable' || reason === 'computer_display_unavailable';
}

export async function openMachineVitalsStream(input: MachineVitalsReadInput & Readonly<{
    onDispatched(): void;
    onUpdate(update: MachineVitalsStreamUpdateV1): void;
}>): Promise<StreamOutcome> {
    const { machineId, signal } = input;
    // The Demo has no computer to stream from: its recorded figures answer the finite read.
    if (isDemoRuntimeInstalled()) return { kind: 'unsupported', reasonCode: DEMO_UNAVAILABLE };
    const resolution = await resolveServerCredentialAccountScope(resolveMachineDaemonReadServerId(input.serverId));
    if (signal?.aborted) return { kind: 'closed', reasonCode: 'viewer_closed' };
    if (resolution.kind !== 'bound' || (input.expectedAccountId && input.expectedAccountId !== resolution.scope.accountId)) {
        return { kind: 'closed', reasonCode: 'grant_missing' };
    }
    const account = captureServerCredentialAccountScopeLifetime(resolution);
    if (!account.isCurrent()) return { kind: 'closed', reasonCode: 'grant_missing' };
    const openCredentials = readBoundServerCredentials(resolution);
    const sourceId = MACHINE_VITALS_STREAM_SOURCES[input.view];
    const [transportOutcome, featuresOutcome, sourceAdmissionOutcome] = await Promise.allSettled([
        resolveServerScopedMachineLiveStreamRelaySocket({
            machineId, serverId: account.scope.serverId, accountLifetime: account, signal,
        }),
        getReadyServerFeatures({
            serverId: account.scope.serverId,
            signal,
        }).catch(() => null),
        requestMachineLiveStreamSourceAdmission({
            serverId: account.scope.serverId,
            accountId: account.scope.accountId,
            sourceMachineId: machineId,
            streamFamily: MACHINE_VITALS_STREAM_FAMILY,
            sourceId,
            signal,
        }),
    ]);
    if (transportOutcome.status === 'rejected') {
        return { kind: 'closed', reasonCode: signal?.aborted ? 'viewer_closed' : 'live_stream_relay_start_failed' };
    }
    const transport = transportOutcome.value;
    const viewerSocketId = transport.socketId;
    if (signal?.aborted || !account.isCurrent() || !viewerSocketId) {
        await transport.disconnect().catch(() => undefined);
        return { kind: 'closed', reasonCode: 'viewer_closed' };
    }
    if (sourceAdmissionOutcome.status === 'rejected') {
        await transport.disconnect().catch(() => undefined);
        return { kind: 'closed', reasonCode: 'live_stream_relay_start_failed' };
    }
    const sourceAdmissionResult = sourceAdmissionOutcome.value;
    if (!sourceAdmissionResult.ok) {
        await transport.disconnect().catch(() => undefined);
        return {
            kind: isUnsupportedVitalsStreamReason(sourceAdmissionResult.reasonCode) ? 'unsupported' : 'closed',
            reasonCode: sourceAdmissionResult.reasonCode,
        };
    }
    const serverFeatures = featuresOutcome.status === 'fulfilled' ? featuresOutcome.value : null;

    const streamId = randomUUID();
    const send = (message: MachineLiveStreamRelayEnvelopeV1['message']) => transport.sendEnvelope({
        v: 1, sourceMachineId: machineId, targetMachineId: machineId, viewerSocketId, message,
    });
    const controller = new AbortController();
    const client: MachineLiveStreamRelayClientInput = {
        serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
        sourceMachineId: machineId, targetMachineId: machineId, viewerSocketId, streamId,
        streamFamily: MACHINE_VITALS_STREAM_FAMILY, sourceId,
        caps: {}, signal: controller.signal,
    };
    let finish!: (outcome: StreamOutcome) => void;
    const completed = new Promise<StreamOutcome>(resolve => { finish = resolve; });
    let ended = false;
    const close = (reasonCode: string, kind: StreamOutcome['kind'] = 'closed') => {
        if (ended) return;
        ended = true;
        controller.abort();
        renewal.close();
        finish({ kind, reasonCode });
    };
    const renewal = createMachineLiveStreamGrantRenewal(client, startRequest => send({ kind: 'renew', startRequest }),
        reasonCode => close(reasonCode));
    const stopObservingSocket = transport.onSocketIdChange(() => {
        if (transport.socketId !== viewerSocketId) close('viewer_socket_disconnected');
    });
    const stopListening = transport.onEnvelope(({ sourceMachineId, targetMachineId, message }) => {
        if (ended || sourceMachineId !== machineId || targetMachineId !== machineId) return;
        if (message.kind === 'control' && message.control.streamId === streamId) {
            const { control } = message;
            if (control.kind === 'grant_expiring') renewal.schedule(control.expiresAtMs);
            if (control.kind === 'stop' || control.kind === 'grant_refresh_denied' || control.kind === 'cap_exceeded') {
                close(control.reasonCode ?? 'stream_stopped');
            }
        } else if (message.kind === 'receipt') {
            const receipt = MachineLiveStreamReceiptV1Schema.safeParse(message.receipt);
            if (receipt.success && receipt.data.streamId === streamId && isMachineLiveStreamTerminalReceiptV1(receipt.data)) {
                close(receipt.data.reasonCode ?? 'stream_stopped');
            }
        } else if (message.kind === 'frame' && message.frame.streamId === streamId && message.frame.payloadKind === 'metadata') {
            let value: unknown;
            try { value = JSON.parse(decodeUTF8(decodeBase64(message.frame.payloadBase64))); }
            catch { close('invalid_response'); return; }
            const update = MachineVitalsStreamUpdateV1Schema.safeParse(value);
            if (!update.success) { close('invalid_response'); return; }
            send({ kind: 'control', control: { v: 1, kind: 'ack', streamId, nextSequence: message.frame.sequence + 1 } });
            input.onUpdate(update.data);
        }
    });
    const onAbort = () => close('viewer_closed');
    signal?.addEventListener('abort', onAbort, { once: true });
    const accountRetirement = account.onRetire(onAbort);
    const opening = openMachineLiveStreamRelayClient({
        ...client,
        ...(openCredentials ? { credentials: openCredentials } : {}),
        serverFeatures,
        sourceAdmission: sourceAdmissionResult.sourceAdmission,
        onAuthorized: request => {
            if (ended) return;
            if (request.authorization) renewal.schedule(request.authorization.payload.exp);
            input.onDispatched();
        },
    });
    void opening.then(result => {
        if (result.ok) return;
        const reason = result.reasonCode;
        // Older daemons send unknown source families through Computer admission.
        // A missing Desktop or requester isolation there says nothing about Vitals access.
        close(reason, isUnsupportedVitalsStreamReason(reason) ? 'unsupported' : 'closed');
    }, () => close('live_stream_relay_start_failed'));
    try {
        return await completed;
    } finally {
        stopObservingSocket();
        signal?.removeEventListener('abort', onAbort);
        accountRetirement.dispose();
        // Observe late admission on the original transport and stop it before releasing the socket.
        void opening.then(result => {
            if (result.ok) send({ kind: 'control', control: { v: 1, kind: 'stop', streamId, reasonCode: 'viewer_closed' } });
        }).catch(() => {}).finally(() => {
            stopListening();
            void transport.disconnect().catch(() => {});
        });
    }
}
