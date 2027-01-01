import type { StopReason } from '@agentclientprotocol/sdk';
import type { AgentTurnCompletedStopReason, AgentTurnOutcome } from '@/agent/core/AgentBackend';

export type AcpTurnCompletedStopReason = Extract<StopReason, AgentTurnCompletedStopReason>;

export type AcpTurnOutcome = AgentTurnOutcome;

/**
 * Decides whether a turn the provider answered continues with one more prompt to the same session;
 * resolves to that prompt, or null to settle the turn on `outcome`.
 */
export type AcpFailedTurnContinuationDecider = (input: Readonly<{ outcome: AcpTurnOutcome }>) => Promise<string | null>;
