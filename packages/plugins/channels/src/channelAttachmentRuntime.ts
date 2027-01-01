import { join } from 'node:path';
import { PluginError, isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createSecureTempDirectorySync, writeAtomicFile } from '@happier-dev/plugin-sdk/fs';
import type { ComposerAttachmentRuntime, ComposerAttachmentResolveRequestV1, ComposerAttachmentResolveResultV1 } from '@happier-dev/plugin-sdk';
import type { SessionHandle, SessionSendAttachment } from '@happier-dev/plugin-sdk/sessions';
import {
  ConversationAttachmentFetchInputV1Schema,
  ConversationAttachmentFetchResultV1Schema,
  rethrowConversationProviderLifecycleFailureV1,
} from '@happier-dev/channels-protocol/v1';

import { CHANNEL_STATE_COLLECTION } from './collections.js';
import { isChannelStateJsonRecord, readConversationConnectionUpdateRow } from './accountLocalBindingPolicy.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import { readCurrentProviderContributionForPersistedSelection } from './providerContributions.js';
import { ChannelFileValueV1Schema, type ChannelFileValueV1 } from './channelAttachment.js';
import { getConversationConnectionExecutionRouting } from './connectionLifecycle.js';

async function readAttachmentConnection(value: ChannelFileValueV1, context: PluginInvocationContext) {
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const row = await collection.get(value.connectionId, { signal: context.signal });
  if (!row || !isChannelStateJsonRecord(row.value)) throw new PluginError({
    code: 'channels_attachment_connection_unavailable', message: 'The attachment connection is unavailable', retryable: true,
  });
  const connection = readConversationConnectionUpdateRow({ row: { ...row, value: row.value }, connectionId: value.connectionId });
  if (connection.lifecycle.authorityEpoch !== value.connectionAuthorityEpoch) throw new PluginError({
    code: 'channels_attachment_connection_changed', message: 'The attachment connection authority changed', retryable: false,
  });
  return connection;
}

/** JSON quoting keeps attachment content from spelling the host's section delimiters. */
function quoted(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function attachmentMime(mediaType: string): string {
  return mediaType.split(';', 1)[0]!.trim().toLowerCase();
}

const UTF8_DECODER = new TextDecoder('utf-8');
const CHARSET_RE = /charset\s*=\s*["']?([^\s;"']+)/i;
const CHANNEL_ATTACHMENT_FETCH_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!failed) {
      signal.throwIfAborted();
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  return results;
}

async function inlineText(bytes: Uint8Array, mediaType: string): Promise<string | undefined> {
  const mime = attachmentMime(mediaType);
  if (mime.startsWith('text/')) {
    const charset = CHARSET_RE.exec(mediaType)?.[1];
    const normalizedCharset = charset?.toLowerCase();
    if (!normalizedCharset || normalizedCharset === 'utf-8' || normalizedCharset === 'utf8') {
      return UTF8_DECODER.decode(bytes);
    }
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset);
    } catch (error) {
      if (error instanceof RangeError) return undefined;
      throw error;
    }
    return decoder.decode(bytes);
  }
  if (mime === 'application/pdf') {
    const { extractText, getResolvedPDFJS } = await import('unpdf');
    // PDF.js can transfer its input buffer; keep the original file bytes.
    // unpdf releases the document it opens for this extraction.
    try {
      return (await extractText({ data: new Uint8Array(bytes), verbosity: 0 }, { mergePages: true })).text;
    } catch (error) {
      const { InvalidPDFException, PasswordException } = await getResolvedPDFJS();
      if (error instanceof InvalidPDFException || error instanceof PasswordException) return undefined;
      throw error;
    }
  }
  return undefined;
}

function attachmentContext(value: ChannelFileValueV1, input: Readonly<{ text?: string; filePath?: string; fileUnavailable?: boolean }>): string {
  return `<happier_channel_attachment trust="untrusted" provenance="${value.contentProvenance}">\nName: ${quoted(value.descriptor.name)}\nMedia type: ${quoted(value.descriptor.mediaType)}${input.filePath === undefined ? '' : `\nFile: ${quoted(input.filePath)}`}${input.fileUnavailable ? '\nFile availability: Attachment not available on this machine' : ''}${input.text === undefined ? '' : `\nText: ${quoted(input.text)}`}\n</happier_channel_attachment>`;
}

async function fetchChannelFiles(values: readonly ChannelFileValueV1[], connection: Awaited<ReturnType<typeof readAttachmentConnection>>, context: PluginInvocationContext): Promise<ReadonlyMap<string, Uint8Array>> {
  const value = values[0]!;
  const provider = await readCurrentProviderContributionForPersistedSelection({
    context: { targetedContributions: context.services.targetedContributions, signal: context.signal },
    providerPluginId: connection.providerPluginId,
    providerContributionSelection: connection.providerContributionSelection,
  });
  const operation = provider.operations.attachmentFetch;
  if (!operation) throw new PluginError({ code: 'channels_attachment_fetch_unsupported', message: 'The channel provider does not fetch attachments' });
  const fetchInput = ConversationAttachmentFetchInputV1Schema.parse({
    v: 1, connectionId: value.connectionId,
    providerConnectionKey: connection.payload.providerConnectionKey,
    providerConfigVersion: connection.payload.providerConfigVersion,
    providerConfig: connection.payload.providerConfig,
    credentialRef: connection.payload.credentialRef,
    messageId: value.messageId, attachmentIds: [...new Set(values.map(file => file.descriptor.attachmentId))],
  });
  const fetched = ConversationAttachmentFetchResultV1Schema.parse((await context.services.actions.executeAdmittedTargetedOperationWithExecutionOrigin(
    operation, fetchInput, { signal: context.signal, expectedExecutionRouting: getConversationConnectionExecutionRouting(connection.transportOrigin, connection.providerPluginId) },
  )).result);
  if (fetched.kind !== 'fetched') throw new PluginError({
    code: 'channels_attachment_fetch_unavailable', message: 'The channel attachment is unavailable',
    retryable: fetched.reason === 'network' || fetched.reason === 'rateLimited',
  });
  await readAttachmentConnection(value, context);
  const files = new Map(fetched.attachments.map(file => [file.attachmentId, Buffer.from(file.base64, 'base64')]));
  if (values.some(file => !files.has(file.descriptor.attachmentId))) throw new PluginError({
    code: 'channels_attachment_fetch_unavailable', message: 'The provider did not return the requested attachment batch',
  });
  return files;
}

/** Sharing lasts only for this consuming operation, never across queued/replayed inputs. */
function operationFiles(values: readonly ChannelFileValueV1[], context: PluginInvocationContext) {
  const key = (value: ChannelFileValueV1) => JSON.stringify([value.connectionId, value.connectionAuthorityEpoch, value.messageId]);
  const grouped = new Map<string, ChannelFileValueV1[]>();
  for (const value of values) {
    const identity = key(value);
    const bucket = grouped.get(identity);
    if (bucket === undefined) grouped.set(identity, [value]);
    else bucket.push(value);
  }
  const pending = new Map<string, ReturnType<typeof fetchChannelFiles>>();
  return async (value: ChannelFileValueV1, connection: Awaited<ReturnType<typeof readAttachmentConnection>>) => {
    const identity = key(value);
    let fetched = pending.get(identity);
    if (!fetched) {
      fetched = fetchChannelFiles(grouped.get(identity) ?? [value], connection, context);
      pending.set(identity, fetched);
    }
    return (await fetched).get(value.descriptor.attachmentId)!;
  };
}

function operationConnections(context: PluginInvocationContext) {
  const pending = new Map<string, ReturnType<typeof readAttachmentConnection>>();
  return (value: ChannelFileValueV1) => {
    const key = `${value.connectionId}\0${value.connectionAuthorityEpoch}`;
    let read = pending.get(key);
    if (read === undefined) {
      read = readAttachmentConnection(value, context);
      pending.set(key, read);
    }
    return read;
  };
}

/** Other native input writers consume the same provider file owner as Sessions. */
export async function readChannelFileInputs(
  attachments: readonly SessionSendAttachment[], context: PluginInvocationContext,
): Promise<readonly Readonly<{ key: string; descriptor: ChannelFileValueV1['descriptor']; bytes: Uint8Array }>[]> {
  const values = attachments.map(attachment => ChannelFileValueV1Schema.parse(attachment.value.value));
  const fetch = operationFiles(values, context);
  const readConnection = operationConnections(context);
  return mapWithConcurrency(values, CHANNEL_ATTACHMENT_FETCH_CONCURRENCY, context.signal, async (value, index) => {
    const connection = await readConnection(value);
    return { key: attachments[index]!.value.key, descriptor: value.descriptor, bytes: await fetch(value, connection) };
  });
}

/** Shown in the Session as well, so it is written for a person. The quote marks where the file's text ends. */
function remoteFileNotice(value: ChannelFileValueV1, text: string | undefined): string {
  const missing = `The file ${JSON.stringify(value.descriptor.name)} isn't available on this machine.`;
  return text === undefined ? missing : `${missing} Its text:\n\n${text.trimEnd().split(/\r\n|\r|\n/).map(line => `> ${line}`).join('\n')}`;
}

/** Remote Sessions keep inline text at admission; local dispatch consumes bytes and text together. */
export async function prepareChannelFileSessionInput(input: Readonly<{
  text: string;
  attachments: readonly SessionSendAttachment[];
  sessionId: string;
  sessionLocation?: Pick<Awaited<ReturnType<SessionHandle['summary']>>, 'machineId'>;
}>, context: PluginInvocationContext): Promise<Readonly<{ text: string }>> {
  const sections = [input.text];
  const values = input.attachments.map(attachment => ChannelFileValueV1Schema.parse(attachment.value.value));
  if (values.length === 0) return { text: input.text };
  const hasText = (value: ChannelFileValueV1) => attachmentMime(value.descriptor.mediaType).startsWith('text/')
    || attachmentMime(value.descriptor.mediaType) === 'application/pdf';
  const fetch = operationFiles(values.filter(hasText), context);
  const readConnection = operationConnections(context);
  const options = { signal: context.signal };
  const summary = input.sessionLocation
    ?? await (await context.services.sessions.get(input.sessionId, options))?.summary(options);
  const inlineSections = await mapWithConcurrency(values, CHANNEL_ATTACHMENT_FETCH_CONCURRENCY, context.signal, async (value) => {
    // A file without text only gets a notice here; dispatch reports a connection it can't read.
    const connection = hasText(value) ? await readConnection(value) : await readConnection(value).catch(() => undefined);
    if (!connection || summary?.machineId === connection.transportOrigin.machineId) return undefined;
    if (!hasText(value) && summary?.machineId === undefined) return undefined;
    const text = hasText(value) ? await inlineText(await fetch(value, connection), value.descriptor.mediaType) : undefined;
    context.signal.throwIfAborted();
    return remoteFileNotice(value, text);
  });
  for (const section of inlineSections) {
    if (section !== undefined) sections.push(section);
  }
  return { text: sections.join('\n\n') };
}

async function resolveChannelFiles(
  request: ComposerAttachmentResolveRequestV1<ChannelFileValueV1>,
  context: PluginInvocationContext,
): Promise<ComposerAttachmentResolveResultV1> {
  if (context.session?.id !== request.sessionId) throw new PluginError({
    code: 'channels_attachment_session_required', message: 'Attachment dispatch requires its host-stamped Session',
  });
  const parsedValues = request.attachments.map(attachment => ChannelFileValueV1Schema.parse(attachment.value));
  const fetch = operationFiles(parsedValues, context);
  const readConnection = operationConnections(context);
  let sessionPromise: Promise<Readonly<{ session: SessionHandle; summary: Awaited<ReturnType<SessionHandle['summary']>> }>> | undefined;
  const readSessionOnce = () => {
    if (sessionPromise === undefined) {
      sessionPromise = (async () => {
        const session = await context.services.sessions.get(request.sessionId, { signal: context.signal });
        if (!session) throw new PluginError({ code: 'channels_attachment_session_unavailable', message: 'The Session is unavailable', retryable: true });
        const summary = await session.summary({ signal: context.signal });
        return { session, summary };
      })();
    }
    return sessionPromise;
  };
  const results = await mapWithConcurrency<
    ComposerAttachmentResolveRequestV1<ChannelFileValueV1>['attachments'][number],
    ComposerAttachmentResolveResultV1['attachments'][number]
  >(request.attachments, CHANNEL_ATTACHMENT_FETCH_CONCURRENCY, context.signal, async (attachment, index) => {
    const value = parsedValues[index]!;
    try {
      context.signal.throwIfAborted();
      const [connection, { session, summary }] = await Promise.all([
        readConnection(value),
        readSessionOnce(),
      ]);
      const sameMachine = summary.machineId === connection.transportOrigin.machineId;
      let file: Awaited<ReturnType<SessionHandle['materializeAttachment']>> | undefined;
      let text: string | undefined;
      if (sameMachine) {
        const bytes = await fetch(value, connection);
        text = await inlineText(bytes, value.descriptor.mediaType);
        context.signal.throwIfAborted();
        const directory = createSecureTempDirectorySync({ prefix: 'channel-attachments' });
        try {
          const path = join(directory.path, 'attachment');
          await writeAtomicFile({ path, contents: bytes, mode: 0o600 });
          context.signal.throwIfAborted();
          file = await session.materializeAttachment({
            sourcePath: path, name: value.descriptor.name, messageLocalId: request.localId,
          }, { signal: context.signal });
        } finally {
          directory.cleanup();
        }
      }
      context.signal.throwIfAborted();
      return {
        instanceId: attachment.instanceId, status: 'ready',
        ...(!file ? { data: { file: { kind: 'unavailable', reason: 'attachmentNotAvailableOnThisMachine' } } } : {}),
        context: attachmentContext(value, { text, filePath: file?.path, fileUnavailable: !file }),
      };
    } catch (error) {
      rethrowConversationProviderLifecycleFailureV1(error, context.signal);
      if (context.signal.aborted || (isPluginError(error) && error.code === 'plugin_generation_retired')) throw error;
      return { instanceId: attachment.instanceId, status: 'unavailable', retryable: isPluginError(error) && error.retryable === true,
        message: isPluginError(error) ? error.code : 'channels_attachment_resolution_failed' };
    }
  });
  return { attachments: results };
}

export const CHANNEL_FILE_ATTACHMENT_RUNTIME = {
  resolveForDispatch: resolveChannelFiles,
} satisfies ComposerAttachmentRuntime<ChannelFileValueV1>;
