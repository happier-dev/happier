import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { MachineLiveStreamDecodedEnvelopeV1Schema, MachineLiveStreamRelayEnvelopeV1Schema, type MachineLiveStreamRelayEnvelopeV1, type MachineLiveStreamWireEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { MachineLiveStreamPayloadErrorV1, openMachineLiveStreamEnvelopeV1, sealMachineLiveStreamEnvelopeV1, type MachineLiveStreamContentV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/payloadV1';

/** Material currentness belongs to the exact Machine read, not the socket lifetime. */
export type ResolvedMachineLiveStreamContent = MachineLiveStreamContentV1 & Readonly<{ isCurrent?: () => boolean }>;

type SensitiveEnvelopeRoute = Readonly<{
    v: 1;
    sourceMachineId: string;
    targetMachineId: string;
    viewerSocketId?: string;
    streamId: string;
}>;

const publicRelayAnswer = answerReader(MachineLiveStreamRelayEnvelopeV1Schema);

function peekSensitiveRoute(raw: unknown): Readonly<{
    sensitive: boolean;
    route?: SensitiveEnvelopeRoute;
}> {
    if (!raw || typeof raw !== 'object') return { sensitive: false };
    const record = raw as Record<string, unknown>;
    const message = record.message;
    if (!message || typeof message !== 'object') return { sensitive: false };
    const msg = message as Record<string, unknown>;
    if (msg.kind !== 'frame' && msg.kind !== 'sideband_control') return { sensitive: false };
    const inner = msg.kind === 'frame' ? msg.frame : msg.control;
    const streamId = inner && typeof inner === 'object' ? (inner as Record<string, unknown>).streamId : undefined;
    if (
        record.v === 1
        && typeof record.sourceMachineId === 'string' && record.sourceMachineId.length > 0
        && typeof record.targetMachineId === 'string' && record.targetMachineId.length > 0
        && typeof streamId === 'string' && streamId.length > 0
        && (record.viewerSocketId === undefined || (typeof record.viewerSocketId === 'string' && record.viewerSocketId.length > 0))
    ) {
        return {
            sensitive: true,
            route: {
                v: 1,
                sourceMachineId: record.sourceMachineId,
                targetMachineId: record.targetMachineId,
                ...(typeof record.viewerSocketId === 'string' ? { viewerSocketId: record.viewerSocketId } : {}),
                streamId,
            },
        };
    }
    return { sensitive: true };
}

/** One framing owner for active and explicitly scoped viewer sockets. No keys live here. */
export function createMachineLiveStreamSocketTransport(input: Readonly<{
    emit: (wire: MachineLiveStreamWireEnvelopeV1) => void;
    deliver: (decoded: MachineLiveStreamRelayEnvelopeV1) => void;
    resolveContent: (sourceMachineId: string) => Promise<ResolvedMachineLiveStreamContent>;
    isCurrent: () => boolean;
    onError: (error: MachineLiveStreamPayloadErrorV1 | AccountModeDowngradeUnverifiedError) => void;
}>) {
    let receiving: Promise<void> | null = null;
    let sending: Promise<void> | null = null;
    function reject(error: unknown, route?: SensitiveEnvelopeRoute) {
        if (!input.isCurrent()) return;
        const typed = error instanceof MachineLiveStreamPayloadErrorV1 || error instanceof AccountModeDowngradeUnverifiedError
            ? error : new MachineLiveStreamPayloadErrorV1('stream_encryption_mode_unavailable');
        input.onError(typed);
        if (!route) return;
        const stopped = {
            v: 1 as const,
            sourceMachineId: route.sourceMachineId,
            targetMachineId: route.targetMachineId,
            ...(route.viewerSocketId ? { viewerSocketId: route.viewerSocketId } : {}),
            message: {
                kind: 'control' as const,
                control: {
                    v: 1 as const,
                    streamId: route.streamId,
                    kind: 'stop' as const,
                    reasonCode: typed.code,
                },
            },
        } satisfies MachineLiveStreamRelayEnvelopeV1;
        input.emit(stopped);
        input.deliver(stopped);
    }
    function send(raw: MachineLiveStreamRelayEnvelopeV1): void {
        const peek = peekSensitiveRoute(raw);
        if (peek.sensitive) {
            const route = peek.route;
            if (!route) { reject(new MachineLiveStreamPayloadErrorV1('stream_payload_invalid')); return; }
            const task = (sending ?? Promise.resolve()).then(async () => {
                if (!input.isCurrent()) return;
                const content: ResolvedMachineLiveStreamContent = await input.resolveContent(route.sourceMachineId);
                if (content.isCurrent?.() === false) return;
                // `sealMachineLiveStreamEnvelopeV1` validates the decoded envelope once.
                const sealed = await sealMachineLiveStreamEnvelopeV1(raw, content);
                if (!sealed.ok) {
                    reject(new MachineLiveStreamPayloadErrorV1(sealed.code), sealed.code === 'stream_payload_invalid' ? undefined : route);
                    return;
                }
                if (input.isCurrent() && content.isCurrent?.() !== false) input.emit(sealed.value);
            }).catch((error: unknown) => reject(error, route));
            sending = task;
            void task.then(() => { if (sending === task) sending = null; });
            return;
        }
        const parsed = MachineLiveStreamDecodedEnvelopeV1Schema.safeParse(raw);
        if (!parsed.success) { reject(new MachineLiveStreamPayloadErrorV1('stream_payload_invalid')); return; }
        const wire = parsed.data as MachineLiveStreamWireEnvelopeV1;
        if (!sending) {
            if (input.isCurrent()) input.emit(wire);
            return;
        }
        const task = sending.then(() => {
            if (input.isCurrent()) input.emit(wire);
        }).catch((error: unknown) => reject(error));
        sending = task;
        void task.then(() => { if (sending === task) sending = null; });
    }
    function receive(raw: unknown): void {
        const peek = peekSensitiveRoute(raw);
        if (peek.sensitive) {
            const route = peek.route;
            if (!route) { reject(new MachineLiveStreamPayloadErrorV1('stream_payload_invalid')); return; }
            const task = (receiving ?? Promise.resolve()).then(async () => {
                if (!input.isCurrent()) return;
                const content: ResolvedMachineLiveStreamContent = await input.resolveContent(route.sourceMachineId);
                if (content.isCurrent?.() === false) return;
                // `openMachineLiveStreamEnvelopeV1` validates the wire envelope once.
                const opened = await openMachineLiveStreamEnvelopeV1(raw, content);
                if (!opened.ok) {
                    reject(new MachineLiveStreamPayloadErrorV1(opened.code), opened.code === 'stream_payload_invalid' ? undefined : route);
                    return;
                }
                if (input.isCurrent() && content.isCurrent?.() !== false) input.deliver(opened.value);
            }).catch((error: unknown) => reject(error, route));
            receiving = task;
            void task.then(() => { if (receiving === task) receiving = null; });
            return;
        }
        const parsed = publicRelayAnswer.safeParse(raw);
        if (!parsed.success) { reject(new MachineLiveStreamPayloadErrorV1('stream_payload_invalid')); return; }
        const decoded = parsed.data as MachineLiveStreamRelayEnvelopeV1;
        if (!receiving) {
            if (input.isCurrent()) input.deliver(decoded);
            return;
        }
        const task = receiving.then(() => {
            if (input.isCurrent()) input.deliver(decoded);
        }).catch((error: unknown) => reject(error));
        receiving = task;
        void task.then(() => { if (receiving === task) receiving = null; });
    }
    return { send, receive };
}
