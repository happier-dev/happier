import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';

import { ANTIGRAVITY_APP_DATA_DIR } from '../../install/cliRuntime.js';

/**
 * Readers for the records Antigravity (agy) keeps per conversation under
 * `<profile>/antigravity-cli/brain/<conversation>/.system_generated/`. agy documents none of these
 * files, so every reader is tolerant: a missing, unreadable or unexpected file reads as "no
 * evidence", never as an error. Shapes were taken from agy 1.5 profiles:
 *
 * - `subagents/<child>.json` — `{ conversationId, state: 'SUBAGENT_STATE_ALIVE' | 'SUBAGENT_STATE_KILLED', subagentDescriptor: { role } }`.
 *   `ALIVE` stays after the child finished; only the parent's inbox says it stopped working.
 * - `messages/<id>.json` — one inbox message `{ sender, content, timestamp, sourceMetadata }`. A child's
 *   inbox holds its launch message from the parent, whose `sourceMetadata.tool.toolCall.id` is the
 *   parent's ACP launch call id; the parent's inbox holds each child's reports (`send_message`) and
 *   the runtime's notices (`sender: 'system'`) about a child. `read.json` holds read receipts.
 * - `swarm/members.json` — the swarm roster `{ members: { <name>: { conversation_id, role, killed, desired_state, phase, wake_mode, … } } }`.
 *   The coordinator is a member too (`role: 'coordinator'`).
 * - `swarm/board.jsonl` — the swarm's message board, one post per line `{ seq, agent, text, kind?, time }`. The
 *   coordinator hands a worker work by posting `@<name> …` (`kind: 'brief'` for the first task); a worker reports
 *   by posting, then waits for its next mention.
 * - `logs/transcript.jsonl` — one step per line; `PLANNER_RESPONSE` steps name the model that ran them.
 */

const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const JSON_FILE_SUFFIX = '.json';
const READ_RECEIPTS_FILE = 'read.json';
/**
 * Bytes read from the end of a transcript the first time it is followed. The latest model is named
 * on every `PLANNER_RESPONSE` step, so only the newest steps matter; a window holding none leaves the
 * model unknown until the next step is appended.
 */
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readJsonFile(path: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return null;
  }
}

/** The profile agy keeps its records in: the launch's `--gemini-dir`, else agy's default `~/.gemini`. */
export function resolveAntigravityProfileDir(
  geminiDir: string | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return geminiDir ?? join(resolveHomeDirFromEnvironment(env), '.gemini');
}

export function isAntigravityConversationId(value: unknown): value is string {
  return typeof value === 'string' && CONVERSATION_ID_PATTERN.test(value);
}

/** The records directory of one conversation, or null for an id that could escape the brain directory. */
export function resolveAntigravityConversationRecordsDir(profileDir: string, conversationId: string): string | null {
  if (!isAntigravityConversationId(conversationId)) return null;
  return join(profileDir, ANTIGRAVITY_APP_DATA_DIR, 'brain', conversationId, '.system_generated');
}

export type AntigravitySubagentRecord = Readonly<{
  role: string | null;
  killed: boolean;
}>;

/** The child's record under its parent conversation. */
export function readAntigravitySubagentRecord(profileDir: string, parentId: string, childId: string): AntigravitySubagentRecord | null {
  const dir = resolveAntigravityConversationRecordsDir(profileDir, parentId);
  if (!dir || !isAntigravityConversationId(childId)) return null;
  const record = readJsonFile(join(dir, 'subagents', `${childId}${JSON_FILE_SUFFIX}`));
  if (!record) return null;
  return {
    role: readString(asRecord(record.subagentDescriptor)?.role),
    killed: record.state === 'SUBAGENT_STATE_KILLED',
  };
}

/** Children agy recorded under the parent conversation whose record changed at or after `modifiedSinceMs`. */
export function listAntigravitySubagentIds(profileDir: string, parentId: string, modifiedSinceMs = 0): string[] {
  const dir = resolveAntigravityConversationRecordsDir(profileDir, parentId);
  if (!dir) return [];
  const recordsDir = join(dir, 'subagents');
  let names: string[];
  try {
    names = readdirSync(recordsDir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const childId = name.endsWith(JSON_FILE_SUFFIX) ? name.slice(0, -JSON_FILE_SUFFIX.length) : null;
    if (!isAntigravityConversationId(childId)) return [];
    try {
      return statSync(join(recordsDir, name)).mtimeMs >= modifiedSinceMs ? [childId] : [];
    } catch {
      return [];
    }
  });
}

/** When a conversation's inbox last gained or lost a message (epoch ms), or null when it has none. */
export function readAntigravityInboxChangedAtMs(profileDir: string, conversationId: string): number | null {
  const dir = resolveAntigravityConversationRecordsDir(profileDir, conversationId);
  if (!dir) return null;
  try {
    return statSync(join(dir, 'messages')).mtimeMs;
  } catch {
    return null;
  }
}

export type AntigravitySwarmMember = Readonly<{
  name: string;
  /** Killed or stopped through the roster: the member does no more work. */
  stopped: boolean;
  killed: boolean;
}>;

/**
 * The swarm roster the coordinator conversation keeps, keyed by member conversation id. Whether a member is
 * at work is read from the board (see `createAntigravitySwarmBoardReader`), not from the roster's scheduling fields.
 */
export function readAntigravitySwarmMembers(profileDir: string, coordinatorId: string): ReadonlyMap<string, AntigravitySwarmMember> {
  const dir = resolveAntigravityConversationRecordsDir(profileDir, coordinatorId);
  const members = new Map<string, AntigravitySwarmMember>();
  if (!dir) return members;
  const roster = asRecord(readJsonFile(join(dir, 'swarm', 'members.json'))?.members);
  if (!roster) return members;
  for (const [name, value] of Object.entries(roster)) {
    const member = asRecord(value);
    const conversationId = member?.conversation_id;
    if (!member || !isAntigravityConversationId(conversationId) || member.role === 'coordinator') continue;
    const killed = member.killed === true || member.desired_state === 'KILLED' || member.phase === 'KILLED';
    const stopped = killed || member.desired_state === 'STOPPED' || member.phase === 'STOPPED';
    members.set(conversationId, { name: name.replace(/^@/, ''), stopped, killed });
  }
  return members;
}

export type AntigravitySwarmBoardPost = Readonly<{ seq: number; agent: string; text: string }>;

/** Follows the coordinator's append-only `board.jsonl`, keeping every post read so far. */
export function createAntigravitySwarmBoardReader(profileDir: string, coordinatorId: string): Readonly<{
  read(): readonly AntigravitySwarmBoardPost[];
}> {
  const dir = resolveAntigravityConversationRecordsDir(profileDir, coordinatorId);
  const path = dir ? join(dir, 'swarm', 'board.jsonl') : null;
  const posts: AntigravitySwarmBoardPost[] = [];
  let offset = 0;
  let partialLine = '';
  // Keeps a character agy has not finished writing for the next read.
  let decoder = new StringDecoder('utf8');
  const consume = (line: string) => {
    let post: Record<string, unknown> | null;
    try {
      post = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    const agent = readString(post?.agent);
    if (typeof post?.seq !== 'number' || !Number.isFinite(post.seq) || !agent) return;
    posts.push({ seq: post.seq, agent: agent.replace(/^@/, ''), text: typeof post.text === 'string' ? post.text : '' });
  };
  return {
    read() {
      if (!path) return posts;
      let fd: number;
      try {
        fd = openSync(path, 'r');
      } catch {
        return posts;
      }
      try {
        const size = statSync(path).size;
        if (size < offset) {
          // agy rewrote the board: read it again from the start.
          offset = 0;
          partialLine = '';
          decoder = new StringDecoder('utf8');
          posts.length = 0;
        }
        if (size === offset) return posts;
        const buffer = Buffer.alloc(size - offset);
        const bytesRead = readSync(fd, buffer, 0, buffer.length, offset);
        offset += bytesRead;
        const lines = (partialLine + decoder.write(buffer.subarray(0, bytesRead))).split('\n');
        partialLine = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) consume(line);
        return posts;
      } catch {
        return posts;
      } finally {
        closeSync(fd);
      }
    },
  };
}

export type AntigravityInboxMessage = Readonly<{
  sender: string | null;
  content: string;
  /** Epoch ms, or null when agy wrote no parseable timestamp. */
  timestampMs: number | null;
  /** The conversation a runtime notice is about: its metadata, else the id it quotes. */
  aboutConversationId: string | null;
  /** The parent tool call that delivered this message (a launch or a `send_message`), with its JSON arguments. */
  toolCall: Readonly<{ id: string; name: string; argumentsJson: string | null }> | null;
}>;

function parseInboxMessage(record: Record<string, unknown>): AntigravityInboxMessage {
  const sender = readString(record.sender);
  const content = typeof record.content === 'string' ? record.content : '';
  const timestamp = readString(record.timestamp);
  const parsedTimestamp = timestamp ? Date.parse(timestamp) : Number.NaN;
  const source = asRecord(record.sourceMetadata);
  const toolCall = asRecord(asRecord(source?.tool)?.toolCall);
  const toolCallId = readString(toolCall?.id);
  const toolCallName = readString(toolCall?.name);
  const metadataConversationId = readString(source?.conversationId);
  return {
    sender,
    content,
    timestampMs: Number.isFinite(parsedTimestamp) ? parsedTimestamp : null,
    aboutConversationId: sender === 'system'
      ? (metadataConversationId ?? UUID_PATTERN.exec(content)?.[0]?.toLowerCase() ?? null)
      : metadataConversationId,
    toolCall: toolCallId && toolCallName
      ? { id: toolCallId, name: toolCallName, argumentsJson: typeof toolCall?.argumentsJson === 'string' ? toolCall.argumentsJson : null }
      : null,
  };
}

/**
 * Follows one conversation's inbox. Message files are written once, so each is read at most once;
 * files last written before `notBeforeMs` cannot concern work started after it and are skipped unread.
 */
export function createAntigravityInboxReader(profileDir: string, conversationId: string): Readonly<{
  readNew(notBeforeMs: number): AntigravityInboxMessage[];
}> {
  const seen = new Set<string>();
  const dir = resolveAntigravityConversationRecordsDir(profileDir, conversationId);
  return {
    readNew(notBeforeMs) {
      if (!dir) return [];
      const inbox = join(dir, 'messages');
      let names: string[];
      try {
        names = readdirSync(inbox);
      } catch {
        return [];
      }
      const messages: AntigravityInboxMessage[] = [];
      for (const name of names) {
        if (seen.has(name) || !name.endsWith(JSON_FILE_SUFFIX) || name === READ_RECEIPTS_FILE) continue;
        const path = join(inbox, name);
        try {
          if (statSync(path).mtimeMs < notBeforeMs) {
            seen.add(name);
            continue;
          }
        } catch {
          continue;
        }
        const record = readJsonFile(path);
        // A file agy is still writing reads as invalid JSON; it is read again on the next pass.
        if (!record) continue;
        seen.add(name);
        messages.push(parseInboxMessage(record));
      }
      return messages;
    },
  };
}

/**
 * Follows a conversation's `transcript.jsonl` and answers which model ran its latest step: the model
 * of the newest `PLANNER_RESPONSE` after the newest `USER_INPUT`, or null while a new prompt has not
 * been answered yet. The transcript is append-only, so each read consumes only the bytes appended
 * since the previous one; a character or line agy has not finished writing waits for the next read.
 */
export function createAntigravityTranscriptModelReader(profileDir: string, conversationId: string): Readonly<{
  read(): string | null;
}> {
  const dir = resolveAntigravityConversationRecordsDir(profileDir, conversationId);
  const path = dir ? join(dir, 'logs', 'transcript.jsonl') : null;
  let offset: number | null = null;
  let partialLine = '';
  let decoder = new StringDecoder('utf8');
  let model: string | null = null;

  const consume = (line: string) => {
    if (!line.trim()) return;
    let step: Record<string, unknown> | null;
    try {
      step = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (step?.type === 'USER_INPUT') model = null;
    else if (step?.type === 'PLANNER_RESPONSE') model = readString(step.model) ?? model;
  };

  return {
    read() {
      if (!path) return null;
      let fd: number;
      try {
        fd = openSync(path, 'r');
      } catch {
        return model;
      }
      try {
        const size = statSync(path).size;
        if (offset === null || size < offset) {
          // First read, or agy rewrote the file: start from the newest steps and drop the cut line.
          offset = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
          partialLine = '';
          decoder = new StringDecoder('utf8');
          model = null;
          if (offset > 0) partialLine = '\u0000';
        }
        if (size === offset) return model;
        const buffer = Buffer.alloc(size - offset);
        const bytesRead = readSync(fd, buffer, 0, buffer.length, offset);
        offset += bytesRead;
        const lines = (partialLine + decoder.write(buffer.subarray(0, bytesRead))).split('\n');
        partialLine = lines.pop() ?? '';
        const [first, ...rest] = lines;
        // A line that started before the tail window is incomplete.
        if (first !== undefined && !first.startsWith('\u0000')) consume(first);
        for (const line of rest) consume(line);
        return model;
      } catch {
        return model;
      } finally {
        closeSync(fd);
      }
    },
  };
}
