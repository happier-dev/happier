import { logger } from '@/ui/logger';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import type { PendingProviderAction } from '@happier-dev/protocol';

export type { PendingProviderAction } from '@happier-dev/protocol';

export type MessageQueueBatch<Mode, Message> = {
  message: Message;
  mode: Mode;
  isolate: boolean;
  hash: string;
  /**
   * Owed-delivery watermark attribution (A3-HIGH-1): max server user-row seq among the items
   * consumed into this batch, or null when none carried one. `userMessageLocalIds` carries the
   * same ownership proof for rows whose server seq is not known until the socket echo arrives.
   */
  maxUserMessageSeq: number | null;
  userMessageLocalIds: string[];
  providerAcceptancePending?: boolean;
  pendingProviderAction?: PendingProviderAction;
  pendingRequestedAction?: import('@happier-dev/protocol').PendingRequestedActionV1;
  providerPromptMeta?: unknown;
};

type EnqueueMessageOptions = {
  userMessageSeq?: number | null;
  userMessageLocalId?: string | null;
  userMessageLocalIds?: readonly string[] | null;
  providerAcceptancePending?: boolean | null;
  pendingProviderAction?: PendingProviderAction;
  pendingRequestedAction?: import('@happier-dev/protocol').PendingRequestedActionV1;
  /** Original input metadata consumed by the shared provider-prompt finalizer. */
  providerPromptMeta?: unknown;
};

type QueueItem<Mode, Message> = {
  message: Message;
  mode: Mode;
  modeHash: string;
  isolate: boolean;
  userMessageSeq: number | null;
  userMessageLocalIds: string[];
  providerAcceptancePending: boolean;
  pendingProviderAction?: PendingProviderAction;
  pendingRequestedAction?: import('@happier-dev/protocol').PendingRequestedActionV1;
  providerPromptMeta?: unknown;
};

type MessageEligibility = (action: PendingProviderAction | undefined) => boolean;

type MessageBatcher<Message> = (messages: Message[]) => Message;

function normalizeUserMessageSeq(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function normalizeUserMessageLocalIds(input?: {
  userMessageLocalId?: string | null;
  userMessageLocalIds?: readonly string[] | null;
}): string[] {
  const values = [
    ...(input?.userMessageLocalId ? [input.userMessageLocalId] : []),
    ...(input?.userMessageLocalIds ?? []),
  ];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const value of values) {
    const id = readNonBlankOpaqueIdentifier(value) ?? '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
  }
  return normalized;
}

function defaultStringBatcher(messages: unknown[]): string {
  if (!messages.every((value) => typeof value === 'string')) {
    throw new Error('MessageQueue2: non-string message without a custom batcher');
  }
  return (messages as string[]).join('\n');
}

/**
 * A mode-aware message queue that stores messages with their modes.
 * Returns consistent batches of messages with the same mode.
 */
export class MessageQueue2<Mode, Message = string> {
  public queue: Array<QueueItem<Mode, Message>> = []; // public for tests
  private waiter: {
    accepts: MessageEligibility | undefined;
    settle: (hasMessages: boolean) => void;
  } | null = null;
  private closed = false;
  private onMessageHandler: ((message: Message, mode: Mode) => void) | null = null;
  readonly modeHasher: (mode: Mode) => string;
  private readonly batcher: MessageBatcher<Message>;
  private lastWaitLogAt = 0;
  private lastAbortLogAt = 0;

  constructor(
    modeHasher: (mode: Mode) => string,
    opts?: {
      onMessageHandler?: ((message: Message, mode: Mode) => void) | null;
      batcher?: MessageBatcher<Message>;
    },
  ) {
    this.modeHasher = modeHasher;
    this.onMessageHandler = opts?.onMessageHandler ?? null;
    this.batcher = opts?.batcher ?? (defaultStringBatcher as unknown as MessageBatcher<Message>);
    logger.debug('[MessageQueue2] Initialized');
  }

  setOnMessage(handler: ((message: Message, mode: Mode) => void) | null): void {
    this.onMessageHandler = handler;
  }

  push(
    message: Message,
    mode: Mode,
    opts?: EnqueueMessageOptions,
  ): void {
    if (this.closed) {
      throw new Error('Cannot push to closed queue');
    }

    const modeHash = this.modeHasher(mode);

    this.queue.push({
      message,
      mode,
      modeHash,
      isolate: false,
      userMessageSeq: normalizeUserMessageSeq(opts?.userMessageSeq),
      userMessageLocalIds: normalizeUserMessageLocalIds(opts),
      providerAcceptancePending: opts?.providerAcceptancePending === true,
      ...(opts?.providerPromptMeta == null ? {} : { providerPromptMeta: opts.providerPromptMeta }),
      ...(opts?.pendingProviderAction ? { pendingProviderAction: opts.pendingProviderAction } : {}),
      ...(opts?.pendingRequestedAction ? { pendingRequestedAction: opts.pendingRequestedAction } : {}),
    });

    if (this.onMessageHandler) {
      this.onMessageHandler(message, mode);
    }

    this.notifyWaiter();
  }

  pushImmediate(message: Message, mode: Mode): void {
    this.push(message, mode);
  }

  pushIsolateAndClear(
    message: Message,
    mode: Mode,
    opts?: EnqueueMessageOptions,
  ): void {
    if (this.closed) {
      throw new Error('Cannot push to closed queue');
    }

    const modeHash = this.modeHasher(mode);
    this.queue = [];

    this.queue.push({
      message,
      mode,
      modeHash,
      isolate: true,
      userMessageSeq: normalizeUserMessageSeq(opts?.userMessageSeq),
      userMessageLocalIds: normalizeUserMessageLocalIds(opts),
      providerAcceptancePending: opts?.providerAcceptancePending === true,
      ...(opts?.providerPromptMeta == null ? {} : { providerPromptMeta: opts.providerPromptMeta }),
      ...(opts?.pendingProviderAction ? { pendingProviderAction: opts.pendingProviderAction } : {}),
      ...(opts?.pendingRequestedAction ? { pendingRequestedAction: opts.pendingRequestedAction } : {}),
    });

    if (this.onMessageHandler) {
      this.onMessageHandler(message, mode);
    }

    this.notifyWaiter();
  }

  unshift(
    message: Message,
    mode: Mode,
    opts?: EnqueueMessageOptions,
  ): void {
    if (this.closed) {
      throw new Error('Cannot unshift to closed queue');
    }

    const modeHash = this.modeHasher(mode);

    this.queue.unshift({
      message,
      mode,
      modeHash,
      isolate: false,
      userMessageSeq: normalizeUserMessageSeq(opts?.userMessageSeq),
      userMessageLocalIds: normalizeUserMessageLocalIds(opts),
      providerAcceptancePending: opts?.providerAcceptancePending === true,
      ...(opts?.providerPromptMeta == null ? {} : { providerPromptMeta: opts.providerPromptMeta }),
      ...(opts?.pendingProviderAction ? { pendingProviderAction: opts.pendingProviderAction } : {}),
      ...(opts?.pendingRequestedAction ? { pendingRequestedAction: opts.pendingRequestedAction } : {}),
    });

    if (this.onMessageHandler) {
      this.onMessageHandler(message, mode);
    }

    this.notifyWaiter();
  }

  reset(): void {
    this.queue = [];
    this.closed = false;

    this.settleWaiter(false);
  }

  close(): void {
    this.closed = true;

    this.settleWaiter(false);
  }

  isClosed(): boolean {
    return this.closed;
  }

  size(): number {
    return this.queue.length;
  }

  /**
   * Wait for messages and return all messages with the same mode as a single batch.
   *
   * NOTE: This historically returned a string (joined by newlines). The method name is kept for
   * backwards compatibility with string queues.
   */
  async waitForMessagesAndGetAsString(
    abortSignal?: AbortSignal,
    accepts?: MessageEligibility,
  ): Promise<MessageQueueBatch<Mode, Message> | null> {
    if (accepts && abortSignal?.aborted) return null;
    const index = this.firstEligibleIndex(accepts);
    if (index >= 0) return this.collectBatch(index);
    if (this.closed || abortSignal?.aborted) return null;

    const hasMessages = await this.waitForMessages(abortSignal, accepts);
    if (!hasMessages || (accepts && abortSignal?.aborted)) return null;
    const nextIndex = this.firstEligibleIndex(accepts);
    return nextIndex < 0 ? null : this.collectBatch(nextIndex);
  }

  hasEligibleMessages(accepts?: MessageEligibility): boolean {
    return this.firstEligibleIndex(accepts) >= 0;
  }

  async waitForMessagesSignal(abortSignal?: AbortSignal, accepts?: MessageEligibility): Promise<boolean> {
    if (this.hasEligibleMessages(accepts)) return true;
    if (this.closed || abortSignal?.aborted) return false;
    return await this.waitForMessages(abortSignal, accepts);
  }

  private firstEligibleIndex(accepts?: MessageEligibility): number {
    return accepts
      ? this.queue.findIndex((item) => accepts(item.pendingProviderAction))
      : this.queue.length > 0 ? 0 : -1;
  }

  private settleWaiter(hasMessages: boolean): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.settle(hasMessages);
  }

  private notifyWaiter(): void {
    if (this.waiter && this.hasEligibleMessages(this.waiter.accepts)) this.settleWaiter(true);
  }

  private collectBatch(index: number): MessageQueueBatch<Mode, Message> {
    const firstItem = this.queue[index];
    const sameModeMessages: Message[] = [];
    const mode = firstItem.mode;
    const isolate = firstItem.isolate;
    const targetModeHash = firstItem.modeHash;
    let maxUserMessageSeq: number | null = null;
    const userMessageLocalIdSet = new Set<string>();
    const userMessageLocalIds: string[] = [];
    let providerAcceptancePending = false;
    const pendingProviderAction = firstItem.pendingProviderAction;
    const consume = (item: QueueItem<Mode, Message>): void => {
      sameModeMessages.push(item.message);
      if (item.userMessageSeq !== null) {
        maxUserMessageSeq = Math.max(maxUserMessageSeq ?? -1, item.userMessageSeq);
      }
      for (const localId of item.userMessageLocalIds) {
        if (userMessageLocalIdSet.has(localId)) continue;
        userMessageLocalIdSet.add(localId);
        userMessageLocalIds.push(localId);
      }
      providerAcceptancePending = providerAcceptancePending || item.providerAcceptancePending;
    };

    if (firstItem.isolate || firstItem.pendingProviderAction || firstItem.providerAcceptancePending || firstItem.providerPromptMeta != null) {
      consume(this.queue.splice(index, 1)[0]);
    } else {
      let end = index;
      while (
        end < this.queue.length
        && this.queue[end].modeHash === targetModeHash
        && !this.queue[end].isolate
        && !this.queue[end].providerAcceptancePending
        && this.queue[end].providerPromptMeta == null
        && this.queue[end].pendingProviderAction === pendingProviderAction
      ) {
        end += 1;
      }
      this.queue.splice(index, end - index).forEach(consume);
    }

    const combinedMessage = this.batcher(sameModeMessages);

    return {
      message: combinedMessage,
      mode,
      hash: targetModeHash,
      isolate,
      maxUserMessageSeq,
      userMessageLocalIds,
      providerAcceptancePending,
      ...(firstItem.providerPromptMeta == null ? {} : { providerPromptMeta: firstItem.providerPromptMeta }),
      ...(pendingProviderAction ? { pendingProviderAction } : {}),
      ...(firstItem.pendingRequestedAction ? { pendingRequestedAction: firstItem.pendingRequestedAction } : {}),
    };
  }

  private waitForMessages(abortSignal?: AbortSignal, accepts?: MessageEligibility): Promise<boolean> {
    return new Promise((resolve, reject) => {
      let abortHandler: (() => void) | null = null;

      const waiterFunc = (hasMessages: boolean) => {
        if (abortHandler && abortSignal) {
          abortSignal.removeEventListener('abort', abortHandler);
        }
        resolve(hasMessages);
      };

      if (abortSignal) {
        abortHandler = () => {
          const reason = (abortSignal as any)?.reason;
          if (reason !== 'sessionProviderInputConsumer') {
            const now = Date.now();
            if (now - this.lastAbortLogAt > 2000) {
              this.lastAbortLogAt = now;
              logger.debug('[MessageQueue2] Wait aborted');
            }
          }
          if (this.waiter?.settle === waiterFunc) {
            this.waiter = null;
          }
          resolve(false);
        };
        abortSignal.addEventListener('abort', abortHandler);
      }

      if (this.hasEligibleMessages(accepts)) {
        if (abortHandler && abortSignal) {
          abortSignal.removeEventListener('abort', abortHandler);
        }
        resolve(true);
        return;
      }

      if (this.closed || abortSignal?.aborted) {
        if (abortHandler && abortSignal) {
          abortSignal.removeEventListener('abort', abortHandler);
        }
        resolve(false);
        return;
      }

      if (this.waiter) {
        if (abortHandler && abortSignal) {
          abortSignal.removeEventListener('abort', abortHandler);
        }
        reject(new Error('MessageQueue2 already has an active waiter'));
        return;
      }

      this.waiter = { accepts, settle: waiterFunc };
      {
        const now = Date.now();
        if (now - this.lastWaitLogAt > 2000) {
          this.lastWaitLogAt = now;
          logger.debug('[MessageQueue2] Waiting for messages...');
        }
      }
    });
  }
}
