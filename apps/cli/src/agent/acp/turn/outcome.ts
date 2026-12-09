import type { StopReason } from '@agentclientprotocol/sdk/unstable';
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

/**
 * Decides whether a turn the Agent answered continues with one more prompt to the same session;
 * resolves to that prompt, or null to settle the turn on `outcome`.
 */
export type AcpFailedTurnContinuationDecider = (input: Readonly<{ outcome: AcpTurnOutcome }>) => Promise<string | null>;
