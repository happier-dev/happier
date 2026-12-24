import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { WORKSPACE_SYNC_MAX_PATTERN_BYTES, WORKSPACE_SYNC_MAX_PATTERNS, WorkspaceSyncSelectionDiagnoseV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

export const WORKSPACE_SYNC_BROKER_PROTOCOL = 1 as const;
export const WORKSPACE_SYNC_BROKER_MAX_FRAME_BYTES = 64 * 1024;
/** Maximum size for ordinary control and response envelopes. */
export const WORKSPACE_SYNC_BROKER_MAX_CONTROL_FRAME_BYTES = WORKSPACE_SYNC_BROKER_MAX_FRAME_BYTES;
export const WORKSPACE_SYNC_BROKER_MAX_ID_BYTES = 256;
export const WORKSPACE_SYNC_BROKER_MAX_MESSAGE_BYTES = 4096;
// Two 128×1024-byte Protocol policy arrays, worst-case JSON escaping, and envelope metadata.
export const WORKSPACE_SYNC_BROKER_MAX_REQUEST_FRAME_BYTES = 2 * 1024 * 1024;
export const WORKSPACE_SYNC_BROKER_ATTACH_TTL_MS = 30_000;
export const OPEN_REMOTE_DEADLINE_MS = 15_000;

export type MutagenSynchronizationMode = 'one-way-safe' | 'one-way-replica' | 'two-way-safe';
export type MutagenContentPolicy = Readonly<{
  selection: 'git_worktree' | 'all_files';
  extraIgnorePatterns: readonly string[];
  extraIncludePatterns: readonly string[];
}>;
export type MutagenEndpointSummaryV1 = Readonly<{
  protocol: 'external';
  host: string;
  path: '';
  state: Readonly<{
    connected: boolean;
    scanned: boolean;
    scanProblemCount: number;
    transitionProblemCount: number;
  }> | null;
}>;
export type MutagenSessionSummaryV1 = Readonly<{
  identifier: string;
  name: string;
  labels: Readonly<Record<string, string>>;
  alpha: MutagenEndpointSummaryV1;
  beta: MutagenEndpointSummaryV1;
  mode: MutagenSynchronizationMode;
  paused: boolean;
  status: string;
  successfulCycles: number;
  conflictCount: number;
  lastError?: string;
  lastErrorCode?: 'git_selection_unavailable';
}>;
export type MutagenSessionListPageV1 = Readonly<{
  sessions: readonly MutagenSessionSummaryV1[];
  /** Opaque engine-view continuation; null means this view is complete. */
  nextCursor: string | null;
}>;
export type MutagenConflictSummaryV1 = Readonly<{
  root: string;
  alphaChanges: readonly unknown[];
  betaChanges: readonly unknown[];
}>;
export type MutagenConflictListPageV1 = Readonly<{
  totalCount: number;
  shownCount: number;
  truncatedCount: number;
  conflicts: readonly MutagenConflictSummaryV1[];
  /** Opaque engine-view continuation; null means this view is complete. */
  nextCursor: string | null;
}>;
export type MutagenPolicyPageV1 = Readonly<{
  selection: MutagenContentPolicy['selection'];
  patterns: readonly string[];
  /** Opaque engine-view continuation; null means this view is complete. */
  nextCursor: string | null;
}>;
export type MutagenSessionDefinition = Readonly<{
  alpha: string;
  beta: string;
  mode: MutagenSynchronizationMode;
  contentPolicy: MutagenContentPolicy;
  name: string;
  labels: Readonly<Record<string, string>>;
}>;
export type MutagenControlCommandV1 =
  | Readonly<{ t: 'create'; requestId: string; session: MutagenSessionDefinition }>
  | Readonly<{ t: 'get'; requestId: string; sessionIdentifier: string }>
  | Readonly<{ t: 'wait_for_change'; requestId: string; previousStateIndex: string }>
  | Readonly<{ t: 'list'; requestId: string; cursor?: string; limit: number }>
  | Readonly<{ t: 'flush'; requestId: string; sessionIdentifier: string }>
  | Readonly<{ t: 'pause'; requestId: string; sessionIdentifier: string }>
  | Readonly<{ t: 'resume'; requestId: string; sessionIdentifier: string }>
  | Readonly<{ t: 'terminate'; requestId: string; sessionIdentifier: string }>
  | Readonly<{ t: 'get_policy'; requestId: string; sessionIdentifier: string; cursor?: string; limit: number }>
  | Readonly<{ t: 'list_conflicts'; requestId: string; sessionIdentifier: string; cursor?: string; limit: number }>
  | Readonly<{ t: 'diagnose_selection'; requestId: string; sessionIdentifier: string; side: 'alpha' | 'beta'; path: string }>
  | Readonly<{ t: 'shutdown'; requestId: string }>;

export const WORKSPACE_SYNC_BROKER_TERMINAL_ERROR_CODES = [
  'unauthorized',
  'malformed_control',
  'relationship_not_owned',
  'root_mismatch',
  'root_changed',
  'peer_unavailable',
  'machine_carrier_unavailable',
  'machines_unreachable',
  'machines_unreachable_no_relay',
  'machine_carrier_route_mismatch',
  'transport_identity_mismatch',
  'handshake_invalid',
  'handshake_local_machine_mismatch',
  'handshake_role_mismatch',
  'handshake_account_mismatch',
  'handshake_local_endpoint_mismatch',
  'grant_invalid',
  'grant_unknown_key',
  'grant_bad_signature',
  'grant_expired',
  'grant_not_yet_valid',
  'grant_account_mismatch',
  'grant_machine_mismatch',
  'grant_flow_mismatch',
  'grant_route_mismatch',
  'grant_endpoint_mismatch',
  'grant_iroh_binding_mismatch',
  'proof_invalid',
  'proof_grant_invalid',
  'proof_grant_digest_mismatch',
  'proof_bad_signature',
  'agent_unavailable',
  'engine_unavailable',
  'git_selection_unavailable',
  'expired_request',
  'data_attach_failed',
  'cancelled',
  'protocol_error',
  'cursor_invalidated',
  'indeterminate',
] as const;
export type BrokerTerminalErrorCode = (typeof WORKSPACE_SYNC_BROKER_TERMINAL_ERROR_CODES)[number];

export class BrokerProtocolError extends Error {
  constructor(readonly code: BrokerTerminalErrorCode, message: string) {
    super(message);
    this.name = 'BrokerProtocolError';
  }
}

export function isBrokerTerminalErrorCode(value: unknown): value is BrokerTerminalErrorCode {
  return typeof value === 'string'
    && (WORKSPACE_SYNC_BROKER_TERMINAL_ERROR_CODES as readonly string[]).includes(value);
}

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32NoPadding(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) result += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return result;
}

/** Stable, non-reversible identifier persisted as external://<id>. */
export function deriveWorkspaceSyncEndpointId(
  relationshipId: string,
  role: 'alpha' | 'beta',
): string {
  const relationship = relationshipId.trim();
  if (!relationship || Buffer.byteLength(relationship, 'utf8') > WORKSPACE_SYNC_BROKER_MAX_ID_BYTES) {
    throw new Error('invalid relationshipId');
  }
  if (role !== 'alpha' && role !== 'beta') throw new Error('invalid endpoint role');
  const digest = createHash('sha256')
    .update('happier-workspace-endpoint-v1\0', 'utf8')
    .update(relationship, 'utf8')
    .update('\0', 'utf8')
    .update(role, 'utf8')
    .digest()
    .subarray(0, 20);
  return `ws1_${base32NoPadding(digest)}`;
}

export type BrokerControlV1 =
  | { t: 'hello'; protocol: 1; brokerInstanceId: string; launchNonce: string; sidecarPid: number; proof: string }
  | { t: 'hello_ok'; protocol: 1; brokerInstanceId: string; proof: string }
  | { t: 'open_data'; requestId: string; endpointId: string; expiresAtMs: number }
  | { t: 'data_ready'; requestId: string; streamId: string; dataEndpoint: string; attachNonce: string; expiresAtMs: number }
  | { t: 'attach_data'; streamId: string; attachNonce: string }
  | { t: 'data_ok'; streamId: string }
  | { t: 'command'; requestId: string; command: unknown }
  | { t: 'result'; requestId: string; result: unknown }
  | { t: 'cancel'; requestId: string }
  | { t: 'close'; requestId: string; reason: string }
  | { t: 'close_ok'; requestId: string }
  | { t: 'error'; requestId?: string; code: string; message: string };

const fields: Record<BrokerControlV1['t'], readonly string[]> = {
  hello: ['t', 'protocol', 'brokerInstanceId', 'launchNonce', 'sidecarPid', 'proof'],
  hello_ok: ['t', 'protocol', 'brokerInstanceId', 'proof'],
  open_data: ['t', 'requestId', 'endpointId', 'expiresAtMs'],
  data_ready: ['t', 'requestId', 'streamId', 'dataEndpoint', 'attachNonce', 'expiresAtMs'],
  attach_data: ['t', 'streamId', 'attachNonce'],
  data_ok: ['t', 'streamId'],
  command: ['t', 'requestId', 'command'],
  result: ['t', 'requestId', 'result'],
  cancel: ['t', 'requestId'],
  close: ['t', 'requestId', 'reason'],
  close_ok: ['t', 'requestId'],
  error: ['t', 'requestId', 'code', 'message'],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, name: string, max = WORKSPACE_SYNC_BROKER_MAX_ID_BYTES): string {
  if (typeof value !== 'string' || value.length === 0 || Buffer.byteLength(value, 'utf8') > max) {
    throw new Error(`invalid ${name}`);
  }
  return value;
}
function boundedIdentifier(value: unknown, name: string): string {
  const result = boundedString(value, name);
  if (!/^[\x21-\x7e]+$/.test(result)) throw new Error(`invalid ${name}`);
  return result;
}

function finiteNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`invalid ${name}`);
  return value;
}

const commandFields: Record<MutagenControlCommandV1['t'], readonly string[]> = {
  wait_for_change: ['t', 'requestId', 'previousStateIndex'],
  create: ['t', 'requestId', 'session'],
  get: ['t', 'requestId', 'sessionIdentifier'], list: ['t', 'requestId', 'cursor', 'limit'], flush: ['t', 'requestId', 'sessionIdentifier'],
  pause: ['t', 'requestId', 'sessionIdentifier'], resume: ['t', 'requestId', 'sessionIdentifier'], terminate: ['t', 'requestId', 'sessionIdentifier'],
  get_policy: ['t', 'requestId', 'sessionIdentifier', 'cursor', 'limit'],
  list_conflicts: ['t', 'requestId', 'sessionIdentifier', 'cursor', 'limit'], shutdown: ['t', 'requestId'],
  diagnose_selection: ['t', 'requestId', 'sessionIdentifier', 'side', 'path'],
};

function strictFields(value: Record<string, unknown>, allowed: readonly string[], owner: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`unknown ${owner} field: ${key}`);
}

function parseExternalEndpoint(value: unknown, name: string): string {
  const raw = boundedString(value, name, 267);
  const match = /^external:\/\/([\x21-\x7e]+)$/u.exec(raw);
  if (!match || !match[1] || match[1].includes('/') || match[1].includes('?') || match[1].includes('#')) {
    throw new Error(`invalid ${name}: expected opaque external endpoint`);
  }
  boundedIdentifier(match[1], `${name} identifier`);
  return raw;
}

function parsePatterns(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || value.length > WORKSPACE_SYNC_MAX_PATTERNS) throw new Error(`invalid ${name}`);
  return value.map((pattern) => boundedString(pattern, name, WORKSPACE_SYNC_MAX_PATTERN_BYTES));
}

function parseIncludePatterns(value: unknown): readonly string[] {
  const patterns = parsePatterns(value, 'extraIncludePatterns');
  if (patterns.some((pattern) => pattern.startsWith('!'))) throw new Error('invalid extraIncludePatterns');
  return patterns;
}

function parseMutagenContentPolicy(value: unknown): MutagenContentPolicy {
  if (!isRecord(value)) throw new Error('invalid contentPolicy');
  strictFields(value, ['selection', 'extraIgnorePatterns', 'extraIncludePatterns'], 'contentPolicy');
  if (value.selection !== 'git_worktree' && value.selection !== 'all_files') throw new Error('invalid contentPolicy selection');
  return {
    selection: value.selection,
    extraIgnorePatterns: parsePatterns(value.extraIgnorePatterns, 'extraIgnorePatterns'),
    extraIncludePatterns: parseIncludePatterns(value.extraIncludePatterns),
  };
}

function parseMutagenSessionDefinition(value: unknown): MutagenSessionDefinition {
  if (!isRecord(value)) throw new Error('invalid session definition');
  strictFields(value, ['alpha', 'beta', 'mode', 'contentPolicy', 'name', 'labels'], 'session');
  const alpha = parseExternalEndpoint(value.alpha, 'alpha');
  const beta = parseExternalEndpoint(value.beta, 'beta');
  if (alpha === beta) throw new Error('session endpoints must be distinct');
  if (value.mode !== 'one-way-safe' && value.mode !== 'one-way-replica' && value.mode !== 'two-way-safe') {
    throw new Error('invalid synchronization mode');
  }
  if (!isRecord(value.labels) || Object.keys(value.labels).length > 16) throw new Error('invalid session labels');
  const labels: Record<string, string> = {};
  for (const [key, label] of Object.entries(value.labels)) {
    labels[boundedIdentifier(key, 'label key')] = boundedString(label, 'label value');
  }
  return {
    alpha,
    beta,
    mode: value.mode,
    contentPolicy: parseMutagenContentPolicy(value.contentPolicy),
    name: boundedIdentifier(value.name, 'session name'),
    labels,
  };
}

/** Decimal uint64 keeps Mutagen's native cursor exact across the JSON boundary. */
export function parseMutagenStateIndex(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/u.test(value) || BigInt(value) > 0xffffffffffffffffn) {
    throw new Error('Invalid generic Mutagen state index');
  }
  return value;
}

export function parseMutagenControlCommandV1(value: unknown): MutagenControlCommandV1 {
  if (!isRecord(value) || typeof value.t !== 'string' || !Object.hasOwn(commandFields, value.t)) throw new Error('unknown mutagen control command');
  const tag = value.t as MutagenControlCommandV1['t'];
  for (const key of Object.keys(value)) if (!commandFields[tag].includes(key)) throw new Error(`unknown mutagen command field: ${key}`);
  boundedIdentifier(value.requestId, 'requestId');
  const requestId = boundedIdentifier(value.requestId, 'requestId');
  switch (tag) {
    case 'wait_for_change':
      return { t: tag, requestId, previousStateIndex: parseMutagenStateIndex(value.previousStateIndex) };
    case 'create': {
      return { t: tag, requestId, session: parseMutagenSessionDefinition(value.session) };
    }
    case 'get':
    case 'flush':
    case 'pause':
    case 'resume':
    case 'terminate':
      return { t: tag, requestId, sessionIdentifier: boundedIdentifier(value.sessionIdentifier, 'sessionIdentifier') };
    case 'list': {
      if (!Number.isInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 100) {
        throw new Error('invalid list limit');
      }
      return {
        t: tag,
        requestId,
        ...(value.cursor === undefined ? {} : { cursor: boundedIdentifier(value.cursor, 'cursor') }),
        limit: value.limit as number,
      };
    }
    case 'shutdown':
      return { t: tag, requestId };
    case 'diagnose_selection': {
      if (value.side !== 'alpha' && value.side !== 'beta') throw new Error('invalid selection diagnosis side');
      const path = WorkspaceSyncSelectionDiagnoseV1Schema.shape.path.parse(value.path);
      if (path.includes('\\')) throw new Error('invalid selection diagnosis path');
      return { t: tag, requestId, sessionIdentifier: boundedIdentifier(value.sessionIdentifier, 'sessionIdentifier'), side: value.side, path };
    }
    case 'get_policy':
    case 'list_conflicts': {
      if (!Number.isInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 100) {
        throw new Error('invalid conflict limit');
      }
      return {
        t: tag,
        requestId,
        sessionIdentifier: boundedIdentifier(value.sessionIdentifier, 'sessionIdentifier'),
        ...(value.cursor === undefined ? {} : { cursor: boundedIdentifier(value.cursor, 'cursor') }),
        limit: value.limit as number,
      };
    }
  }
}

/** Parses and validates a complete v1 control envelope, rejecting unknown fields/tags. */
export function parseBrokerControlV1(value: unknown): BrokerControlV1 {
  if (!isRecord(value) || typeof value.t !== 'string' || !Object.hasOwn(fields, value.t)) throw new Error('unknown broker control tag');
  const tag = value.t as BrokerControlV1['t'];
  const allowed = fields[tag];
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`unknown broker control field: ${key}`);
  if (tag !== 'error' && value.protocol !== undefined && value.protocol !== WORKSPACE_SYNC_BROKER_PROTOCOL) {
    throw new Error('unsupported broker protocol');
  }
  switch (tag) {
    case 'hello':
      if (value.protocol !== 1 || typeof value.sidecarPid !== 'number' || !Number.isSafeInteger(value.sidecarPid) || value.sidecarPid < 1) throw new Error('invalid hello');
      return { t: tag, protocol: 1, brokerInstanceId: boundedIdentifier(value.brokerInstanceId, 'brokerInstanceId'), launchNonce: boundedIdentifier(value.launchNonce, 'launchNonce'), sidecarPid: value.sidecarPid, proof: boundedString(value.proof, 'proof', 512) };
    case 'hello_ok':
      if (value.protocol !== 1) throw new Error('invalid hello_ok');
      return { t: tag, protocol: 1, brokerInstanceId: boundedIdentifier(value.brokerInstanceId, 'brokerInstanceId'), proof: boundedString(value.proof, 'proof', 512) };
    case 'open_data':
      return { t: tag, requestId: boundedIdentifier(value.requestId, 'requestId'), endpointId: boundedIdentifier(value.endpointId, 'endpointId'), expiresAtMs: finiteNumber(value.expiresAtMs, 'expiresAtMs') };
    case 'data_ready':
      return { t: tag, requestId: boundedIdentifier(value.requestId, 'requestId'), streamId: boundedIdentifier(value.streamId, 'streamId'), dataEndpoint: boundedString(value.dataEndpoint, 'dataEndpoint'), attachNonce: boundedIdentifier(value.attachNonce, 'attachNonce'), expiresAtMs: finiteNumber(value.expiresAtMs, 'expiresAtMs') };
    case 'attach_data':
      return { t: tag, streamId: boundedIdentifier(value.streamId, 'streamId'), attachNonce: boundedIdentifier(value.attachNonce, 'attachNonce') };
    case 'data_ok':
      return { t: tag, streamId: boundedIdentifier(value.streamId, 'streamId') };
    case 'command':
      { const requestId = boundedIdentifier(value.requestId, 'requestId'); const command = parseMutagenControlCommandV1(value.command); if (command.requestId !== requestId) throw new Error('command requestId mismatch'); return { t: tag, requestId, command }; }
    case 'result':
      return { t: tag, requestId: boundedIdentifier(value.requestId, 'requestId'), result: value.result };
    case 'cancel':
      return { t: tag, requestId: boundedIdentifier(value.requestId, 'requestId') };
    case 'close':
      return { t: tag, requestId: boundedIdentifier(value.requestId, 'requestId'), reason: boundedString(value.reason, 'reason', WORKSPACE_SYNC_BROKER_MAX_MESSAGE_BYTES) };
    case 'close_ok':
      return { t: tag, requestId: boundedIdentifier(value.requestId, 'requestId') };
    case 'error':
      if (value.requestId !== undefined) boundedIdentifier(value.requestId, 'requestId');
      return { t: tag, ...(value.requestId === undefined ? {} : { requestId: value.requestId as string }), code: boundedString(value.code, 'code', 128), message: boundedString(value.message, 'message', WORKSPACE_SYNC_BROKER_MAX_MESSAGE_BYTES) };
  }
}

export function encodeBrokerControlFrame(control: BrokerControlV1): Buffer {
  const parsed = parseBrokerControlV1(control);
  const payload = Buffer.from(JSON.stringify(parsed), 'utf8');
  if (payload.byteLength > WORKSPACE_SYNC_BROKER_MAX_FRAME_BYTES) throw new Error('broker control frame too large');
  const frame = Buffer.allocUnsafe(4 + payload.byteLength);
  frame.writeUInt32BE(payload.byteLength, 0);
  payload.copy(frame, 4);
  return frame;
}

/** Encodes a validated manager request using the request-specific frame budget. */
export function encodeBrokerCommandFrame(command: MutagenControlCommandV1): Buffer {
  const parsed = parseMutagenControlCommandV1(command);
  const envelope = { t: 'command' as const, requestId: parsed.requestId, command: parsed };
  const payload = Buffer.from(JSON.stringify(envelope), 'utf8');
  if (payload.byteLength > WORKSPACE_SYNC_BROKER_MAX_REQUEST_FRAME_BYTES) {
    throw new BrokerProtocolError('protocol_error', 'broker manager command exceeds bounded logical size');
  }
  const frame = Buffer.allocUnsafe(4 + payload.byteLength);
  frame.writeUInt32BE(payload.byteLength, 0);
  payload.copy(frame, 4);
  return frame;
}

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Incremental decoder for u32be + UTF-8 JSON control frames. */
export class BrokerControlFrameDecoder {
  private readonly chunks: Uint8Array[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private totalBytes = 0;
  private readonly maxFrameBytes: number;

  constructor(options: Readonly<{ maxFrameBytes?: typeof WORKSPACE_SYNC_BROKER_MAX_FRAME_BYTES | typeof WORKSPACE_SYNC_BROKER_MAX_REQUEST_FRAME_BYTES }> = {}) {
    this.maxFrameBytes = options.maxFrameBytes ?? WORKSPACE_SYNC_BROKER_MAX_CONTROL_FRAME_BYTES;
    if (this.maxFrameBytes !== WORKSPACE_SYNC_BROKER_MAX_CONTROL_FRAME_BYTES
      && this.maxFrameBytes !== WORKSPACE_SYNC_BROKER_MAX_REQUEST_FRAME_BYTES) {
      throw new Error('invalid broker frame budget');
    }
  }

  private compactIfNeeded(): void {
    if (this.headIndex === this.chunks.length) {
      this.chunks.length = 0;
      this.headIndex = 0;
      this.headOffset = 0;
    } else if (this.headIndex >= 64 && this.headIndex * 2 >= this.chunks.length) {
      this.chunks.copyWithin(0, this.headIndex);
      this.chunks.length -= this.headIndex;
      this.headIndex = 0;
    }
  }

  private peekUInt32BE(): number {
    const first = this.chunks[this.headIndex]!;
    if (first.byteLength - this.headOffset >= 4) {
      return (
        ((first[this.headOffset]! << 24)
        | (first[this.headOffset + 1]! << 16)
        | (first[this.headOffset + 2]! << 8)
        | first[this.headOffset + 3]!) >>> 0
      );
    }
    let value = 0;
    let remaining = 4;
    let idx = this.headIndex;
    let offset = this.headOffset;
    while (remaining > 0) {
      const current = this.chunks[idx]!;
      const available = current.byteLength - offset;
      const take = Math.min(available, remaining);
      for (let i = 0; i < take; i += 1) {
        value = (value * 256) + current[offset + i]!;
      }
      remaining -= take;
      idx += 1;
      offset = 0;
    }
    return value;
  }

  private skipBytes(count: number): void {
    let remaining = count;
    while (remaining > 0 && this.headIndex < this.chunks.length) {
      const current = this.chunks[this.headIndex]!;
      const available = current.byteLength - this.headOffset;
      if (remaining < available) {
        this.headOffset += remaining;
        this.totalBytes -= remaining;
        remaining = 0;
      } else {
        remaining -= available;
        this.totalBytes -= available;
        this.headIndex += 1;
        this.headOffset = 0;
      }
    }
    this.compactIfNeeded();
  }

  private readPayload(length: number): Uint8Array {
    const first = this.chunks[this.headIndex]!;
    const available = first.byteLength - this.headOffset;
    if (available >= length) {
      const slice = first.subarray(this.headOffset, this.headOffset + length);
      this.totalBytes -= length;
      if (length < available) {
        this.headOffset += length;
      } else {
        this.headIndex += 1;
        this.headOffset = 0;
      }
      this.compactIfNeeded();
      return slice;
    }
    const target = new Uint8Array(length);
    let written = 0;
    while (written < length && this.headIndex < this.chunks.length) {
      const current = this.chunks[this.headIndex]!;
      const avail = current.byteLength - this.headOffset;
      const take = Math.min(avail, length - written);
      target.set(current.subarray(this.headOffset, this.headOffset + take), written);
      written += take;
      this.totalBytes -= take;
      if (take < avail) {
        this.headOffset += take;
      } else {
        this.headIndex += 1;
        this.headOffset = 0;
      }
    }
    this.compactIfNeeded();
    return target;
  }

  push(chunk: Uint8Array): BrokerControlV1[] {
    if (chunk.byteLength > 0) {
      // Copy incoming chunk once so caller buffer reuse never mutates queued bytes.
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      this.chunks.push(copy);
      this.totalBytes += copy.byteLength;
    }
    const out: BrokerControlV1[] = [];
    while (this.totalBytes >= 4) {
      const length = this.peekUInt32BE();
      if (length === 0 || length > this.maxFrameBytes) throw new Error('invalid broker frame length');
      if (this.totalBytes < length + 4) break;
      this.skipBytes(4);
      const payload = this.readPayload(length);
      let value: unknown;
      try { value = JSON.parse(UTF8_FATAL_DECODER.decode(payload)); } catch { throw new Error('malformed broker control JSON'); }
      if (length > WORKSPACE_SYNC_BROKER_MAX_CONTROL_FRAME_BYTES
        && (!isRecord(value) || value.t !== 'command')) {
        throw new Error('oversized broker frame is not a manager command');
      }
      out.push(parseBrokerControlV1(value));
    }
    return out;
  }
  get bufferedBytes(): number { return this.totalBytes; }
}

function proofTranscript(label: string, protocol: number, instance: string, nonce: string, pid: number): Buffer {
  const parts = [label, String(protocol), instance, nonce, String(pid)];
  const byteLengths = parts.map((part) => Buffer.byteLength(part, 'utf8'));
  let total = 0;
  for (const len of byteLengths) total += 4 + len;
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const len = byteLengths[i]!;
    out.writeUInt32BE(len, offset);
    offset += 4;
    out.write(parts[i]!, offset, len, 'utf8');
    offset += len;
  }
  return out;
}

export function createBrokerHelloProof(secret: Uint8Array, hello: Pick<Extract<BrokerControlV1, { t: 'hello' }>, 'protocol' | 'brokerInstanceId' | 'launchNonce' | 'sidecarPid'>): string {
  return createHmac('sha256', secret).update(proofTranscript('workspace-sync-broker-hello-v1', hello.protocol, hello.brokerInstanceId, hello.launchNonce, hello.sidecarPid)).digest('base64url');
}

export function createBrokerHelloOkProof(secret: Uint8Array, hello: Pick<Extract<BrokerControlV1, { t: 'hello' }>, 'protocol' | 'brokerInstanceId' | 'launchNonce' | 'sidecarPid'>): string {
  return createHmac('sha256', secret).update(proofTranscript('workspace-sync-broker-ok-v1', hello.protocol, hello.brokerInstanceId, hello.launchNonce, hello.sidecarPid)).digest('base64url');
}

export function verifyBrokerProof(expected: string, actual: string): boolean {
  const left = Buffer.from(expected); const right = Buffer.from(actual);
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}
