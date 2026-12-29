import { readConversationPairingCommand, rethrowConversationProviderLifecycleFailureV1, type ConversationProviderFailureV1 } from '@happier-dev/channels-protocol/v1';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';

const TELEGRAM_BOT_API_BASE_URL = 'https://api.telegram.org';
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
const OFFSET_DIGITS_RE = /^[0-9]+$/;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const INVALID_PATH_SEGMENT_RE = /[/\\\u0000-\u001f]/u;
const WEBHOOK_SECRET_TOKEN_RE = /^[A-Za-z0-9_-]{1,256}$/u;
const TELEGRAM_CHANNEL_UPDATE_TYPES = ['message', 'edited_message'] as const;
// Cloud Bot API getFile boundary: https://core.telegram.org/bots/api#getfile
// Exact bytes: telegram-bot-api/Client.h MAX_DOWNLOAD_FILE_SIZE = 20 << 20.
export const TELEGRAM_MAX_DOWNLOAD_FILE_BYTES = 20 * 1024 * 1024;
const TELEGRAM_MAX_UPDATE_ID = 2 ** 52 - 1;
const TELEGRAM_MAX_UPDATE_OFFSET = TELEGRAM_MAX_UPDATE_ID + 1;
// Native getUpdates page bound: https://core.telegram.org/bots/api#getupdates
export const TELEGRAM_MAX_GET_UPDATES_LIMIT = 100;
// Telegram's server clamps getUpdates timeout to LONG_POLL_MAX_TIMEOUT.
// https://github.com/tdlib/telegram-bot-api/blob/master/telegram-bot-api/Client.h
export const TELEGRAM_MAX_LONG_POLL_TIMEOUT_SECONDS = 50;
/**
 * Telegram's native per-message ceiling. Setup publishes it to the Channels
 * chunking owner.
 */
export const TELEGRAM_MAX_MESSAGE_CODE_POINTS = 4_096;
export const TELEGRAM_MAX_TOPIC_NAME_CODE_POINTS = 128;

type JsonRecord = Readonly<Record<string, unknown>>;
type TelegramHttp = Pick<HttpService, 'request'>;
type TelegramRequestOptions = Readonly<{ signal?: AbortSignal }>;
type TelegramUser = Readonly<{
  id: number;
  isBot: boolean;
  label?: string;
  username?: string;
}>;

export type TelegramBotIdentity = Readonly<{
  id: string;
  username: string;
  displayName: string;
  canReadAllGroupMessages: boolean;
  hasTopicsEnabled: boolean;
}>;

export type TelegramWebhookInfo = Readonly<{
  url: string;
  pendingUpdateCount: number;
}>;

export type TelegramChat = Readonly<{
  id: string;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  label: string | null;
  isForum: boolean;
}>;

export type TelegramTextEntity = Readonly<{
  type: string;
  offset: number;
  text: string;
  userId: string | null;
}>;

export type TelegramIncomingMessage = Readonly<{
  messageId: string;
  chatId: string;
  chatType: 'private' | 'group' | 'supergroup' | 'channel';
  chatTitle?: string;
  messageThreadId: string | null;
  isTopicMessage: boolean;
  topicLabel?: string;
  senderId: string | null;
  senderIsBot: boolean;
  senderLabel?: string;
  senderUsername?: string;
  text: string | null;
  textEntities: readonly TelegramTextEntity[];
  attachments: readonly TelegramIncomingAttachment[];
  replyToMessageId: string | null;
  replyToSenderId: string | null;
  forwarded: boolean;
  viaBotId: string | null;
  sentAtMs: number;
  editedAtMs: number | null;
}>;

export type TelegramIncomingAttachment = Readonly<{
  fileId: string;
  name: string;
  mediaType: string;
  byteLength?: number;
}>;

export type TelegramUpdate = Readonly<{
  updateId: string;
  kind: 'message' | 'editedMessage' | 'unsupported';
  message: TelegramIncomingMessage | null;
}>;

type TelegramReadFailureResult =
  | Readonly<{
      kind: 'providerConflict';
      diagnostic: string;
      retryAfterMs?: number;
    }>
  | Readonly<{
      kind: 'notReady';
      reason: 'credentialInvalid' | 'permissionMissing' | 'network' | 'rateLimited' | 'invalidConfiguration';
      retryAfterMs?: number;
      diagnostic?: string;
    }>;

export type TelegramGetUpdatesResult =
  | Readonly<{
      kind: 'updates';
      updates: readonly TelegramUpdate[];
      checkpointAfter: string;
    }>
  | TelegramReadFailureResult;

export type TelegramSendMessageResult =
  | Readonly<{ kind: 'sent'; messageId: string }>
  | Readonly<{
      kind: 'notSent';
      retry: 'safe' | 'after' | 'never';
      retryAfterMs?: number;
      diagnostic?: string;
    }>
  | Readonly<{ kind: 'outcomeUnknown' }>;

export type TelegramCreateForumTopicResult =
  | Readonly<{ kind: 'created'; messageThreadId: string }>
  | Exclude<TelegramSendMessageResult, { kind: 'sent' }>;

/**
 * A webhook deletion is externally observable. A response loss or a Telegram
 * 5xx cannot prove that the webhook remained installed, so callers must
 * inspect setup again instead of retrying the mutation blindly.
 */
export type TelegramDeleteWebhookResult =
  | Readonly<{ kind: 'deleted' }>
  | TelegramReadFailureResult
  | Readonly<{ kind: 'outcomeUnknown' }>;

export type TelegramSetWebhookResult =
  | Readonly<{ kind: 'configured' }>
  | Exclude<TelegramDeleteWebhookResult, { kind: 'deleted' }>;

export type TelegramBotApi = Readonly<{
  createForumTopic(input: Readonly<{ chatId: string; name: string }>, options?: TelegramRequestOptions): Promise<TelegramCreateForumTopicResult>;
  downloadFile(input: Readonly<{ fileId: string; byteLength?: number }>, options?: TelegramRequestOptions): Promise<
    Readonly<{ kind: 'downloaded'; bytes: Uint8Array }> | ConversationProviderFailureV1
  >;
  getMe(options?: TelegramRequestOptions): Promise<TelegramBotIdentity | TelegramGetUpdatesResult>;
  getWebhookInfo(options?: TelegramRequestOptions): Promise<TelegramWebhookInfo | TelegramGetUpdatesResult>;
  setWebhook(input: Readonly<{ url: string; secretToken: string }>, options?: TelegramRequestOptions): Promise<TelegramSetWebhookResult>;
  deleteWebhook(options?: TelegramRequestOptions): Promise<TelegramDeleteWebhookResult>;
  getChat(input: Readonly<{ chatId: string }>, options?: TelegramRequestOptions): Promise<TelegramChat | TelegramGetUpdatesResult>;
  getUpdates(input: Readonly<{
    offset: string;
    initialBaseline?: boolean;
    limit: number;
    timeoutSeconds: number;
  }>, options?: TelegramRequestOptions): Promise<TelegramGetUpdatesResult>;
  sendMessage(input: Readonly<{
    chatId: string;
    text: string;
    suppressLinkPreview: boolean;
    replyToMessageId?: string;
    messageThreadId?: string;
  }>, options?: TelegramRequestOptions): Promise<TelegramSendMessageResult>;
  sendPhoto(input: TelegramAttachment, options?: TelegramRequestOptions): Promise<TelegramSendMessageResult>;
  sendDocument(input: TelegramAttachment, options?: TelegramRequestOptions): Promise<TelegramSendMessageResult>;
}>;

type TelegramAttachment = Readonly<{ chatId: string; filename: string; mime: string; bytes: Uint8Array;
  messageThreadId?: string; caption?: string }>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function telegramRetryAfterMs(retryAfterSeconds: number | null): number | undefined {
  if (retryAfterSeconds === null || retryAfterSeconds < 0) return undefined;
  const milliseconds = retryAfterSeconds * 1_000;
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
}

function parseTelegramUser(value: unknown): TelegramUser | null {
  if (!isRecord(value)) return null;
  const id = readSafeInteger(value.id);
  if (id === null || typeof value.is_bot !== 'boolean') return null;
  const name = [readString(value.first_name)?.trim(), readString(value.last_name)?.trim()].filter(Boolean).join(' ');
  const username = readString(value.username)?.trim();
  return {
    id,
    isBot: value.is_bot,
    ...(name ? { label: name.normalize('NFC') } : {}),
    ...(username ? { username } : {}),
  };
}

function parseBotApiEnvelope(body: Uint8Array):
  | Readonly<{ ok: true; result: unknown }>
  | Readonly<{
      ok: false;
      errorCode: number | null;
      description: string;
      retryAfterMs?: number;
    }>
  | null {
  try {
    const parsed: unknown = JSON.parse(UTF8_DECODER.decode(body));
    if (!isRecord(parsed) || typeof parsed.ok !== 'boolean') return null;
    if (parsed.ok) return { ok: true, result: parsed.result };

    const parameters = isRecord(parsed.parameters) ? parsed.parameters : null;
    const retryAfterSeconds = parameters ? readSafeInteger(parameters.retry_after) : null;
    const retryAfterMs = telegramRetryAfterMs(retryAfterSeconds);
    return {
      ok: false,
      errorCode: readSafeInteger(parsed.error_code),
      description: readString(parsed.description) ?? 'Telegram rejected the request.',
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
  } catch {
    return null;
  }
}

function mapReadFailure(envelope: Exclude<ReturnType<typeof parseBotApiEnvelope>, null | { ok: true }>): TelegramReadFailureResult {
  if (envelope.errorCode === 409) {
    return { kind: 'providerConflict', diagnostic: envelope.description };
  }
  // Telegram answers 404 when the token in the address isn't one of its tokens at all.
  if (envelope.errorCode === 401 || envelope.errorCode === 404) {
    return { kind: 'notReady', reason: 'credentialInvalid', diagnostic: envelope.description };
  }
  if (envelope.errorCode === 403) {
    return { kind: 'notReady', reason: 'permissionMissing', diagnostic: envelope.description };
  }
  if (envelope.errorCode === 400) {
    return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: envelope.description };
  }
  if (envelope.errorCode === 429) {
    return {
      kind: 'notReady',
      reason: 'rateLimited',
      ...(envelope.retryAfterMs === undefined ? {} : { retryAfterMs: envelope.retryAfterMs }),
      diagnostic: envelope.description,
    };
  }
  return { kind: 'notReady', reason: 'network', diagnostic: envelope.description };
}

function mapSendFailure(envelope: Exclude<ReturnType<typeof parseBotApiEnvelope>, null | { ok: true }>): Exclude<TelegramSendMessageResult, { kind: 'sent' }> {
  if (envelope.errorCode === 429) {
    return envelope.retryAfterMs === undefined
      ? { kind: 'notSent', retry: 'safe', diagnostic: envelope.description }
      : {
          kind: 'notSent',
          retry: 'after',
          retryAfterMs: envelope.retryAfterMs,
          diagnostic: envelope.description,
        };
  }
  if (envelope.errorCode !== null && envelope.errorCode >= 500) {
    return { kind: 'outcomeUnknown' };
  }
  return { kind: 'notSent', retry: 'never', diagnostic: envelope.description };
}

function parseOffset(value: string, allowInitialTail = false): number | null {
  if (allowInitialTail && value === '-1') return -1;
  if (!OFFSET_DIGITS_RE.test(value)) return null;
  const offset = Number(value);
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= TELEGRAM_MAX_UPDATE_OFFSET
    ? offset
    : null;
}

/** Shared by the opaque Channel checkpoint decoder and the Bot API request owner. */
export function isTelegramUpdateOffset(value: string): boolean {
  return parseOffset(value) !== null;
}

function parseTextEntities(value: unknown, text: string | null): readonly TelegramTextEntity[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || text === null) return null;
  const entities: TelegramTextEntity[] = [];
  for (const rawEntity of value) {
    if (!isRecord(rawEntity)) return null;
    const type = readString(rawEntity.type);
    const offset = readSafeInteger(rawEntity.offset);
    const length = readSafeInteger(rawEntity.length);
    const user = isRecord(rawEntity.user) ? rawEntity.user : null;
    const userId = user ? readSafeInteger(user.id) : null;
    if (!type || offset === null || length === null || offset < 0 || length <= 0 || offset + length > text.length) {
      return null;
    }
    entities.push({
      type,
      offset,
      text: text.slice(offset, offset + length),
      userId: userId === null ? null : String(userId),
    });
  }
  return entities;
}

export function readTelegramAddressedCommand(text: string, entities: readonly TelegramTextEntity[]) {
  const entity = entities.find((candidate) => candidate.type === 'bot_command' && candidate.offset === 0);
  if (entity === undefined) return null;
  const match = /^(\/[A-Za-z0-9_]+)@([A-Za-z0-9_]{5,32})$/u.exec(entity.text);
  if (match === null) return null;
  return { command: match[1]!, username: match[2]!.toLowerCase(), text: `${match[1]}${text.slice(entity.text.length)}` };
}

function parseIncomingAttachments(message: JsonRecord, messageId: string): readonly TelegramIncomingAttachment[] {
  const attachments: TelegramIncomingAttachment[] = [];
  const seenFileIds = new Set<string>();
  const uniqueIds = new Set<string>();
  function add(value: unknown, name: string, mediaType: string): void {
    if (!isRecord(value)) return;
    const fileId = readString(value.file_id);
    const uniqueId = readString(value.file_unique_id);
    if (!fileId || seenFileIds.has(fileId) || (uniqueId && uniqueIds.has(uniqueId))) return;
    seenFileIds.add(fileId);
    if (uniqueId) uniqueIds.add(uniqueId);
    const size = readSafeInteger(value.file_size);
    attachments.push({ fileId, name: readString(value.file_name)?.trim() || name,
      mediaType: readString(value.mime_type)?.trim() || mediaType,
      ...(size === null || size < 0 ? {} : { byteLength: size }),
    });
  }
  if (Array.isArray(message.photo)) {
    let bestPhoto: JsonRecord | undefined;
    let bestArea = -1;
    for (const value of message.photo) {
      if (!isRecord(value) || !readString(value.file_id)) continue;
      const width = readSafeInteger(value.width);
      const height = readSafeInteger(value.height);
      if (width === null || width <= 0 || height === null || height <= 0) continue;
      const area = width * height;
      if (area > bestArea) {
        bestArea = area;
        bestPhoto = value;
      }
    }
    if (bestPhoto !== undefined) add(bestPhoto, `photo-${messageId}.jpg`, 'image/jpeg');
  }
  // Telegram also populates document for animations (Bot API Message contract).
  add(message.animation, `animation-${messageId}.mp4`, 'video/mp4');
  add(message.document, `document-${messageId}`, 'application/octet-stream');
  add(message.audio, `audio-${messageId}.mp3`, 'audio/mpeg');
  add(message.voice, `voice-${messageId}.ogg`, 'audio/ogg');
  add(message.video, `video-${messageId}.mp4`, 'video/mp4');
  return attachments;
}

function readIncomingMessageIdentity(value: JsonRecord) {
  const messageId = readSafeInteger(value.message_id);
  const dateSeconds = readSafeInteger(value.date);
  const chat = isRecord(value.chat) ? value.chat : null;
  const chatId = chat ? readSafeInteger(chat.id) : null;
  const chatType = chat ? readString(chat.type) : null;
  if (
    messageId === null
    || dateSeconds === null
    || chatId === null
    || (chatType !== 'private' && chatType !== 'group' && chatType !== 'supergroup' && chatType !== 'channel')
  ) {
    return null;
  }
  // Telegram can pair a chat-authored message with a compatibility `from`
  // user. `sender_chat` is authoritative, so never attribute that message to
  // the synthetic user identity.
  const senderIsChat = Object.hasOwn(value, 'sender_chat');
  const sender = senderIsChat ? null : parseTelegramUser(value.from);
  const messageThreadId = readSafeInteger(value.message_thread_id);
  const isTopicMessage = value.is_topic_message === true;
  return { messageId, dateSeconds, chat, chatId, chatType, sender, messageThreadId, isTopicMessage };
}

function readIncomingMessageText(value: JsonRecord) {
  const nativeText = readString(value.text);
  const text = nativeText ?? readString(value.caption);
  const textEntities = parseTextEntities(nativeText === null ? value.caption_entities : value.entities, text);
  return textEntities === null ? null : { text, textEntities };
}

function readTelegramUpdateId(value: unknown): number | null {
  const updateId = readSafeInteger(value);
  return updateId !== null && updateId >= 0 && updateId <= TELEGRAM_MAX_UPDATE_ID ? updateId : null;
}

function isForwardedMessage(value: JsonRecord): boolean {
  return 'forward_origin' in value
    || 'forward_from' in value
    || 'forward_date' in value
    || value.is_automatic_forward === true;
}

/**
 * Project sender authorization and the notice address without retaining message content. A pairing code is reported
 * only for a new text message a person typed. Shared proof must explicitly address a bot.
 */
export function readTelegramWebhookRouting(value: unknown): Readonly<{
  sender: Readonly<{ chatId: string; messageThreadId: string | null; senderId: string; pairingCode?: string; pairingBotUsername?: string }>;
  statusNoticeChatId?: string;
}> | null {
  if (!isRecord(value)) return null;
  const message = value.message ?? value.edited_message;
  if (!isRecord(message)) return null;
  const identity = readIncomingMessageIdentity(message);
  if (!identity || !identity.sender || identity.sender.isBot) return null;
  if ((Object.hasOwn(message, 'message_thread_id') || identity.isTopicMessage) && identity.messageThreadId === null) return null;
  if ('migrate_to_chat_id' in message || 'migrate_from_chat_id' in message) return null;
  const chatId = String(identity.chatId);
  const newDirectMessage = value.message === message && identity.chatType === 'private'
    && identity.sender.id === identity.chatId && readTelegramUpdateId(value.update_id) !== null
    && readIncomingMessageText(message) !== null;
  const text = readString(message.text);
  const entities = parseTextEntities(message.entities, text);
  const addressed = text !== null && entities !== null ? readTelegramAddressedCommand(text, entities) : null;
  const sharedProof = addressed?.command.toLowerCase() === '/start'
    && (identity.chatType === 'group' || identity.chatType === 'supergroup') ? addressed : null;
  const freshProof = value.message === message && readTelegramUpdateId(value.update_id) !== null
    && !isForwardedMessage(message) && !('via_bot' in message) && !('edit_date' in message) && !('sender_chat' in message);
  const pairingCode = !freshProof || text === null ? null
    : sharedProof ? readConversationPairingCommand(sharedProof.text)?.token
    : newDirectMessage && identity.messageThreadId === null ? readConversationPairingCommand(text)?.token
    : null;
  return {
    sender: {
      chatId,
      // Ordinary replies in a supergroup can have a thread ID without being a forum topic.
      messageThreadId: identity.messageThreadId !== null && (identity.chatType === 'private' || identity.isTopicMessage)
        ? String(identity.messageThreadId)
        : null,
      senderId: String(identity.sender.id),
      ...(pairingCode ? { pairingCode, ...(sharedProof ? { pairingBotUsername: sharedProof.username } : {}) } : {}),
    },
    ...(newDirectMessage ? { statusNoticeChatId: chatId } : {}),
  };
}

function parseIncomingMessage(value: unknown): TelegramIncomingMessage | null {
  if (!isRecord(value)) return null;
  const identity = readIncomingMessageIdentity(value);
  if (!identity) return null;
  const { messageId, dateSeconds, chat, chatId, chatType, sender, messageThreadId, isTopicMessage } = identity;
  const chatTitle = readString(chat?.title)?.trim();
  const senderId = sender?.id ?? null;
  const editDateSeconds = readSafeInteger(value.edit_date);
  const reply = isRecord(value.reply_to_message) ? value.reply_to_message : null;
  const replyToMessageId = reply ? readSafeInteger(reply.message_id) : null;
  // Telegram attaches the creation service message as the implicit reply to
  // ordinary supergroup topic messages. An explicit reply may hide that root.
  const replyChat = reply && isRecord(reply.chat) ? reply.chat : null;
  const topicCreated = reply && isRecord(reply.forum_topic_created) ? reply.forum_topic_created : null;
  const topicLabel = isTopicMessage
    && messageThreadId !== null
    && replyToMessageId === messageThreadId
    && replyChat !== null
    && readSafeInteger(replyChat.id) === chatId
    && topicCreated !== null
    ? readString(topicCreated.name)
    : null;
  const replySender = reply !== null && !Object.hasOwn(reply, 'sender_chat')
    ? parseTelegramUser(reply.from)
    : null;
  const replyToSenderId = replySender?.isBot === true ? replySender.id : null;
  const viaBot = isRecord(value.via_bot) ? value.via_bot : null;
  const viaBotId = viaBot ? readSafeInteger(viaBot.id) : null;
  const content = readIncomingMessageText(value);
  if (content === null) return null;
  return {
    messageId: String(messageId),
    chatId: String(chatId),
    chatType,
    ...(chatTitle ? { chatTitle } : {}),
    messageThreadId: messageThreadId === null ? null : String(messageThreadId),
    isTopicMessage,
    ...(topicLabel ? { topicLabel } : {}),
    senderId: senderId === null ? null : String(senderId),
    senderIsBot: sender?.isBot === true,
    ...(sender?.label === undefined ? {} : { senderLabel: sender.label }),
    ...(sender?.username === undefined ? {} : { senderUsername: sender.username }),
    ...content,
    attachments: parseIncomingAttachments(value, String(messageId)),
    replyToMessageId: replyToMessageId === null ? null : String(replyToMessageId),
    replyToSenderId: replyToSenderId === null ? null : String(replyToSenderId),
    forwarded: isForwardedMessage(value),
    viaBotId: viaBotId === null ? null : String(viaBotId),
    sentAtMs: dateSeconds * 1_000,
    editedAtMs: editDateSeconds === null ? null : editDateSeconds * 1_000,
  };
}

export function readTelegramUpdate(value: unknown): TelegramUpdate | null {
  if (!isRecord(value)) return null;
  const updateId = readTelegramUpdateId(value.update_id);
  if (updateId === null) return null;
  const message = parseIncomingMessage(value.message);
  if (message) return { updateId: String(updateId), kind: 'message', message };
  const editedMessage = parseIncomingMessage(value.edited_message);
  if (editedMessage) return { updateId: String(updateId), kind: 'editedMessage', message: editedMessage };
  return { updateId: String(updateId), kind: 'unsupported', message: null };
}

function jsonBody(value: unknown): Uint8Array {
  return UTF8_ENCODER.encode(JSON.stringify(value));
}

export function createTelegramBotApi(input: Readonly<{
  token: string;
  http: TelegramHttp;
  logger?: Pick<PluginInvocationContext['services']['logger'], 'warn'>;
}>): TelegramBotApi {
  const token = input.token.trim();
  if (!token) throw new Error('Telegram bot token is required');
  const methodUrl = (method: string): string => `${TELEGRAM_BOT_API_BASE_URL}/bot${token}/${method}`;

  async function request(
    method: string,
    body?: unknown,
    options?: TelegramRequestOptions,
  ): Promise<ReturnType<typeof parseBotApiEnvelope>> {
    try {
      const multipart = body instanceof FormData ? new Response(body) : undefined;
      const response = await input.http.request({
        url: methodUrl(method),
        method: 'POST',
        ...(body === undefined ? {} : multipart === undefined
          ? { body: jsonBody(body), headers: { 'content-type': 'application/json' } }
          : { body: new Uint8Array(await multipart.arrayBuffer()), headers: { 'content-type': multipart.headers.get('content-type')! } }),
        redirect: 'error',
      }, options);
      return parseBotApiEnvelope(response.body);
    } catch (error) {
      input.logger?.warn('[Telegram] request failed', {
        failureCause: projectActionFailureCauseV1(error, 'telegram.request', { allowUnknownErrorCode: false }),
      });
      rethrowConversationProviderLifecycleFailureV1(error, options?.signal);
      return null;
    }
  }

  async function changeWebhook<TKind extends 'configured' | 'deleted'>(
    method: 'setWebhook' | 'deleteWebhook',
    kind: TKind,
    body: unknown,
    options?: TelegramRequestOptions,
  ): Promise<{ kind: TKind } | Exclude<TelegramDeleteWebhookResult, { kind: 'deleted' }>> {
    options?.signal?.throwIfAborted();
    const envelope = await request(method, body, options);
    if (!envelope || (!envelope.ok && envelope.errorCode !== null && envelope.errorCode >= 500)) {
      return { kind: 'outcomeUnknown' };
    }
    if (!envelope.ok) return mapReadFailure(envelope);
    return envelope.result === true ? { kind } : { kind: 'outcomeUnknown' };
  }

  async function sendAttachment(method: 'sendPhoto' | 'sendDocument', sendInput: TelegramAttachment,
    options?: TelegramRequestOptions): Promise<TelegramSendMessageResult> {
    if (!sendInput.chatId || !sendInput.filename || !sendInput.mime) return { kind: 'notSent', retry: 'never' };
    const field = method === 'sendPhoto' ? 'photo' : 'document';
    const form = new FormData();
    form.set('chat_id', sendInput.chatId);
    if (sendInput.messageThreadId !== undefined) form.set('message_thread_id', sendInput.messageThreadId);
    if (sendInput.caption !== undefined) form.set('caption', sendInput.caption);
    form.set(field, new Blob([Uint8Array.from(sendInput.bytes).buffer], { type: sendInput.mime }), sendInput.filename);
    const envelope = await request(method, form, options);
    if (!envelope) return { kind: 'outcomeUnknown' };
    if (!envelope.ok) return mapSendFailure(envelope);
    const result = isRecord(envelope.result) ? envelope.result : null;
    const messageId = result ? readSafeInteger(result.message_id) : null;
    return messageId === null ? { kind: 'outcomeUnknown' } : { kind: 'sent', messageId: String(messageId) };
  }

  return {
    async sendPhoto(sendInput, options) {
      if (!sendInput.mime.startsWith('image/')) return { kind: 'notSent', retry: 'never' };
      return sendAttachment('sendPhoto', sendInput, options);
    },
    async sendDocument(sendInput, options) {
      return sendAttachment('sendDocument', sendInput, options);
    },
    async downloadFile(file, options) {
      options?.signal?.throwIfAborted();
      const unsupported = { kind: 'notReady', reason: 'unsupported', diagnostic: 'The Telegram attachment is unavailable or exceeds the Cloud Bot API 20 MiB download limit.' } as const;
      if (file.byteLength !== undefined && file.byteLength > TELEGRAM_MAX_DOWNLOAD_FILE_BYTES) return unsupported;
      const envelope = await request('getFile', { file_id: file.fileId }, options);
      options?.signal?.throwIfAborted();
      if (!envelope) return { kind: 'notReady', reason: 'network' };
      if (!envelope.ok) {
        const failure = mapReadFailure(envelope);
        return { kind: 'notReady', reason: failure.kind === 'providerConflict' ? 'providerConflict' : failure.reason,
          ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
          diagnostic: 'Telegram could not resolve the attachment.',
        };
      }
      const result = isRecord(envelope.result) ? envelope.result : null;
      const size = result ? readSafeInteger(result.file_size) : null;
      if (size !== null && size > TELEGRAM_MAX_DOWNLOAD_FILE_BYTES) return unsupported;
      const path = result ? readString(result.file_path) : null;
      if (!path || path.startsWith('/') || URI_SCHEME_RE.test(path) || path.includes('\\') || path.includes('?') || path.includes('#')) return unsupported;
      // Decode each segment before checking traversal, then encode it as one
      // path segment. No native path can change the authenticated file origin.
      let segments: string[];
      try { segments = path.split('/').map(segment => decodeURIComponent(segment)); }
      catch { return unsupported; }
      if (segments.some(segment => !segment || segment === '.' || segment === '..' || INVALID_PATH_SEGMENT_RE.test(segment))) return unsupported;
      const url = `${TELEGRAM_BOT_API_BASE_URL}/file/bot${token}/${segments.map(segment => encodeURIComponent(segment)).join('/')}`;
      try {
        const response = await input.http.request({ url, method: 'GET', redirect: 'error' }, options);
        options?.signal?.throwIfAborted();
        if (response.status < 200 || response.status >= 300 || response.finalUrl !== url) {
          return { kind: 'notReady', reason: 'network', diagnostic: 'Telegram could not download the attachment.' };
        }
        if (response.body.byteLength > TELEGRAM_MAX_DOWNLOAD_FILE_BYTES) return unsupported;
        return { kind: 'downloaded', bytes: response.body };
      } catch (error) {
        rethrowConversationProviderLifecycleFailureV1(error, options?.signal);
        return { kind: 'notReady', reason: 'network', diagnostic: 'Telegram could not download the attachment.' };
      }
    },

    async getMe(options) {
      const envelope = await request('getMe', undefined, options);
      if (!envelope) return { kind: 'notReady', reason: 'network' };
      if (!envelope.ok) return mapReadFailure(envelope);
      const result = isRecord(envelope.result) ? envelope.result : null;
      const id = result ? readSafeInteger(result.id) : null;
      const username = result ? readString(result.username) : null;
      const displayName = result ? readString(result.first_name) : null;
      if (id === null || !username || !displayName || result?.is_bot !== true) {
        return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Telegram returned an invalid bot identity.' };
      }
      return {
        id: String(id),
        username,
        displayName,
        canReadAllGroupMessages: result?.can_read_all_group_messages === true,
        hasTopicsEnabled: result?.has_topics_enabled === true,
      };
    },

    async getWebhookInfo(options) {
      const envelope = await request('getWebhookInfo', undefined, options);
      if (!envelope) return { kind: 'notReady', reason: 'network' };
      if (!envelope.ok) return mapReadFailure(envelope);
      const result = isRecord(envelope.result) ? envelope.result : null;
      const url = result ? readString(result.url) : null;
      const pendingUpdateCount = result ? readSafeInteger(result.pending_update_count) : null;
      if (url === null || pendingUpdateCount === null || pendingUpdateCount < 0) {
        return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Telegram returned invalid webhook information.' };
      }
      return { url, pendingUpdateCount };
    },

    async setWebhook({ url, secretToken }, options) {
      const target = URL.parse(url);
      if (target?.protocol !== 'https:' || target.username || target.password || !WEBHOOK_SECRET_TOKEN_RE.test(secretToken)) {
        return { kind: 'notReady', reason: 'invalidConfiguration' };
      }
      // Telegram suspends getUpdates until the separately confirmed deleteWebhook.
      return changeWebhook('setWebhook', 'configured', {
        url: target.href, secret_token: secretToken, allowed_updates: TELEGRAM_CHANNEL_UPDATE_TYPES,
      }, options);
    },

    deleteWebhook(options) {
      // Omit `drop_pending_updates` deliberately. Telegram documents that its
      // default is false, so a confirmed switch back to polling leaves queued
      // user updates available to the canonical checkpointed-pull owner.
      return changeWebhook('deleteWebhook', 'deleted', undefined, options);
    },

    async getChat(chatInput, options) {
      const chatId = chatInput.chatId.trim();
      if (!chatId) {
        return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Telegram chat ID is required.' };
      }
      const envelope = await request('getChat', { chat_id: chatId }, options);
      if (!envelope) return { kind: 'notReady', reason: 'network' };
      if (!envelope.ok) return mapReadFailure(envelope);
      const result = isRecord(envelope.result) ? envelope.result : null;
      const id = result ? readSafeInteger(result.id) : null;
      const type = result ? readString(result.type) : null;
      if (
        id === null
        || (type !== 'private' && type !== 'group' && type !== 'supergroup' && type !== 'channel')
      ) {
        return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Telegram returned an invalid chat.' };
      }
      const title = result ? readString(result.title) : null;
      const firstName = result ? readString(result.first_name) : null;
      const username = result ? readString(result.username) : null;
      return {
        id: String(id),
        type,
        label: title || firstName || username || null,
        isForum: result?.is_forum === true,
      };
    },

    async getUpdates(requestInput, options) {
      const offset = parseOffset(requestInput.offset, requestInput.initialBaseline === true);
      if (
        offset === null
        || !Number.isInteger(requestInput.limit)
        || requestInput.limit < 1
        || requestInput.limit > TELEGRAM_MAX_GET_UPDATES_LIMIT
        || !Number.isInteger(requestInput.timeoutSeconds)
        || requestInput.timeoutSeconds < 0
        || requestInput.timeoutSeconds > TELEGRAM_MAX_LONG_POLL_TIMEOUT_SECONDS
      ) {
        return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Invalid Telegram polling request.' };
      }
      const envelope = await request('getUpdates', {
        offset,
        limit: requestInput.limit,
        timeout: requestInput.timeoutSeconds,
        allowed_updates: TELEGRAM_CHANNEL_UPDATE_TYPES,
      }, options);
      if (!envelope) return { kind: 'notReady', reason: 'network' };
      // Telegram serves one exclusive getUpdates consumer. A 409 here is the
      // restart-overlap conflict that Channels' bounded poll-failure budget
      // retries with its shared backoff curve; other Bot API 409s remain
      // permanent conflicts. The bounded conflict delay is local Channels
      // policy, not provider evidence, so no `retry_after` value crosses this
      // boundary for a 409.
      if (!envelope.ok) {
        return envelope.errorCode === 409
          ? {
              kind: 'providerConflict',
              diagnostic: envelope.description,
            }
          : mapReadFailure(envelope);
      }
      if (!Array.isArray(envelope.result)) {
        return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Telegram returned invalid updates.' };
      }
      const normalizedUpdates: TelegramUpdate[] = [];
      let highestUpdateId = offset < 0 ? -1 : offset - 1;
      for (const rawUpdate of envelope.result) {
        const update = readTelegramUpdate(rawUpdate);
        if (update === null) {
          return { kind: 'notReady', reason: 'invalidConfiguration', diagnostic: 'Telegram returned an invalid update.' };
        }
        normalizedUpdates.push(update);
        const updateIdNum = Number(update.updateId);
        if (updateIdNum > highestUpdateId) highestUpdateId = updateIdNum;
      }
      return {
        kind: 'updates',
        updates: normalizedUpdates,
        checkpointAfter: String(highestUpdateId + 1),
      };
    },

    async createForumTopic(topicInput, options) {
      // Native Bot API topic-name boundary, not a Channels content limit.
      if (!topicInput.chatId || !topicInput.name.trim() || [...topicInput.name].length > TELEGRAM_MAX_TOPIC_NAME_CODE_POINTS) {
        return { kind: 'notSent', retry: 'never', diagnostic: 'Invalid Telegram topic name.' };
      }
      const envelope = await request('createForumTopic', { chat_id: topicInput.chatId, name: topicInput.name }, options);
      if (!envelope) return { kind: 'outcomeUnknown' };
      if (!envelope.ok) return mapSendFailure(envelope);
      const result = isRecord(envelope.result) ? envelope.result : null;
      const messageThreadId = result ? readSafeInteger(result.message_thread_id) : null;
      return messageThreadId !== null && messageThreadId > 0
        ? { kind: 'created', messageThreadId: String(messageThreadId) }
        : { kind: 'outcomeUnknown' };
    },

    async sendMessage(sendInput, options) {
      if (!sendInput.chatId || !sendInput.text) {
        return { kind: 'notSent', retry: 'never', diagnostic: 'Invalid Telegram message.' };
      }
      const replyToMessageId = sendInput.replyToMessageId ? parseOffset(sendInput.replyToMessageId) : null;
      if (sendInput.replyToMessageId !== undefined && replyToMessageId === null) {
        return { kind: 'notSent', retry: 'never', diagnostic: 'Invalid Telegram reply target.' };
      }
      const messageThreadId = sendInput.messageThreadId ? parseOffset(sendInput.messageThreadId) : null;
      if (sendInput.messageThreadId !== undefined && messageThreadId === null) {
        return { kind: 'notSent', retry: 'never', diagnostic: 'Invalid Telegram message thread.' };
      }
      const envelope = await request('sendMessage', {
        chat_id: sendInput.chatId,
        text: sendInput.text,
        ...(sendInput.suppressLinkPreview ? { link_preview_options: { is_disabled: true } } : {}),
        ...(replyToMessageId === null ? {} : { reply_parameters: { message_id: replyToMessageId } }),
        ...(messageThreadId === null ? {} : { message_thread_id: messageThreadId }),
      }, options);
      if (!envelope) return { kind: 'outcomeUnknown' };
      if (!envelope.ok) return mapSendFailure(envelope);
      const result = isRecord(envelope.result) ? envelope.result : null;
      const messageId = result ? readSafeInteger(result.message_id) : null;
      return messageId === null
        ? { kind: 'outcomeUnknown' }
        : { kind: 'sent', messageId: String(messageId) };
    },
  };
}
