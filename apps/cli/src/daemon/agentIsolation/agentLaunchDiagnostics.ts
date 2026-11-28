import { redactBugReportSensitiveText, trimBugReportTextToMaxBytes } from '@happier-dev/protocol/bugs/reports/redaction';
import type { SpawnFailure } from '@/processes/spawnFailure/classifySpawnFailure';

/** Mirrors `SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH` without pulling the protocol Zod barrel into the `agent-launch` leaf. */
export const AGENT_LAUNCH_DIAGNOSTIC_PREVIEW_MAX_LENGTH = 2_000;

export type AgentLaunchFailureStage = 'prepare' | 'exec' | 'child_exit' | 'stdin' | 'stdout' | 'stderr' | 'caller_cancelled';
export type AgentLaunchFailure = Readonly<{
  stage: AgentLaunchFailureStage;
  errno?: SpawnFailure['errno'];
  /** Typed machine code of a failure before exec; never a message. */
  code?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
}>;

/** Only closed stage/termination facts and redacted stderr cross the RunAs boundary. */
export class AgentLaunchDiagnosticError extends Error {
  readonly code: 'agent_launch_failed' | 'agent_launch_cancelled';
  readonly stage: AgentLaunchFailureStage;
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderrPreview: string;

  constructor(failure: AgentLaunchFailure, tail = '') {
    const code = failure.stage === 'caller_cancelled' ? 'agent_launch_cancelled' : 'agent_launch_failed';
    const heading = `${code} stage=${failure.stage}`
      + (failure.errno ? ` errno=${failure.errno}` : '')
      + (failure.code ? ` code=${failure.code}` : '')
      + (failure.exitCode !== undefined ? ` exitCode=${failure.exitCode}` : '')
      + (failure.signal !== undefined ? ` signal=${failure.signal ?? 'none'}` : '');
    // The existing TURN-FAIL preview is the containing budget. Reserve its
    // heading and newline so the transport's retained tail keeps the stage.
    const preview = tail ? redactBugReportSensitiveText(tail).trim() : '';
    const message = heading + (preview ? `: ${trimBugReportTextToMaxBytes(preview,
      AGENT_LAUNCH_DIAGNOSTIC_PREVIEW_MAX_LENGTH - Buffer.byteLength(heading) - 3)}` : '');
    super(message);
    this.code = code;
    this.stage = failure.stage;
    this.exitCode = failure.exitCode;
    this.signal = failure.signal;
    this.stderrPreview = message;
  }
}

/** Only the pre-acceptance shim's fixed exec failure line is projected from PTY output. */
export function readAgentLaunchTerminalExecFailure(output: string) {
  const match = /^agent_launch_failed stage=exec(?: errno=(E[A-Z0-9_]+))?\r?$/mu.exec(output);
  if (!match) return undefined;
  return {
    ok: false as const,
    errorCode: 'agent_launch_failed' as const,
    error: 'agent_launch_failed',
    details: { phase: 'exec' as const, ...(match[1] ? { errno: match[1] } : {}) },
  };
}
