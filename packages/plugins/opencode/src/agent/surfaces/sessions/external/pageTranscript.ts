import type {
  AgentExternalSessionsTranscriptPage,
  AgentExternalSessionTranscriptItem,
  AgentExternalSessionsManagedEndpointRead,
} from '@happier-dev/plugin-sdk/sessions/external';
import { fitAgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';

import {
  measureOpenCodeTranscriptItemBytes,
  readOpenCodeTranscriptBackwardWindow,
} from '../../../runtime/server/transcript/indexedTranscript.js';
import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import {
  createOpenCodeExternalSessionClient,
  type OpenCodeExternalSessionSource,
} from './client.js';
import {
  projectOpenCodeExternalSessionMessage,
  unsupportedOpenCodeRecordDiagnostics,
} from './messages.js';
import {
  encodeOpenCodeExternalAfterCursor,
  readOpenCodeSessionCreatedAtMs,
  countSettledOpenCodeMessages,
} from './readAfterTranscript.js';

type OpenCodeTranscriptPageCursorV1 = Readonly<{
  v: 1;
  kind: 'opencodeTranscriptPage';
  /** The vendor continuation this page resumes from; null resumes at the newest message. */
  before: string | null;
  sessionCreatedAtMs: number;
  /**
   * When the previous page stopped inside one native message, its id plus the
   * number of its newest semantic items already served. The next page re-reads
   * that exact message at its own scope anchor and serves the older remainder.
   * One OpenCode message can expand to more semantic items than a page allows,
   * so this source-bound subitem identity keeps backward paging lossless.
   */
  messageId?: string;
  subIndex?: number;
}>;

function encodeOpenCodeTranscriptPageCursor(value: OpenCodeTranscriptPageCursorV1): string {
  return Buffer.from(JSON.stringify({
    v: value.v,
    kind: value.kind,
    before: value.before,
    sessionCreatedAtMs: value.sessionCreatedAtMs,
    ...(value.messageId !== undefined && value.subIndex !== undefined
      ? { messageId: value.messageId, subIndex: value.subIndex }
      : {}),
  }), 'utf8').toString('base64url');
}

function decodeOpenCodeTranscriptPageCursor(raw: string): OpenCodeTranscriptPageCursorV1 | null {
  try {
    const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
    const before = Reflect.get(decoded, 'before');
    const sessionCreatedAtMs = Reflect.get(decoded, 'sessionCreatedAtMs');
    const rawMessageId = Reflect.get(decoded, 'messageId');
    const rawSubIndex = Reflect.get(decoded, 'subIndex');
    const intraMessage = rawMessageId !== undefined || rawSubIndex !== undefined;
    if (
      (intraMessage && (typeof rawMessageId !== 'string' || rawMessageId.length === 0))
      || (intraMessage
        && (typeof rawSubIndex !== 'number' || !Number.isSafeInteger(rawSubIndex) || rawSubIndex < 1))
    ) {
      return null;
    }
    return Reflect.get(decoded, 'v') === 1
      && Reflect.get(decoded, 'kind') === 'opencodeTranscriptPage'
      && (before === null || (typeof before === 'string' && before.length > 0))
      && typeof sessionCreatedAtMs === 'number'
      && Number.isSafeInteger(sessionCreatedAtMs)
      && sessionCreatedAtMs >= 0
      ? {
        v: 1,
        kind: 'opencodeTranscriptPage',
        before,
        sessionCreatedAtMs,
        ...(intraMessage ? { messageId: rawMessageId as string, subIndex: rawSubIndex as number } : {}),
      }
      : null;
  } catch {
    return null;
  }
}

function sourceChangedPage() {
  return {
    items: [],
    nextCursor: null,
    tailCursor: null,
    hasMore: false,
    truncated: true,
  } as const;
}

function readOpenCodeMessageId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const info = Reflect.get(raw, 'info');
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  const id = Reflect.get(info, 'id');
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export async function pageOpenCodeTranscript(params: Readonly<{
  source: OpenCodeExternalSessionSource;
  dialect: OpenCodeServerDialect;
  providerSessionId: string;
  direction: 'older';
  cursor?: string;
  maxBytes: number;
  maxItems: number;
  signal?: AbortSignal;
  env?: Readonly<Record<string, string | undefined>>;
  managedEndpointRead?: AgentExternalSessionsManagedEndpointRead;
}>): Promise<Readonly<{
  items: readonly AgentExternalSessionTranscriptItem[];
  nextCursor: string | null;
  tailCursor: string | null;
  hasMore: boolean;
  truncated?: boolean;
  diagnostics?: AgentExternalSessionsTranscriptPage['diagnostics'];
}>> {
  const client = await createOpenCodeExternalSessionClient({
    source: params.source,
    dialect: params.dialect,
    ...(params.env ? { env: params.env } : {}),
    ...(params.managedEndpointRead ? { managedEndpointRead: params.managedEndpointRead } : {}),
  });
  try {
    const maxItems = Math.max(1, Math.trunc(params.maxItems));
    const decodedCursor = params.cursor
      ? decodeOpenCodeTranscriptPageCursor(params.cursor)
      : null;
    if (params.cursor && !decodedCursor) return sourceChangedPage();
    const expectedSessionCreatedAtMs = decodedCursor?.sessionCreatedAtMs ?? null;
    const sessionCreatedAtMs = readOpenCodeSessionCreatedAtMs(
      await client.sessionGet({
        sessionId: params.providerSessionId,
        ...(params.signal ? { signal: params.signal } : {}),
      }),
      params.providerSessionId,
    );
    if (
      sessionCreatedAtMs === null
      || (
        expectedSessionCreatedAtMs !== null
        && sessionCreatedAtMs !== expectedSessionCreatedAtMs
      )
    ) {
      return sourceChangedPage();
    }
    const resumeMessageId = decodedCursor?.messageId ?? null;
    const resumeSubIndex = decodedCursor?.subIndex ?? 0;
    // A mid-message resume re-reads the exact boundary message at this page's
    // own scope anchor. A boundary that no longer returns that message is a
    // moved source, not a page: fail closed instead of guessing positions.
    const intraMessageResume = resumeMessageId !== null && resumeSubIndex > 0;
    const readNativePage = (limit: number) => client.sessionMessagesList({
      sessionId: params.providerSessionId,
      limit,
      ...(decodedCursor?.before ? { before: decodedCursor.before } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    let pageResult = await readNativePage(intraMessageResume ? 1 : maxItems);
    let rawMessages = pageResult.items;
    if (intraMessageResume
      && (rawMessages.length !== 1 || readOpenCodeMessageId(rawMessages[0]) !== resumeMessageId)
    ) {
      return sourceChangedPage();
    }
    let newestMessageId = params.cursor ? null : readOpenCodeMessageId(rawMessages[countSettledOpenCodeMessages(rawMessages) - 1]);

    let unsupportedPositions: number[] = [];
    const readPage = (
      messages: readonly unknown[],
      rawItemLimit: number,
      startSubIndex = 0,
    ) => readOpenCodeTranscriptBackwardWindow({
      messages,
      endIndex: messages.length,
      maxBytes: params.maxBytes,
      maxItems,
      rawItemLimit,
      ...(startSubIndex > 0 ? { startSubIndex } : {}),
      mapMessage: (message, index) => {
        const projection = projectOpenCodeExternalSessionMessage(message, params.providerSessionId);
        if (projection.disposition === 'unsupported') unsupportedPositions.push(index);
        return projection.items.map((item, position) => ({
          item, index, subIndex: position > 0 ? projection.items.length - position : 0,
        }));
      },
      measureItemBytes: ({ item }) => measureOpenCodeTranscriptItemBytes(item),
    });
    let page = readPage(rawMessages, intraMessageResume ? 1 : maxItems, resumeSubIndex);
    // A multi-message page whose window stopped early is re-scoped to the exact
    // number of whole messages that fit (`wholeFitCount`), so the vendor
    // continuation aligns with what was served instead of collapsing to 1.
    // Fall back to `limit: 1` only when at most one message fits (or when a
    // concurrent update causes the re-scoped window to stop early again).
    if (page.nextIndex > 0 && rawMessages.length > 1) {
      const wholeFitCount = rawMessages.length - page.nextIndex;
      const alignedLimit = Math.max(1, wholeFitCount);
      pageResult = await readNativePage(alignedLimit);
      rawMessages = pageResult.items;
      unsupportedPositions = [];
      page = readPage(rawMessages, alignedLimit);
      if (alignedLimit > 1 && page.nextIndex > 0 && rawMessages.length > 1) {
        pageResult = await readNativePage(1);
        rawMessages = pageResult.items;
        unsupportedPositions = [];
        page = readPage(rawMessages, 1);
      }
      if (!params.cursor) {
        newestMessageId = readOpenCodeMessageId(rawMessages[countSettledOpenCodeMessages(rawMessages) - 1]) ?? newestMessageId;
      }
    }
    const tailCursor = decodedCursor === null
      ? encodeOpenCodeExternalAfterCursor({
        v: 3,
        kind: 'opencodeAfter',
        messageId: newestMessageId,
        sessionCreatedAtMs,
      })
      : null;
    // When the window stopped inside the boundary message, the continuation
    // anchors there instead of advancing the vendor cursor past unserved items.
    const boundaryMessageId = page.nextSubIndex > 0
      ? readOpenCodeMessageId(rawMessages.at(page.nextIndex - 1))
      : null;
    const nextCursor = boundaryMessageId !== null
      ? encodeOpenCodeTranscriptPageCursor({
        v: 1,
        kind: 'opencodeTranscriptPage',
        before: decodedCursor?.before ?? null,
        sessionCreatedAtMs,
        messageId: boundaryMessageId,
        subIndex: page.nextSubIndex,
      })
      : pageResult.nextCursor === null
        ? null
        : encodeOpenCodeTranscriptPageCursor({
          v: 1,
          kind: 'opencodeTranscriptPage',
          before: pageResult.nextCursor,
          sessionCreatedAtMs,
        });
    const nativeCursors = new Map<number, string | null>([[rawMessages.length, pageResult.nextCursor]]);
    const build = async (start: number, end: number) => {
      let continuation = nextCursor;
      const first = page.items[start];
      if (start > 0 && first) {
        // The vendor cursor must skip exactly the whole messages this result
        // serves. Inside a message, re-read it from the cursor just before it.
        const wholeCount = rawMessages.length - first.index - (first.subIndex > 0 ? 1 : 0);
        let before = wholeCount === 0 ? decodedCursor?.before ?? null : nativeCursors.get(wholeCount);
        if (before === undefined) {
          const scoped = await readNativePage(wholeCount);
          const expected = rawMessages.at(-wholeCount);
          if (scoped.items.length !== wholeCount || !scoped.nextCursor
            || readOpenCodeMessageId(scoped.items[0]) !== readOpenCodeMessageId(expected)) {
            return sourceChangedPage();
          }
          before = scoped.nextCursor;
          nativeCursors.set(wholeCount, before);
        }
        continuation = encodeOpenCodeTranscriptPageCursor({
          v: 1,
          kind: 'opencodeTranscriptPage',
          before,
          sessionCreatedAtMs,
          ...(first.subIndex > 0 ? {
            messageId: readOpenCodeMessageId(rawMessages[first.index])!,
            subIndex: first.subIndex,
          } : {}),
        });
      }
      const diagnostics = unsupportedOpenCodeRecordDiagnostics(start > 0 && first
        ? unsupportedPositions.filter((position) => position >= first.index)
        : unsupportedPositions);
      return {
        items: page.items.slice(start, end).map(({ item }) => item),
        nextCursor: continuation,
        tailCursor,
        hasMore: continuation !== null,
        ...(page.truncated ? { truncated: true } : {}),
        ...(diagnostics.length ? { diagnostics } : {}),
      };
    };
    const end = page.items.length;
    const fitted = await fitAgentExternalSessionsTranscriptPage({
      start: 0,
      end,
      direction: 'older',
      maxSerializedBytes: params.maxBytes,
      build,
    });
    const confirmedSessionCreatedAtMs = readOpenCodeSessionCreatedAtMs(
      await client.sessionGet({
        sessionId: params.providerSessionId,
        ...(params.signal ? { signal: params.signal } : {}),
      }),
      params.providerSessionId,
    );
    if (confirmedSessionCreatedAtMs !== sessionCreatedAtMs) return sourceChangedPage();
    // Let the contribution report its existing typed overflow for an unfit item.
    return fitted ?? build(0, end);
  } finally {
    await client.dispose().catch(() => {});
  }
}
