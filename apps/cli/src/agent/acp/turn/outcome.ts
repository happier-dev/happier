import type { StopReason } from '@agentclientprotocol/sdk';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';

export type AcpTurnCompletedStopReason = Extract<
  StopReason,
  'end_turn' | 'max_tokens' | 'max_turn_requests'
>;

/** A terminal failure the Agent projected from the prompt response's native evidence. */
type AcpTurnProjectedDiagnostic = { diagnostic?: PluginDiagnosticData };

export type AcpTurnOutcome =
  | ({ kind: 'completed'; stopReason: AcpTurnCompletedStopReason } & AcpTurnProjectedDiagnostic)
  | { kind: 'aborted'; stopReason: Extract<StopReason, 'cancelled'> }
  | ({ kind: 'refused'; stopReason: Extract<StopReason, 'refusal'>; error?: Error } & AcpTurnProjectedDiagnostic)
  | { kind: 'unknown'; stopReason: string }
  | { kind: 'failed'; error: Error }
  | { kind: 'timed_out'; capMs: number };
