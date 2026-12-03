import type {
  ActionExecutorContext,
  MachineLiveStreamCapsV1,
  MachineLiveStreamCaptureSourceV1,
  MachineLiveStreamControlSidebandV1,
  MachineLiveStreamControlV1,
  MachineLiveStreamFrameV1,
  MachineLiveStreamReceiptV1,
  MachineLiveStreamStartRequestV1,
  PeerMediationObservabilityEventKindV1,
} from '@happier-dev/protocol';
import { PEER_MEDIATION_RECEIPTS } from '@happier-dev/protocol/machines/peer/mediation/receipts';

import type { MachineLiveStreamCaptureRegistry } from './captureRegistry';

/**
 * Canonical close-reason contract for capture sessions.
 *
 * A capture session signals why it ended through the `reasonCode` on its
 * terminal receipt. This is the single seam where those free-string reason
 * codes are mapped into the distinct PMS-9 observability close kind, so a clean
 * end-of-stream reads as `flow.closed`, an upstream/source abort as
 * `flow.aborted`, and every other terminal signal (cap breach, lease expiry,
 * capture failure, unknown) stays `flow.errored`.
 *
 * Concrete capture sources (e.g. the simulator scrcpy/helper adapters) own the
 * reason strings they emit; this contract is what the relay maps them into.
 * Keeping it here — at the adapter seam — means there is exactly one taxonomy
 * shared by the producer (capture sources) and the consumer (relay terminator),
 * rather than a magic-string set buried in the relay.
 */
export const CAPTURE_CLEAN_CLOSE_TERMINAL_REASON_CODES: ReadonlySet<string> = new Set([
  'android_scrcpy_raw_stream_ended',
  'capture_stopped',
  'capture_complete',
  'end_of_stream',
  'stream_complete',
]);

export const CAPTURE_ABORT_TERMINAL_REASON_CODES: ReadonlySet<string> = new Set([
  'android_scrcpy_raw_stream_unavailable',
  'upstream_abort',
  'downstream_abort',
  'capture_source_unavailable',
]);

/**
 * Map a capture-originated terminal receipt `reasonCode` into the distinct
 * observability close kind it deserves. The reason itself still travels verbatim
 * in `data.reasonCode`; this only resolves the lifecycle kind.
 */
export function classifyCaptureTerminalCloseKind(
  reasonCode: string | undefined,
): PeerMediationObservabilityEventKindV1 {
  if (reasonCode && CAPTURE_CLEAN_CLOSE_TERMINAL_REASON_CODES.has(reasonCode)) return 'flow.closed';
  if (reasonCode && CAPTURE_ABORT_TERMINAL_REASON_CODES.has(reasonCode)) return 'flow.aborted';
  return 'flow.errored';
}

export type MachineLiveStreamFrameOfferResult = Readonly<
  { ok: true } | { ok: false; reasonCode: string }
>;

export type MachineLiveStreamControlApplyResult = Readonly<
  { ok: true } | { ok: false; reasonCode: string }
>;

export type MachineLiveStreamCaptureSession = Readonly<{
  stop: () => void | Promise<void>;
  applyControl?: (control: MachineLiveStreamControlV1) => MachineLiveStreamControlApplyResult;
  applySidebandControl?: (control: MachineLiveStreamControlSidebandV1) => MachineLiveStreamControlApplyResult;
}>;

export type MachineLiveStreamCaptureStartInput = Readonly<{
  signal?: AbortSignal;
  /** Host-verified RPC authority, never a field from the public start request. */
  callerAuthority?: ActionExecutorContext['authority'];
  streamId: string;
  streamFamily: string;
  sourceMachineId: string;
  targetMachineId: string;
  caps: MachineLiveStreamCapsV1;
  startRequest: MachineLiveStreamStartRequestV1;
  startedAtMs: number;
  expiresAtMs: number;
  nowMs: () => number;
  getFramePayloadByteLimit?: (frame: MachineLiveStreamFrameV1) => number | undefined;
  offerFrame: (frame: MachineLiveStreamFrameV1) => MachineLiveStreamFrameOfferResult;
  applyControl: (control: MachineLiveStreamControlV1) => MachineLiveStreamControlApplyResult;
  emitReceipt: (receipt: MachineLiveStreamReceiptV1) => void;
}>;

export type MachineLiveStreamCaptureStartResult = Readonly<
  | { ok: true; session: MachineLiveStreamCaptureSession; sourceCapabilities?: MachineLiveStreamCaptureSourceV1 }
  | Extract<import('@happier-dev/protocol/machines/peer/mediation/stream/relayStartRpcV1').DaemonMachineLiveStreamRelayStartResponseV1['result'], { ok: false }>
>;

export type MachineLiveStreamCaptureAdapter = Readonly<{
  start: (input: MachineLiveStreamCaptureStartInput) => Promise<MachineLiveStreamCaptureStartResult>;
}>;

export function createDaemonMachineLiveStreamCaptureAdapter(
  registry?: MachineLiveStreamCaptureRegistry,
): MachineLiveStreamCaptureAdapter {
  if (registry) {
    return {
      start: async (input) => {
        const source = registry.resolve({ sourceId: input.startRequest.sourceId, streamFamily: input.streamFamily });
        if (!source.ok) {
          return {
            ok: false,
            reasonCode: source.diagnostic.reasonCode,
          };
        }
        const selected = source.source;
        const authorization = input.startRequest.authorization?.payload;
        const sourceOccurrenceId = authorization?.v === 2
          ? authorization.personalSourceAdmission.sourceOccurrenceId : input.startRequest.sourceOccurrenceId;
        if (sourceOccurrenceId !== undefined && sourceOccurrenceId !== selected.sourceOccurrenceId) {
          return { ok: false, reasonCode: 'capture_source_unavailable' };
        }
        let session: MachineLiveStreamCaptureSession | null = null;
        let stopped = false;
        const stop = async () => {
          if (stopped) return;
          stopped = true;
          selected.retirementSignal?.removeEventListener('abort', retire);
          await session?.stop();
        };
        const retire = () => {
          input.emitReceipt({ v: 1, id: PEER_MEDIATION_RECEIPTS.streamPaused, streamId: input.streamId,
            routeKind: input.startRequest.routeKind, flowKind: 'live_stream', terminal: true,
            terminalOutcome: 'stopped', reasonCode: 'capture_source_unavailable' });
          void stop().catch(() => undefined);
        };
        selected.retirementSignal?.addEventListener('abort', retire, { once: true });
        let result: Awaited<ReturnType<MachineLiveStreamCaptureAdapter['start']>>;
        try {
          result = await selected.adapter.start({ ...input,
            offerFrame: frame => stopped || selected.retirementSignal?.aborted
              ? { ok: false, reasonCode: 'capture_source_unavailable' } : input.offerFrame(frame),
          });
        } catch (error) { await stop(); throw error; }
        if (!result.ok) { await stop(); return result; }
        session = result.session;
        if (stopped || selected.retirementSignal?.aborted) {
          await session.stop();
          return { ok: false, reasonCode: 'capture_source_unavailable' };
        }
        // Facts and lifetime come from the exact admitted occurrence, never a second lookup.
        return { ok: true, session: { ...session, stop }, sourceCapabilities: selected.capabilities };
      },
    };
  }
  return unavailableMachineLiveStreamCaptureAdapter;
}

export const unavailableMachineLiveStreamCaptureAdapter: MachineLiveStreamCaptureAdapter = {
  start: async () => ({
    ok: false,
    reasonCode: 'capture_unavailable',
  }),
};
