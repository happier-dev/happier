/** @moduleRealm daemon */
import {
  AgentExternalSessionTranscriptRawRecordSchema,
  type AgentExternalSessionLinkData,
  type AgentExternalSessionLinkDataValue,
  type AgentExternalSessionTranscriptItem,
  type AgentExternalSessionTranscriptRawRecord,
} from '../../externalSessions.js';
import { isExternalSessionSystemRole } from '../external.js';
import {
  isRecord,
  parseTimestampMs,
  readString,
} from './records.js';

const PI_V3_ENTRY_TYPES = new Set([
  'branch_summary',
  'compaction',
  'custom',
  'custom_message',
  'file',
  'label',
  'leaf',
  'message',
  'model_change',
  'session_info',
  'thinking_level_change',
]);

export type PiV3SessionHeader = Readonly<{
  version: 3;
  sessionId: string;
  cwd: string | null;
  createdAtMs: number | null;
}>;

export type PiV3SessionTreeEntry = Readonly<{
  id: string;
  parentId: string | null;
  type: string;
  timestampMs: number | null;
  knownType: boolean;
  record: Readonly<Record<string, unknown>>;
}>;

export type PiV3SessionTreeFold = Readonly<{
  header: PiV3SessionHeader | null;
  activeLeafId: string | null;
  activeBranch: readonly PiV3SessionTreeEntry[];
  diagnostics: Readonly<{
    duplicateEntryIds: readonly string[];
    missingParentIds: readonly string[];
    cycleEntryIds: readonly string[];
  }>;
}>;

function readPiV3Header(record: unknown): PiV3SessionHeader | null {
  if (!isRecord(record) || record.type !== 'session' || record.version !== 3) return null;
  const sessionId = readString(record.id);
  if (!sessionId) return null;
  return {
    version: 3,
    sessionId,
    cwd: readString(record.cwd),
    createdAtMs: parseTimestampMs(record.timestamp),
  };
}
export function readPiV3TreeEntry(record: unknown): PiV3SessionTreeEntry | null {
  if (!isRecord(record)) return null;
  const type = readString(record.type) ?? '';
  const id = readString(record.id);
  if (type === 'session' || !id) return null;
  if (record.parentId !== null && typeof record.parentId !== 'string') return null;
  const parentId = record.parentId === null ? null : readString(record.parentId);
  if (record.parentId !== null && !parentId) return null;
  return {
    id,
    parentId,
    type,
    timestampMs: parseTimestampMs(record.timestamp),
    knownType: PI_V3_ENTRY_TYPES.has(type),
    record,
  };
}

/**
 * Identifies Pi's header and addressable tree entries. An unknown or malformed
 * body can retain its native id/parent links; unaddressable values stay outside
 * this tree and are represented by source offset in the external projection.
 */
export function isPiV3SessionFileRecord(record: unknown): boolean {
  return readPiV3Header(record) !== null || readPiV3TreeEntry(record) !== null;
}

/**
 * Folds already-scanned Pi JSONL values into the active root-to-leaf branch.
 * File I/O, JSON parsing, and byte bounds stay with the canonical SDK scanner.
 */
export function foldPiV3SessionTree(
  records: readonly unknown[],
  options: Readonly<{ activeLeafId?: string | null }> = {},
): PiV3SessionTreeFold {
  const header = records.map(readPiV3Header).find((candidate) => candidate !== null) ?? null;
  const entries = records.flatMap((record) => {
    const entry = readPiV3TreeEntry(record);
    return entry ? [entry] : [];
  });
  const byId = new Map<string, PiV3SessionTreeEntry>();
  const duplicateEntryIds = new Set<string>();
  for (const entry of entries) {
    if (byId.has(entry.id)) duplicateEntryIds.add(entry.id);
    byId.set(entry.id, entry);
  }

  const activeLeaf = options.activeLeafId === undefined
    ? entries.at(-1) ?? null
    : options.activeLeafId === null
      ? null
      : byId.get(options.activeLeafId) ?? null;
  const activeBranchNewestFirst: PiV3SessionTreeEntry[] = [];
  const seen = new Set<string>();
  const missingParentIds = new Set<string>();
  const cycleEntryIds = new Set<string>();
  let cursor = activeLeaf;
  while (cursor) {
    if (seen.has(cursor.id)) {
      cycleEntryIds.add(cursor.id);
      break;
    }
    seen.add(cursor.id);
    activeBranchNewestFirst.push(cursor);
    if (cursor.parentId === null) break;
    const parent = byId.get(cursor.parentId) ?? null;
    if (!parent) {
      missingParentIds.add(cursor.parentId);
      break;
    }
    cursor = parent;
  }

  return {
    header,
    activeLeafId: activeLeaf?.id ?? null,
    activeBranch: activeBranchNewestFirst.reverse(),
    diagnostics: {
      duplicateEntryIds: [...duplicateEntryIds].sort(),
      missingParentIds: [...missingParentIds].sort(),
      cycleEntryIds: [...cycleEntryIds].sort(),
    },
  };
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isPiV3SessionJsonValue(
  value: unknown,
  ancestors: Set<object>,
): value is AgentExternalSessionLinkDataValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (!isPiV3SessionJsonValue(value[i], ancestors)) return false;
      }
      return true;
    }
    if (!isPlainObject(value)) return false;
    const keys = Reflect.ownKeys(value);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      if (typeof key !== 'string') return false;
      if (!isPiV3SessionJsonValue(value[key], ancestors)) return false;
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

function isLinkData(value: unknown): value is AgentExternalSessionLinkData {
  if (!isPlainObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  const ancestors = new Set<object>([value]);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (typeof key !== 'string') return false;
    if (!isPiV3SessionJsonValue(value[key], ancestors)) return false;
  }
  return true;
}

type PiTranscriptEntryProjection =
  | Readonly<{
      kind: 'item';
      items: readonly AgentExternalSessionTranscriptItem[];
    }>
  | Readonly<{ kind: 'known_non_transcript' }>
  | Readonly<{ kind: 'unsupported' }>;

type PiTranscriptRow = Readonly<{ id: string; raw: AgentExternalSessionTranscriptRawRecord }>;

/**
 * Admits one projected row into the canonical transcript raw-record contract.
 * The record is built here from Pi's own session file, so a value this rejects
 * is one no reader could parse; it is classified `unsupported` rather than
 * published as a row that renders as the unparsed-agent-message placeholder.
 */
function canonicalRaw(value: unknown): AgentExternalSessionTranscriptRawRecord | null {
  const parsed = AgentExternalSessionTranscriptRawRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Every Pi transcript row must leave this leaf inside the canonical
 * `TranscriptRawRecordV1` envelope (`{ role, content }`); anything else renders
 * as the unparsed-agent-message placeholder in every reader.
 */
function agentAcpRaw(agentId: string, data: AgentExternalSessionLinkData): AgentExternalSessionTranscriptRawRecord | null {
  return canonicalRaw({
    role: 'agent',
    content: {
      type: 'acp',
      agentId,
      data,
    },
  });
}

function readPiBlockText(block: Record<string, unknown>, key: string): string | null {
  const value = block[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Pi 0.82.1 types user-authored content as `string | (TextContent | ImageContent)[]`
 * (`@earendil-works/pi-ai` `UserMessage`, and the same union on `CustomMessageEntry`).
 * The canonical user envelope is text-only, so an image block is named in the row
 * instead of being dropped or failing the whole page.
 */
function readPiUserContentText(agentName: string, content: unknown): string | null {
  if (typeof content === 'string') return content.length > 0 ? content : null;
  if (!Array.isArray(content) || content.length === 0) return null;
  const segments: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) return null;
    if (block.type === 'text') {
      const value = readPiBlockText(block, 'text');
      if (!value) return null;
      segments.push(value);
      continue;
    }
    if (block.type === 'image') {
      const mimeType = readPiBlockText(block, 'mimeType');
      if (!mimeType) return null;
      segments.push(`\n[${agentName} image content (${mimeType})]\n`);
      continue;
    }
    return null;
  }
  return segments.length > 0 ? segments.join('') : null;
}

/** Keep durable tool output bounded to visible content; media bytes are not transcript JSON. */
function sanitizePiToolResultContent(
  agentName: string,
  content: AgentExternalSessionLinkDataValue,
): AgentExternalSessionLinkDataValue {
  if (!Array.isArray(content)) return content;
  return content.map((block) => {
    if (!isRecord(block) || block.type !== 'image') return block;
    const mimeType = readPiBlockText(block, 'mimeType') ?? 'unknown';
    return { type: 'text', text: `[${agentName} tool result image (${mimeType})]` };
  });
}

/**
 * `recordBashResult` persists a `!` bash execution through `appendMessage`, so this
 * arrives as an ordinary `message` entry whose role is outside pi-ai's `Message`
 * union. The entry id is the only correlation Pi records, so it is also the call id.
 */
function projectPiBashExecutionRows(
  agentId: string,
  message: Record<string, unknown>,
  buildRowId: (suffix: string | null) => string,
): readonly PiTranscriptRow[] | null {
  const command = readPiBlockText(message, 'command');
  const output = message.output;
  const exitCode = message.exitCode;
  if (
    !command
    || typeof output !== 'string'
    || (exitCode !== undefined && exitCode !== null && typeof exitCode !== 'number')
    || typeof message.cancelled !== 'boolean'
    || typeof message.truncated !== 'boolean'
  ) return null;
  const callId = buildRowId(null);
  const callRowId = buildRowId('bash-call');
  const resultRowId = buildRowId('bash-result');
  const callRaw = agentAcpRaw(agentId, {
    type: 'tool-call',
    callId,
    name: 'bash',
    id: callRowId,
    input: { command },
  });
  const resultRaw = agentAcpRaw(agentId, {
    type: 'tool-result',
    callId,
    id: resultRowId,
    output: {
      output,
      exitCode: typeof exitCode === 'number' ? exitCode : null,
      cancelled: message.cancelled,
      truncated: message.truncated,
    },
    isError: message.cancelled || (typeof exitCode === 'number' && exitCode !== 0),
  });
  return callRaw && resultRaw
    ? [{ id: callRowId, raw: callRaw }, { id: resultRowId, raw: resultRaw }]
    : null;
}

/**
 * Projects one Pi message record into the canonical rows it actually carries.
 * A Pi assistant message routinely mixes thinking, text, and several tool calls
 * in a single record, so this is deliberately one-to-many. `null` means the
 * record carries a row the canonical contract cannot admit, so the whole entry
 * is reported unsupported instead of publishing a partial message.
 */
function projectPiMessageRows(
  agentId: string,
  agentName: string,
  message: Record<string, unknown>,
  buildRowId: (suffix: string | null) => string,
): readonly PiTranscriptRow[] | null {
  if (isExternalSessionSystemRole(message.role)) {
    const { content } = message;
    const validContent = typeof content === 'string' || (Array.isArray(content)
      && content.every(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string'));
    return validContent ? [] : null;
  }

  if (message.role === 'user') {
    const text = readPiUserContentText(agentName, message.content);
    if (!text) return null;
    const raw = canonicalRaw({ role: 'user', content: { type: 'text', text } });
    return raw ? [{ id: buildRowId(null), raw }] : null;
  }

  if (message.role === 'bashExecution') {
    return projectPiBashExecutionRows(agentId, message, buildRowId);
  }

  if (message.role === 'toolResult') {
    const callId = readOptionalString(message.toolCallId);
    // `projectPiV3SessionEntry` already validated `entry.record` via `isLinkData`; only check presence.
    if (
      !callId
      || message.content === undefined
      || (message.isError !== undefined && typeof message.isError !== 'boolean')
    ) return null;
    const id = buildRowId(null);
    const raw = agentAcpRaw(agentId, {
      type: 'tool-result',
      callId,
      id,
      output: sanitizePiToolResultContent(agentName, message.content as AgentExternalSessionLinkDataValue),
      ...(typeof message.isError === 'boolean' ? { isError: message.isError } : {}),
    });
    return raw ? [{ id, raw }] : null;
  }

  if (message.role !== 'assistant') return null;

  const content = message.content;
  // Pi persists an assistant turn that produced no content — an interrupted or
  // tool-only turn writes `''` or `[]`. That is a complete record carrying no
  // row, not a record this projection failed to understand.
  if (typeof content === 'string') {
    if (content.length === 0) return [];
    const raw = agentAcpRaw(agentId, { type: 'message', message: content });
    return raw ? [{ id: buildRowId('text:0'), raw }] : null;
  }
  if (!Array.isArray(content)) return null;
  if (content.length === 0) return [];

  const rows: PiTranscriptRow[] = [];
  for (const [index, value] of content.entries()) {
    if (!isRecord(value)) return null;
    const blockType = readOptionalString(value.type);
    if (!blockType) return null;
    const id = buildRowId(`${blockType}:${index}`);

    // Pi durably writes a redacted block as an empty string beside its
    // `textSignature` / `thinkingSignature`. The block is well-formed and
    // carries no readable text, so it is advanced past rather than failing the
    // whole record and, with it, the whole page.
    if (blockType === 'text') {
      if (typeof value.text !== 'string') return null;
      const text = readPiBlockText(value, 'text');
      if (!text) continue;
      const raw = agentAcpRaw(agentId, { type: 'message', message: text });
      if (!raw) return null;
      rows.push({ id, raw });
      continue;
    }
    if (blockType === 'thinking') {
      if (typeof value.thinking !== 'string') return null;
      const thinking = readPiBlockText(value, 'thinking');
      if (!thinking) continue;
      const raw = agentAcpRaw(agentId, { type: 'thinking', text: thinking });
      if (!raw) return null;
      rows.push({ id, raw });
      continue;
    }
    if (blockType === 'toolCall') {
      const callId = readOptionalString(value.id);
      const name = readOptionalString(value.name);
      // `projectPiV3SessionEntry` already validated `entry.record` via `isLinkData`; only check presence.
      if (!callId || !name || value.arguments === undefined) return null;
      const raw = agentAcpRaw(agentId, {
        type: 'tool-call',
        callId,
        name,
        id,
        input: value.arguments as AgentExternalSessionLinkDataValue,
      });
      if (!raw) return null;
      rows.push({ id, raw });
      continue;
    }
    return null;
  }
  return rows;
}

const PI_KNOWN_NON_TRANSCRIPT_ENTRY_TYPES = new Set([
  'session_info',
  'thinking_level_change',
  'model_change',
  'custom',
  'label',
]);

function isKnownNonTranscriptEntry(
  entry: PiV3SessionTreeEntry,
  record: Record<string, unknown>,
): boolean {
  if (!PI_KNOWN_NON_TRANSCRIPT_ENTRY_TYPES.has(entry.type)) return false;
  if (record.type !== entry.type) return false;
  switch (entry.type) {
    case 'session_info':
      return record.name === undefined || typeof record.name === 'string';
    case 'thinking_level_change':
      return typeof record.thinkingLevel === 'string';
    case 'model_change':
      return typeof record.provider === 'string' && typeof record.modelId === 'string';
    case 'custom':
      return typeof record.customType === 'string';
    case 'label':
      return typeof record.targetId === 'string'
        && (record.label === undefined || typeof record.label === 'string');
  }
  return false;
}

export function projectPiV3SessionEntry(
  { agentId, agentName }: Readonly<{ agentId: string; agentName: string }>,
  remoteSessionId: string,
  entry: PiV3SessionTreeEntry,
): PiTranscriptEntryProjection {
  if (!isLinkData(entry.record)) return { kind: 'unsupported' };
  const record = entry.record;
  const baseId = `${agentId}:${remoteSessionId}:${entry.id}`;
  const createdAtMs = entry.timestampMs ?? 0;
  const buildItem = (
    id: string,
    raw: AgentExternalSessionTranscriptRawRecord,
  ): AgentExternalSessionTranscriptItem => ({
    id,
    localId: id,
    createdAtMs,
    raw,
  });

  if (entry.type === 'message') {
    const message = isRecord(record.message) ? record.message : null;
    if (!message) return { kind: 'unsupported' };
    const rows = projectPiMessageRows(
      agentId,
      agentName,
      message,
      (suffix) => (suffix ? `${baseId}:${suffix}` : baseId),
    );
    if (rows === null) return { kind: 'unsupported' };
    // An understood record that carries no publishable row is a ratified skip;
    // reporting it unsupported would fail the page over ordinary Pi output.
    return rows.length === 0
      ? { kind: 'known_non_transcript' }
      : { kind: 'item', items: rows.map(({ id, raw }) => buildItem(id, raw)) };
  }

  /**
   * `appendCustomMessageEntry` persists extension-injected turns that Pi converts
   * into a user message in `buildSessionContext`. `display: false` means Pi hides
   * the entry entirely, which is a ratified skip rather than a lost record.
   */
  if (entry.type === 'custom_message') {
    if (typeof record.customType !== 'string' || typeof record.display !== 'boolean') {
      return { kind: 'unsupported' };
    }
    if (!record.display) return { kind: 'known_non_transcript' };
    const text = readPiUserContentText(agentName, record.content);
    const raw = text ? canonicalRaw({ role: 'user', content: { type: 'text', text } }) : null;
    return raw
      ? { kind: 'item', items: [buildItem(baseId, raw)] }
      : { kind: 'unsupported' };
  }

  if (entry.type === 'branch_summary') {
    const summary = readPiBlockText(record, 'summary');
    const fromId = readOptionalString(record.fromId);
    // Pi uses this checkpoint to rebuild model context after switching branches;
    // its prose is not an assistant reply.
    return summary && fromId
      ? { kind: 'known_non_transcript' }
      : { kind: 'unsupported' };
  }
  if (entry.type === 'compaction') {
    const summary = readPiBlockText(record, 'summary');
    const firstKeptEntryId = readOptionalString(record.firstKeptEntryId);
    const tokensBefore = record.tokensBefore;
    if (
      !summary
      || !firstKeptEntryId
      || typeof tokensBefore !== 'number'
      || !Number.isFinite(tokensBefore)
      || tokensBefore < 0
    ) return { kind: 'unsupported' };
    const raw = agentAcpRaw(agentId, {
      type: 'context-compaction',
      phase: 'completed',
      lifecycleId: `${agentId}:${remoteSessionId}:${entry.id}`,
      trigger: 'unknown',
      source: 'runtime',
      tokenCountBefore: tokensBefore,
    });
    return raw
      ? { kind: 'item', items: [buildItem(baseId, raw)] }
      : { kind: 'unsupported' };
  }
  return isKnownNonTranscriptEntry(entry, record)
    ? { kind: 'known_non_transcript' }
    : { kind: 'unsupported' };
}
