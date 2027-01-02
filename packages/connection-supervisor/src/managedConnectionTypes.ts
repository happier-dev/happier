export type ManagedConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'online'
  | 'offline'
  | 'auth_failed'
  | 'shutting_down';

export type ManagedConnectionReason =
  | 'initial_connect'
  | 'transport_disconnect'
  | 'server_unreachable'
  | 'server_restarting'
  | 'auth_invalid'
  | 'intentional_shutdown'
  | 'runtime_missing'
  | 'probe_failed'
  | 'manual_disconnect'
  | null;

export type ReadinessRetryLaterReason = Extract<ManagedConnectionReason, 'server_restarting' | 'probe_failed'>;

/** Safe producer metadata retained while an endpoint is unavailable. */
export type ManagedConnectionFailure = Readonly<{
  code: string;
  reason?: string;
  retryable: boolean;
  status?: number;
}>;

export type ManagedConnectionState = Readonly<{
  phase: ManagedConnectionPhase;
  reason: ManagedConnectionReason;
  attempt: number;
  nextRetryAt: number | null;
  lastConnectedAt: number | null;
  lastDisconnectedAt: number | null;
  lastErrorMessage: string | null;
  failure?: ManagedConnectionFailure;
}>;

export type TransportDisconnectEvent = Readonly<{
  intentional?: boolean;
  reason?: string | null;
  error?: unknown;
}>;

export interface ManagedConnectionTransport {
  connect(): Promise<void>;
  disconnect(params?: { intentional?: boolean }): Promise<void>;
  destroy(): Promise<void>;
  isConnected(): boolean;
  onConnected(listener: () => void): () => void;
  onDisconnected(listener: (event: TransportDisconnectEvent) => void): () => void;
  onError(listener: (error: unknown) => void): () => void;
}

export type ReadinessProbeResult =
  | Readonly<{ status: 'ready' }>
  | Readonly<{ status: 'server_unreachable'; errorMessage?: string; failure?: ManagedConnectionFailure }>
  | Readonly<{ status: 'auth_failed'; statusCode?: number; reasonCode?: string; errorMessage?: string }>
  | Readonly<{ status: 'retry_later'; retryAfterMs?: number; errorMessage?: string; reason?: ReadinessRetryLaterReason }>;

export type ManagedProbeReportScope = Readonly<{
  generation: number;
}>;

export type ManagedConnectionContext = Readonly<{
  state: ManagedConnectionState;
}>;

export type ManagedConnectionDisconnectContext = Readonly<{
  state: ManagedConnectionState;
  event: TransportDisconnectEvent;
}>;

export type ManagedConnectionAuthFailureContext = Readonly<{
  state: ManagedConnectionState;
  probe: Extract<ReadinessProbeResult, { status: 'auth_failed' }>;
}>;

export type ManagedConnectionReconnectContext = Readonly<{
  attempt: number;
  state: ManagedConnectionState;
}>;

export interface ManagedConnectionTimingPolicy {
  initialFastRetryDelayMs: number;
  maxFastRetries: number;
  backoffMinMs: number;
  backoffMaxMs: number;
  jitterRatio: number;
}

export interface ManagedConnectionSupervisorConfig extends ManagedConnectionTimingPolicy {
  /**
   * When enabled, the supervisor runs `probeReadiness()` before the initial transport
   * connection attempt. This allows callers to avoid expensive transport connects
   * (e.g. sockets) when the server is clearly unreachable/auth-invalid.
   *
   * Default: false (preserves historical behavior).
   */
  probeBeforeInitialConnect?: boolean;
  createTransport: () => ManagedConnectionTransport;
  probeReadiness: () => Promise<ReadinessProbeResult>;
  classifyTransportErrorToProbeResult?: (error: unknown) => Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>> | null;
  onStateChange?: (state: ManagedConnectionState) => void;
  onConnected?: (ctx: ManagedConnectionContext) => Promise<void> | void;
  onDisconnected?: (ctx: ManagedConnectionDisconnectContext) => Promise<void> | void;
  onAuthFailed?: (ctx: ManagedConnectionAuthFailureContext) => Promise<void> | void;
  onBeforeReconnect?: (ctx: ManagedConnectionReconnectContext) => Promise<void> | void;
}

export interface ManagedConnectionSupervisor {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Verify the incumbent while allowing one ready replacement to take over without an offline transition. */
  verifyOnlineTransport?(input: Readonly<{
    signal?: AbortSignal;
    graceMs: number;
    isCurrent: () => boolean;
    verifyIncumbent: (signal: AbortSignal) => Promise<void>;
    createCandidate: () => Readonly<{
      transport: ManagedConnectionTransport;
      verify: (signal: AbortSignal) => Promise<void>;
      isReady: () => boolean;
      activate: () => void;
      discard: () => void;
    }>;
  }>): void;
  /** Reset escalation only after the consuming transport actually connects. */
  resetRetryBackoff?(): void;
  isWaitingOnAnnouncedRetry?(): boolean;
  captureProbeReportScope?(): ManagedProbeReportScope;
  reportProbeResult?(
    probe: Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>>,
    scope?: ManagedProbeReportScope,
  ): void;
  getState(): ManagedConnectionState;
}
