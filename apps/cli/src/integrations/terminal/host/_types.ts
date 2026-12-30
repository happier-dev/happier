import type {
  TerminalHostAdapter as AgentTerminalHostAdapter,
  TerminalHostKind,
  TerminalHostHandle,
  TerminalHostPreference,
} from '@happier-dev/agents';
import type { AgentTerminalHostResolutionReason } from '@happier-dev/plugin-sdk/agents/runtime';
import type { TerminalLaunchSpec } from '@/terminal/host/launchSpec';

export type TerminalHostNativeLaunch = Readonly<{
  workingDirectory: string;
  spawnArgv: readonly string[];
  spawnEnv: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
  isolatedEnv: boolean;
  windowsVerbatimArguments?: boolean;
  stdinPreamble?: Uint8Array;
  requiredFiles?: readonly string[];
}>;

export type TerminalHostProcessObservation = Readonly<{ pid: number; argv: readonly string[] }>;

/** Host-private prepared native invocation; never exposed through the plugin SDK. */
export type TerminalHostAdapter = Omit<AgentTerminalHostAdapter, 'createOrAttachHost'> & Readonly<{
  /** Host transport declaration, not an SDK capability or another authorization. */
  nativePreambleTransport?: 'pty';
  observesHeldReplacementExit?: true;
  /** `interruptTurn` writes exactly one Escape key to the live Agent (verified for this host). */
  interruptSendsEscape?: true;
  /** Drop an ended program's retained host record without affecting a live program. */
  releaseEndedHost?(handle: TerminalHostHandle): Promise<void>;
  /** Positive observations only: missing processes never prove native exit. */
  captureProcessObservations?(handle: TerminalHostHandle): Promise<readonly TerminalHostProcessObservation[] | null>;
  createOrAttachHost(opts: Parameters<AgentTerminalHostAdapter['createOrAttachHost']>[0] & Readonly<{
    preparedLaunch?: TerminalLaunchSpec;
    /** Host-only final authorization, invoked only when a new process is required. */
    prepareLaunch?(): Promise<TerminalHostNativeLaunch>;
    onReplacementExit?(exit: Readonly<{ exitCode: number | null; signal: number | null }>): Promise<void>;
    gracefulRootExitGraceMs?: number;
    windowsVerbatimArguments?: boolean;
    requiredFiles?: readonly string[];
  }>): ReturnType<AgentTerminalHostAdapter['createOrAttachHost']>;
}>;

export type {
  TerminalHostAttachMetadata,
  TerminalHostHandle,
  TerminalHostKind,
  TerminalHostPreference,
  TerminalInputState,
} from '@happier-dev/agents';

export type TerminalHostResolverPlatform = Readonly<{
  os: NodeJS.Platform;
  arch: NodeJS.Architecture;
}>;

export type TerminalHostResolutionReason = AgentTerminalHostResolutionReason;

export type TerminalHostResolution =
  | Readonly<{
      status: 'resolved';
      adapter: TerminalHostAdapter;
      reason: TerminalHostResolutionReason;
    }>
  | Readonly<{
      status: 'disabled';
      reason: TerminalHostResolutionReason;
      message: string;
    }>;

export type ResolveTerminalHostParams = Readonly<{
  /** Launch preference or the kind already bound to a retained Session. */
  preference: TerminalHostPreference | Pick<TerminalHostHandle, 'kind'>;
  managedTarget?: boolean;
  platform: TerminalHostResolverPlatform;
  adapters: Readonly<Partial<Record<TerminalHostKind, TerminalHostAdapter>>>;
  tmuxAvailable: boolean;
  zellijAvailable: boolean;
  zellijUnavailableMessage?: string;
}>;
