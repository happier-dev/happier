import type { ConversationDeliveryInputV1, ConversationDeliveryResultV1 } from '@happier-dev/channels-protocol/v1';
import { createTelegramBotApi, type TelegramBotApi } from './telegramBotApi.js';

/** One native text-send owner for existing conversations and newly created topics. */
export async function sendTelegramText(input: Readonly<{
  api: TelegramBotApi;
  request: Pick<ConversationDeliveryInputV1, 'content' | 'replyContext' | 'chunkIndex' | 'linkPreviewPolicy'>;
  chatId: string;
  messageThreadId?: string;
  signal: AbortSignal;
}>): Promise<ConversationDeliveryResultV1> {
  const { request } = input;
  const replyToMessageId = request.replyContext !== undefined && 'replyToMessageId' in request.replyContext
    ? request.replyContext.replyToMessageId : undefined;
  let result: Awaited<ReturnType<TelegramBotApi['sendMessage']>>;
  try {
    result = await input.api.sendMessage({
      chatId: input.chatId,
      // Telegram creates username entities server-side even without parse_mode.
      // Fullwidth @ preserves the core's native Unicode-code-point chunk size.
      text: request.content.text.replaceAll('@', '＠'),
      suppressLinkPreview: request.linkPreviewPolicy === 'suppress',
      ...((request.chunkIndex ?? 0) === 0 && replyToMessageId !== undefined ? { replyToMessageId } : {}),
      ...(input.messageThreadId === undefined ? {} : { messageThreadId: input.messageThreadId }),
    }, { signal: input.signal });
  } catch {
    // Cancellation/transport loss after send cannot prove absence of the effect.
    return { kind: 'outcomeUnknown' };
  }
  if (result.kind === 'sent') return { kind: 'delivered', providerMessageIds: [result.messageId] };
  if (result.kind === 'outcomeUnknown') return result;
  return { kind: 'notDelivered', retry: result.retry,
    ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }) };
}

export const TELEGRAM_HOSTED_STATUS_NOTICE_TEXT = {
  wakingMachine: 'Waking your machine…',
  wakeFailed: 'Your machine could not be started. Open Happier to retry.',
} as const;

export type TelegramHostedStatusNotice =
  | Readonly<{ notice: 'wakingMachine' }>
  | Readonly<{ notice: 'wakeFailed'; providerError?: '5xx' }>;

export function describeTelegramHostedStatusNotice(input: TelegramHostedStatusNotice): string {
  if (input.notice === 'wakeFailed' && input.providerError === '5xx') {
    return 'The cloud provider returned a 5xx error. Machine startup is unconfirmed. Open Happier to retry.';
  }
  return TELEGRAM_HOSTED_STATUS_NOTICE_TEXT[input.notice];
}

/** Sends Home-authored status through the same Telegram effect owner as daemon replies. */
export function sendTelegramHostedStatusNotice(input: Parameters<typeof createTelegramBotApi>[0] & TelegramHostedStatusNotice & Readonly<{
  chatId: string;
  messageThreadId?: string;
  signal: AbortSignal;
}>): Promise<ConversationDeliveryResultV1> {
  return sendTelegramText({
    api: createTelegramBotApi(input),
    request: { content: { text: describeTelegramHostedStatusNotice(input) }, linkPreviewPolicy: 'suppress' },
    chatId: input.chatId,
    ...(input.messageThreadId === undefined ? {} : { messageThreadId: input.messageThreadId }),
    signal: input.signal,
  });
}
