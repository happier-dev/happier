import type { OpenCodeRuntimeActivitySnapshot, OpenCodeRuntimeEvent } from './runtimeEvents.js';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentPermissionIntent, AgentSessionCompactRequest, AgentSessionModelsSnapshot, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { OpenCodePreflightModel } from '../../preflight/models.js';

export type OpenCodeBackgroundShellToolResult = Pick<Extract<AgentSessionRuntimeEvent, { kind: 'tool-result' }>,
  'kind' | 'toolCallId' | 'output' | 'isError'>;

export type OpenCodeModelCatalogSnapshot = Readonly<{
  observedAt: number;
  models: readonly OpenCodePreflightModel[] | null;
  currentModelId?: string | null;
  currentModelEvidence?: AgentSessionModelsSnapshot['currentModelEvidence'];
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'];
  appliedProviderVariant?: string | null;
}>;

export type OpenCodeModeCatalogSnapshot = Readonly<{
  observedAt: number;
  modes: readonly Readonly<{ id: string; name: string; description?: string }>[] | null;
  currentModeId: string | null;
}>;

export type OpenCodePromptSendMeta = Readonly<{
  localInputId?: string | null;
  localInputIds?: readonly string[];
  modelId?: string | null;
  userMessageSeq?: number | null;
  userMessageSeqs?: readonly number[];
  promptParts?: readonly import('./promptParts.js').OpenCodePromptPart[];
  delivery?: 'steer';
  /** Called immediately before the input leaves for OpenCode. Until then nothing was sent; throwing keeps it unsent. */
  onDispatch?: () => void;
}>;

export type OpenCodeSessionOpenRequest =
  | Readonly<{ kind: 'create' }>
  | Readonly<{ kind: 'resume'; providerSessionId: string }>
  | Readonly<{
      kind: 'fork';
      source: Readonly<{
        providerSessionId: string;
        providerCheckpoint?: unknown;
      }>;
    }>;

export type OpenCodeTurnCancelReason = Parameters<NonNullable<AgentSessionRuntime['cancel']>>[0]['reason'];

export type OpenCodeRuntimeTurnOperations = Readonly<{
  readPermissionIntentChangeRefusal(intent: AgentPermissionIntent | null): PluginDiagnosticData | undefined;
  beginTurnLifecycle(turnId: string): void;
  openSession(request: OpenCodeSessionOpenRequest): Promise<string>;
  sendTurnPrompt(
    prompt: string,
    meta?: OpenCodePromptSendMeta,
  ): Promise<Readonly<{
    providerUserMessageId: string | null;
  }>>;
  steerInFlightTurn?(
    message: string,
    meta?: OpenCodePromptSendMeta,
  ): Promise<Readonly<{
    providerUserMessageId: string | null;
  }>>;
  waitForTurnCompletion(): Promise<void>;
  subscribeRuntimeEvents(handler: (message: OpenCodeRuntimeEvent) => void): () => void;
  controlNativeSubagent?: AgentSessionRuntime['controlNativeSubagent'];
  cancelTurn(reason?: OpenCodeTurnCancelReason): Promise<void>;
  compactContext(request: Readonly<AgentSessionCompactRequest>, signal?: AbortSignal): Promise<void>;
  listSkills(input?: Readonly<{ directory?: string | null }>): Promise<unknown>;
  readNativeChildActivity?(): OpenCodeRuntimeActivitySnapshot;
  readRecoveredBackgroundShellResults?(): readonly OpenCodeBackgroundShellToolResult[];
  readSessionIdentity(): Readonly<{ sessionId: string | null }>;
  readModelCatalog(): OpenCodeModelCatalogSnapshot;
  readModeCatalog(): OpenCodeModeCatalogSnapshot;
  isHappierAuthoredProviderUserMessageId(messageId: string): boolean;
  updateSessionRuntimeConfig(
    update: Readonly<Record<string, unknown>>,
    onUnavailableSavedModel?: (fallback: NonNullable<AgentSessionRuntime['unavailableSavedModel']>) => void,
  ): Promise<'applied' | 'deferred' | void>;
  handleProviderEvent(event: unknown): Promise<void>;
  resetOrDisposeRuntime(): Promise<void>;
}>;
