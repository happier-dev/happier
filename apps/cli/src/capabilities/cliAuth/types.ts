import type { AgentCliAuthStatusV1 } from '@happier-dev/plugin-sdk/agents/runtime';

export type CliAuthState = AgentCliAuthStatusV1['state'];

export type CliAuthMethod = NonNullable<AgentCliAuthStatusV1['method']>;

export type CliAuthReason = NonNullable<AgentCliAuthStatusV1['reason']>;

export type CliAuthSource = NonNullable<AgentCliAuthStatusV1['source']>;

export type CliAuthStatus = AgentCliAuthStatusV1 & Readonly<{
  checkedAt: number;
}>;

export type CliAuthStatusDraft = AgentCliAuthStatusV1;

/** Host-private placement for a native probe; never passed to Agent callbacks. */
export type CliAuthNativeExecution = Readonly<{
  agentIsolation: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
  cwd: string;
  processEnv: NodeJS.ProcessEnv;
  signal: AbortSignal;
}>;

export type CliAuthSpec = Readonly<{
  binaryNames: ReadonlyArray<string>;
  /**
   * Absent legacy/external declarations are intentionally unsafe. The value is
   * derived from the strict manifest auth facts, never from an Agent parser.
   */
  isSafeForBackgroundChecks: boolean;
  /** Local credentials can change independently of the Agent and cannot authorize its launch. */
  observesLocalCredentials?: true;
  /** The Agent's own declaration (see AgentCliAuthContributionV1.worksWithoutSignIn). */
  worksWithoutSignIn?: true;
  /** The Agent's declared on-disk sign-in state (see AgentCliAuthContributionV1.signInState). */
  signInState?: Readonly<{ paths: readonly string[]; platforms: readonly NodeJS.Platform[] }>;
  detectAuthStatus?: (args: Readonly<{
    resolvedPath: string;
    /** Host-private final child environment; never forwarded to Agent callbacks. */
    processEnv?: NodeJS.ProcessEnv;
    cwd?: string;
    nativeExecution?: CliAuthNativeExecution;
    sessionSource?: 'cloud';
    /** The start belongs to a guest of this computer, not to its owner. */
    guestStart?: true;
    /** Host-owned containing probe budget; never exposed to Agent callbacks. */
    timeoutMs?: number;
  }>) => Promise<CliAuthStatusDraft>;
  /** The declared sign-in arguments as the installed version needs them. */
  resolveLoginArgs?: (input: Readonly<{ args: readonly string[]; processEnv: NodeJS.ProcessEnv; cwd?: string }>) => Promise<readonly string[]>;
}>;
