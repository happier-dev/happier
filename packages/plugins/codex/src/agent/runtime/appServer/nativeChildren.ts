import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { CodexAppServerEventInput } from './core.js';
import { readExactCodexProviderSessionId } from '../../../protocol/runtimeDescriptorV1.js';
import { createCodexAppServerAssistantReasoningProjector } from './projection/assistantReasoning.js';
import { createCodexAppServerToolEventProjector } from './projection/toolEvents.js';
import { readRecord, readProviderEventItemRecord, readProviderEventTurnId, readThreadId, readTurnId, readCodexTerminalOutcome, trimStringValue } from './wire/fields.js';

export type NativeChildProjectionContext = Readonly<{
  sidechainId: string;
  streamScopeId: string;
  projector: ReturnType<typeof createCodexAppServerAssistantReasoningProjector>;
}>;

type NativeChildEvent = Extract<CodexAppServerEventInput, Readonly<{
  kind: 'tool-call' | 'tool-progress' | 'tool-result' | 'message-delta' | 'transcript-agent-message-committed';
}>>;

type RequestApproval = AgentSessionRuntimeContext['services']['interactions']['requestApproval'];
export type NativeChildApproval = Readonly<{ requestApproval: RequestApproval; signal: AbortSignal }>;

type NativeChildLaunch = Readonly<{
  rootTurnId: string;
  requestApproval: RequestApproval;
  lifetime: AbortController;
}>;

/** Translate provider-proven child execution into host custody and isolated transcript output. */
export function createCodexNativeChildObserver(params: Readonly<{
  parentThreadId(): string | null;
  bindRootApproval?(turnId: string): RequestApproval | undefined;
  subagents?: AgentSessionRuntimeContext['session']['services']['subagents'];
  logger: Readonly<{ warn(message: string, fields?: Readonly<Record<string, unknown>>): void }>;
  publish(event: NativeChildEvent): void;
  publishActivity?(activeCount: number): void;
  observeReasoning(method: string, notificationParams: unknown, context: NativeChildProjectionContext): boolean;
  readFailureMessage(notificationParams: unknown): string;
}>) {
  // Provider lineage admits a child. Foreign threads observed on a shared server do not.
  const nativeChildControl = { stop: true } as const;
  const nativeChildren = new Map<string, {
    parentThreadId: string;
    nickname?: string;
    turnId?: string;
    launch?: NativeChildLaunch;
  }>();
  // The model each child reports for itself, by child thread. It can precede or follow the child's first turn.
  const childModels = new Map<string, string>();
  type NativeChildTurn = {
    key: string;
    threadId: string;
    turnId: string;
    parentThreadId: string;
    nickname?: string;
    terminal: boolean;
    projector: ReturnType<typeof createCodexAppServerAssistantReasoningProjector>;
    tools: ReturnType<typeof createCodexAppServerToolEventProjector>;
  };
  const nativeChildTurns = new Map<string, Map<string, NativeChildTurn>>();
  const publishActivity = (): void => {
    params.publishActivity?.(Array.from(readRunningChildren()).length);
  };
  const childTurnKey = (childThreadId: string, childTurnId: string): string => JSON.stringify([childThreadId, childTurnId]);
  const publishCard = (child: NativeChildTurn): void => {
    const model = childModels.get(child.threadId);
    params.publish({ kind: 'tool-call', toolCallId: child.key, toolName: 'SubAgent',
      toolInput: { sidechainId: child.threadId, threadId: child.threadId, providerTurnId: child.turnId,
        parentThreadId: child.parentThreadId, nativeChildControl,
        ...(child.nickname ? { nickname: child.nickname } : {}), ...(model ? { model } : {}) },
    });
  };
  const observeChildModel = (childThreadId: string, reported: unknown): void => {
    const model = trimStringValue(reported);
    if (!model || childModels.get(childThreadId) === model) return;
    childModels.set(childThreadId, model);
    // The same tool call id updates the card that already stands.
    for (const child of nativeChildTurns.get(childThreadId)?.values() ?? []) {
      if (!child.terminal) publishCard(child);
    }
  };
  const publishNativeChildStatus = (child: NativeChildTurn, status: 'running' | 'completed' | 'failed' | 'aborted', error?: string): void => {
    const toolCallId = child.key;
    const transcript = { sidechainId: child.threadId, threadId: child.threadId, providerTurnId: child.turnId };
    const nickname = nativeChildren.get(child.threadId)?.nickname;
    if (status === 'running') {
      if (nickname && nativeChildTurns.get(child.threadId)?.size === 1) child.nickname = nickname;
      publishCard(child);
    } else {
      params.publish({ kind: 'tool-result', toolCallId,
        output: { ...transcript, status: status === 'aborted' ? 'interrupted' : status, ...(error ? { error } : {}) },
        ...(status === 'failed' ? { isError: true } : {}),
      });
    }
    // Keep ordered provider notifications moving while the host records the observation.
    void params.subagents?.observe({
      observationId: child.key,
      groupId: child.threadId,
      status,
      nativeChild: {
        vendorSessionId: child.threadId,
        sidechainId: child.threadId,
        ...(nickname ? { label: nickname } : {}),
      },
      detail: { parentProviderSessionId: child.parentThreadId, providerTurnId: child.turnId, ...(error ? { error } : {}) },
    }).catch((error: unknown) => {
      params.logger.warn('Codex native child lifecycle publication failed', {
        threadId: child.threadId, turnId: child.turnId, status,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    });
  };
  const bindLaunch = (rootTurnId: string): NativeChildLaunch | undefined => {
    const requestApproval = params.bindRootApproval?.(rootTurnId);
    return requestApproval ? { rootTurnId, requestApproval, lifetime: new AbortController() } : undefined;
  };
  const registerChild = (childThreadId: string, parentThreadId: string, launchTurnId: string | null, nickname?: string): boolean => {
    if (childThreadId === parentThreadId) return false;
    const parent = nativeChildren.get(parentThreadId);
    if (parentThreadId !== params.parentThreadId() && !parent) return false;
    const existing = nativeChildren.get(childThreadId);
    if (existing && existing.parentThreadId !== parentThreadId) return false;
    const child = existing ?? { parentThreadId };
    if (nickname && !child.nickname && !nativeChildTurns.has(childThreadId)) child.nickname = nickname;
    if (launchTurnId && !child.launch && !child.turnId) {
      // Only a spawn on the exact native parent turn carries the launching authority.
      if (parent) {
        const launch = parent.launch;
        if (parent.turnId === launchTurnId && launch && !launch.lifetime.signal.aborted) {
          child.launch = { ...launch, lifetime: new AbortController() };
        }
      } else {
        child.launch = bindLaunch(launchTurnId);
      }
    }
    if (!existing) nativeChildren.set(childThreadId, child);
    return true;
  };

  const registerProvenance = (method: string, notificationParams: unknown): void => {
    const threadId = readThreadId(notificationParams);
    if (method === 'thread/started') {
      const nativeThread = readRecord(readRecord(notificationParams)?.thread);
      const childId = readExactCodexProviderSessionId(nativeThread?.id);
      const source = readRecord(readRecord(nativeThread?.source)?.subAgent);
      const spawn = readRecord(source?.thread_spawn);
      const parentId = readExactCodexProviderSessionId(nativeThread?.parentThreadId)
        ?? readExactCodexProviderSessionId(spawn?.parent_thread_id);
      const nickname = trimStringValue(nativeThread?.agentNickname);
      if (childId && parentId && registerChild(childId, parentId, null, nickname ?? undefined)) {
        observeChildModel(childId, nativeThread?.model);
      }
    } else if (method === 'turn/started' && threadId) {
      const child = nativeChildren.get(threadId);
      const turnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true }) ?? readTurnId(notificationParams);
      if (!child || !turnId || child.turnId === turnId) return;
      const rootTurnId = trimStringValue(readRecord(readRecord(notificationParams)?.turn)?.rootTurnId);
      if (child.turnId || (rootTurnId && child.launch?.rootTurnId !== rootTurnId)) {
        child.launch?.lifetime.abort();
        child.launch = rootTurnId ? bindLaunch(rootTurnId) : undefined;
      }
      child.turnId = turnId;
    } else if ((method === 'turn/completed' || method === 'turn/interrupted') && threadId) {
      const child = nativeChildren.get(threadId);
      const turnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true }) ?? readTurnId(notificationParams);
      if (child && child.turnId === turnId) child.launch?.lifetime.abort();
    } else if ((method === 'item/started' || method === 'item/completed') && threadId) {
      const item = readProviderEventItemRecord(notificationParams);
      const turnId = readProviderEventTurnId(notificationParams);
      if (item?.type === 'subAgentActivity' && item.kind === 'started') {
        const childId = readExactCodexProviderSessionId(item.agentThreadId);
        if (childId) registerChild(childId, threadId, turnId);
      } else if (item?.type === 'collabAgentToolCall' && item.tool === 'spawnAgent'
        && readExactCodexProviderSessionId(item.senderThreadId) === threadId && Array.isArray(item.receiverThreadIds)) {
        for (const receiver of item.receiverThreadIds) {
          const childId = readExactCodexProviderSessionId(receiver);
          if (childId && registerChild(childId, threadId, turnId) && method === 'item/completed') {
            // A completed spawn identifies the effective model; a started one only has the requested model.
            observeChildModel(childId, item.model);
          }
        }
      }
    }
  };
  const readApproval = (threadId: string, turnId: string): NativeChildApproval | undefined => {
    const child = nativeChildren.get(threadId);
    const launch = child?.launch;
    if (!child || !launch || child.turnId !== turnId || launch.lifetime.signal.aborted) return undefined;
    return { requestApproval: launch.requestApproval, signal: launch.lifetime.signal };
  };
  const stopApproval = (threadId: string): void => nativeChildren.get(threadId)?.launch?.lifetime.abort();
  const stopApprovals = (): void => {
    for (const child of nativeChildren.values()) child.launch?.lifetime.abort();
  };

  const observe = (method: string, notificationParams: unknown): Promise<void> | null => {
    const item = readProviderEventItemRecord(notificationParams);
    const childThreadId = readThreadId(notificationParams);
    if (item?.type === 'subAgentActivity' && childThreadId
      && (childThreadId === params.parentThreadId() || nativeChildren.has(childThreadId))) {
      const activeChildId = readExactCodexProviderSessionId(item.agentThreadId);
      if (activeChildId && activeChildId !== childThreadId) observeChildModel(activeChildId, item.model);
    }
    const parentThreadId = childThreadId ? nativeChildren.get(childThreadId)?.parentThreadId : null;
    if (!childThreadId || !parentThreadId) return null;
    return observeOwnedChild(method, notificationParams, childThreadId, parentThreadId);
  };
  const observeOwnedChild = async (method: string, notificationParams: unknown, childThreadId: string, parentThreadId: string): Promise<void> => {
    const childTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true }) ?? readTurnId(notificationParams);
    if (!childTurnId) return;
    const isTerminal = method === 'turn/completed' || method === 'turn/interrupted';
    let turnsForThread = nativeChildTurns.get(childThreadId);
    let child = turnsForThread?.get(childTurnId);
    if (!child && method === 'error') return;
    if (!child) {
      const key = childTurnKey(childThreadId, childTurnId);
      const textByStream = new Map<string, { text: string; thinking: boolean }>();
      const messageIdForStream = (streamKey: string): string => `codex:${streamKey}`;
      const writeText = (text: string, streamKey: string, thinking: boolean, append: boolean): void => {
        textByStream.set(streamKey, { text: append ? `${textByStream.get(streamKey)?.text ?? ''}${text}` : text, thinking });
        if (append) params.publish({ kind: 'message-delta', sidechainId: childThreadId, messageId: messageIdForStream(streamKey), delta: { text, thinking } });
      };
      const projector = createCodexAppServerAssistantReasoningProjector({ bridge: {
        appendAssistantDelta: ({ deltaText, streamKey }) => writeText(deltaText, streamKey, false, true),
        appendThinkingDelta: ({ deltaText, streamKey }) => writeText(deltaText, streamKey, true, true),
        overrideAssistantText: ({ text, streamKey }) => writeText(text, streamKey, false, false),
        overrideThinkingText: ({ text, streamKey }) => writeText(text, streamKey, true, false),
        flushAll: async () => {
          for (const [streamKey, segment] of textByStream) {
            params.publish({ kind: 'transcript-agent-message-committed', agentId: 'codex',
              localId: messageIdForStream(streamKey), sidechainId: childThreadId,
              body: { type: segment.thinking ? 'reasoning' : 'message', message: segment.text },
              meta: { source: 'codex-app-server-runtime' },
            });
          }
          textByStream.clear();
        },
      } });
      child = { key, threadId: childThreadId, parentThreadId, turnId: childTurnId, terminal: false, projector, tools: createCodexAppServerToolEventProjector() };
      if (!turnsForThread) {
        turnsForThread = new Map();
        nativeChildTurns.set(childThreadId, turnsForThread);
      }
      turnsForThread.set(childTurnId, child);
      publishNativeChildStatus(child, 'running');
      if (!isTerminal) publishActivity();
    }
    const key = child.key;
    if (child.terminal && method !== 'item/completed' && method !== 'rawResponseItem/completed'
      && method !== 'item/commandExecution/outputDelta') return;
    if (method === 'error') {
      if (readRecord(notificationParams)?.willRetry === true) {
        child.projector.supersedeUnfinishedAssistantMessages({ sidechainId: childThreadId, streamScopeId: key });
      }
      return;
    }
    if (method === 'item/commandExecution/outputDelta') {
      const output = child.tools.observeCommandOutput(notificationParams, key);
      if (output) params.publish({ kind: 'tool-progress', sidechainId: output.sidechainId ?? childThreadId,
        toolCallId: output.callId, progress: output.progress });
      return;
    }
    for (const event of child.tools.project({ method, notificationParams, scopeId: key, lateResultOnly: child.terminal })) {
      const sidechainId = event.sidechainId ?? childThreadId;
      if (event.type === 'tool-call') params.publish({ kind: 'tool-call', sidechainId, toolCallId: event.callId, toolName: event.name, toolInput: event.input });
      else params.publish({ kind: 'tool-result', sidechainId, toolCallId: event.callId, output: event.output, ...(event.isError === undefined ? {} : { isError: event.isError }) });
    }
    if (child.terminal) return;
    if (isTerminal) {
      const outcome = readCodexTerminalOutcome(method, notificationParams);
      child.terminal = true;
      await child.projector.flush(outcome === 'completed' ? 'turn-end' : 'abort');
      publishNativeChildStatus(child, outcome === 'interrupted' ? 'aborted' : outcome,
        outcome === 'failed' ? params.readFailureMessage(notificationParams) : undefined);
      publishActivity();
      return;
    }
    params.observeReasoning(method, notificationParams, { sidechainId: childThreadId, streamScopeId: key, projector: child.projector });
    return;
  };

  function* readRunningChildren(): IterableIterator<NativeChildTurn> {
    for (const turns of nativeChildTurns.values()) {
      for (const child of turns.values()) {
        if (!child.terminal) yield child;
      }
    }
  }

  const hasWorkingChildren = (): boolean => {
    if (!readRunningChildren().next().done) return true;
    // Provider receipt can get ahead of the ordered transcript projection.
    for (const [threadId, child] of nativeChildren) {
      if (child.turnId && !nativeChildTurns.get(threadId)?.has(child.turnId)) return true;
    }
    return false;
  };

  function* readBackgroundCommandThreads(): IterableIterator<string> {
    for (const [threadId, turns] of nativeChildTurns) {
      if (Array.from(turns.values()).every(child => child.terminal)
        && Array.from(turns.values()).some(child => child.tools.hasBackgroundCommands(child.key))) yield threadId;
    }
  }

  const endRunningChildren = (options?: Readonly<{ stopBackgroundCommands: true }>): void => {
    if (options?.stopBackgroundCommands) {
      for (const turns of nativeChildTurns.values()) {
        for (const child of turns.values()) {
          for (const { events } of child.tools.stopBackgroundCommands()) {
            for (const event of events) params.publish({ kind: 'tool-result', toolCallId: event.callId,
              sidechainId: event.sidechainId ?? child.threadId, output: event.output });
          }
        }
      }
    }
    let ended = false;
    for (const child of readRunningChildren()) {
      child.terminal = true;
      ended = true;
    }
    if (ended) publishActivity();
  };

  const readRunningChild = (toolId: string): Readonly<{ threadId: string; turnId: string }> | undefined => {
    for (const child of readRunningChildren()) {
      if (child.key === toolId) return child;
    }
    return undefined;
  };

  return { registerProvenance, observe, readApproval, stopApproval, stopApprovals, readRunningChild, readRunningChildren, hasWorkingChildren, readBackgroundCommandThreads, endRunningChildren,
    isChildThread: (childThreadId: string): boolean => nativeChildren.has(childThreadId) };
}
