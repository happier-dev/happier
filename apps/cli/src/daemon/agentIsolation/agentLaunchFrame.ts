import { isAbsolute } from 'node:path';
import { Readable } from 'node:stream';

/** Host-private stdin framing; the remainder of stdin belongs to the Agent. */
const magic = Buffer.from('HAPAGT1\n', 'ascii');
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const INVALID_JSON = Symbol('invalid_strict_json');

export type AgentLaunchStrictJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly AgentLaunchStrictJsonValue[]
  | { readonly [key: string]: AgentLaunchStrictJsonValue };

export type AgentLaunchNativeIdentity = Readonly<{
  username: string;
  agentUid: number;
  agentGid: number;
  home: string;
}>;

/** A host-bound transient alias parent; the shim executes its exact UID grant. */
export type AgentLaunchNativeSocketDirectory = Readonly<{
  path: string;
  daemonUid: number;
}>;

/** The private runner envelope and stdin frame consume the same file grammar. */
export type AgentLaunchAccountSettingsApplication = Readonly<{
  pluginId: string;
  pluginVersion: string;
  cliVersion: string;
  localAgentId: string;
  account: Readonly<Record<string, AgentLaunchStrictJsonValue>>;
}>;

export type AgentLaunchSelectedMaterial = Readonly<{ relativePath: string; contentBase64: string }>;
export type AgentLaunchPayload = Readonly<{
  v: 1;
  nativeIdentity?: AgentLaunchNativeIdentity;
  nativeSocketDirectory?: AgentLaunchNativeSocketDirectory;
  executable: string;
  args: readonly string[];
  cwd: string;
  runtimeHome: string;
  accountSettingsApplication?: AgentLaunchAccountSettingsApplication;
  environment: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
  preserveEnvKeys?: readonly string[];
  selectedMaterials: readonly AgentLaunchSelectedMaterial[];
  /** Ephemeral single-command operation launches may retire their own operation runtimeHome on clean exit. */
  retireOperationRuntime?: true;
}>;

/** Operation lease retirement uses the same RunAs transport without executing a child. */
export type AgentLaunchOperationCleanup = Readonly<{
  v: 1;
  action: 'retire_operation';
  runtimeHome: string;
  nativeIdentity?: AgentLaunchNativeIdentity;
}>;

/** Read-only RunAs control. Identity is mandatory and there is no launch material. */
export type AgentLaunchCwdResolution = Readonly<{
  v: 1;
  action: 'resolve_cwd';
  nativeIdentity: AgentLaunchNativeIdentity;
  cwd: string;
  workspaceRoots: readonly string[];
}>;

export type AgentLaunchFramePayload = AgentLaunchPayload | AgentLaunchOperationCleanup | AgentLaunchCwdResolution;

export type AgentLaunchCwdResolutionResult =
  | Readonly<{ status: 'resolved'; cwd: string; workspaceRoots: readonly (string | null)[] }>
  | Readonly<{ status: 'unavailable'; reason: 'cwd_unavailable' }>
  | Readonly<{ status: 'unavailable'; reason: 'root_unavailable'; rootIndex: number }>;

export class AgentLaunchFrameError extends Error {
  readonly code = 'agent_launch_frame_invalid';
  readonly stage = 'frame_read';
  constructor() {
    super('agent_launch_frame_invalid stage=frame_read');
    this.name = 'AgentLaunchFrameError';
  }
}

// Array.isArray does not narrow readonly array members, so the object arm needs its own guard.
function isStrictJsonObject(value: AgentLaunchStrictJsonValue): value is { readonly [key: string]: AgentLaunchStrictJsonValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isNonNullString(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0');
}

function isAbsolutePath(value: unknown): value is string {
  return isNonNullString(value) && isAbsolute(value);
}

export function isRelativeMaterialPath(value: unknown): value is string {
  return isNonNullString(value)
    && value.length > 0
    && !isAbsolute(value)
    && !value.includes('\\')
    && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function isBase64Bytes(value: unknown): value is string {
  return typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readStrictArray(value: unknown): unknown[] | null {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
  if (Object.keys(value).length !== value.length) return null;
  if (Object.getOwnPropertyNames(value).length !== value.length + 1) return null;
  if (Object.getOwnPropertySymbols(value).length !== 0) return null;
  const items = new Array<unknown>(value.length);
  for (let i = 0; i < value.length; i += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || descriptor.enumerable !== true || descriptor.get !== undefined || descriptor.set !== undefined || !('value' in descriptor)) {
      return null;
    }
    items[i] = descriptor.value;
  }
  return items;
}

function readPlainRecordEntries(value: unknown): Array<[string, unknown]> | null {
  if (!isPlainRecord(value)) return null;
  if (Object.getOwnPropertySymbols(value).length !== 0) return null;
  const keys = Object.keys(value);
  const entries: Array<[string, unknown]> = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (FORBIDDEN_RECORD_KEYS.has(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || descriptor.enumerable !== true || descriptor.get !== undefined || descriptor.set !== undefined || !('value' in descriptor)) {
      return null;
    }
    entries.push([key, descriptor.value]);
  }
  return entries;
}

type CloneJsonFrame =
  | { kind: 'array'; source: object; items: unknown[]; target: AgentLaunchStrictJsonValue[]; index: number }
  | { kind: 'object'; source: object; entries: Array<[string, unknown]>; target: Record<string, AgentLaunchStrictJsonValue>; index: number };

function cloneStrictJsonValue(root: unknown): AgentLaunchStrictJsonValue | typeof INVALID_JSON {
  const activeAncestors = new Set<object>();
  const stack: CloneJsonFrame[] = [];

  const beginValue = (value: unknown): { done: true; value: AgentLaunchStrictJsonValue } | { done: false; frame: CloneJsonFrame } | typeof INVALID_JSON => {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return { done: true, value };
    if (typeof value === 'number') return Number.isFinite(value) ? { done: true, value } : INVALID_JSON;
    if (typeof value !== 'object') return INVALID_JSON;
    if (activeAncestors.has(value)) return INVALID_JSON;
    if (Array.isArray(value)) {
      const items = readStrictArray(value);
      if (!items) return INVALID_JSON;
      activeAncestors.add(value);
      return { done: false, frame: { kind: 'array', source: value, items, target: new Array<AgentLaunchStrictJsonValue>(items.length), index: 0 } };
    }
    const entries = readPlainRecordEntries(value);
    if (!entries) return INVALID_JSON;
    activeAncestors.add(value);
    const target = Object.create(null) as Record<string, AgentLaunchStrictJsonValue>;
    return { done: false, frame: { kind: 'object', source: value, entries, target, index: 0 } };
  };

  const first = beginValue(root);
  if (first === INVALID_JSON) return INVALID_JSON;
  if (first.done) return first.value;
  stack.push(first.frame);

  let completed: AgentLaunchStrictJsonValue = null;
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (top.kind === 'array') {
      if (top.index < top.items.length) {
        const next = beginValue(top.items[top.index]);
        if (next === INVALID_JSON) return INVALID_JSON;
        if (next.done) {
          top.target[top.index] = next.value;
          top.index += 1;
        } else {
          stack.push(next.frame);
        }
        continue;
      }
      activeAncestors.delete(top.source);
      completed = Object.freeze(top.target);
      stack.pop();
    } else {
      if (top.index < top.entries.length) {
        const [key, entryValue] = top.entries[top.index]!;
        const next = beginValue(entryValue);
        if (next === INVALID_JSON) return INVALID_JSON;
        if (next.done) {
          top.target[key] = next.value;
          top.index += 1;
        } else {
          stack.push(next.frame);
        }
        continue;
      }
      activeAncestors.delete(top.source);
      completed = Object.freeze(top.target);
      stack.pop();
    }
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]!;
      if (parent.kind === 'array') {
        parent.target[parent.index] = completed;
        parent.index += 1;
      } else {
        const [parentKey] = parent.entries[parent.index]!;
        parent.target[parentKey] = completed;
        parent.index += 1;
      }
    }
  }
  return completed;
}

const NATIVE_IDENTITY_KEYS = new Set(['username', 'agentUid', 'agentGid', 'home']);
function parseNativeIdentity(value: unknown): AgentLaunchNativeIdentity | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, NATIVE_IDENTITY_KEYS)) return null;
  if (
    !isNonNullString(value.username)
    || !isPositiveSafeInt(value.agentUid)
    || !isPositiveSafeInt(value.agentGid)
    || !isAbsolutePath(value.home)
  ) {
    return null;
  }
  return { username: value.username, agentUid: value.agentUid, agentGid: value.agentGid, home: value.home };
}

const NATIVE_SOCKET_DIRECTORY_KEYS = new Set(['path', 'daemonUid']);
function parseNativeSocketDirectory(value: unknown): AgentLaunchNativeSocketDirectory | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, NATIVE_SOCKET_DIRECTORY_KEYS)) return null;
  if (!isAbsolutePath(value.path) || !isNonNegativeSafeInt(value.daemonUid)) return null;
  return { path: value.path, daemonUid: value.daemonUid };
}

const ACCOUNT_SETTINGS_KEYS = new Set(['pluginId', 'pluginVersion', 'cliVersion', 'localAgentId', 'account']);
function parseAccountSettingsApplication(value: unknown): AgentLaunchAccountSettingsApplication | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ACCOUNT_SETTINGS_KEYS)) return null;
  if (
    !isNonNullString(value.pluginId)
    || !isNonNullString(value.pluginVersion)
    || !isNonNullString(value.cliVersion)
    || !isNonNullString(value.localAgentId)
    || !isPlainRecord(value.account)
  ) {
    return null;
  }
  const clonedAccount = cloneStrictJsonValue(value.account);
  if (clonedAccount === INVALID_JSON || !isStrictJsonObject(clonedAccount)) {
    return null;
  }
  return {
    pluginId: value.pluginId,
    pluginVersion: value.pluginVersion,
    cliVersion: value.cliVersion,
    localAgentId: value.localAgentId,
    account: clonedAccount,
  };
}

const SELECTED_MATERIAL_KEYS = new Set(['relativePath', 'contentBase64']);
const PAYLOAD_KEYS = new Set([
  'v', 'nativeIdentity', 'nativeSocketDirectory', 'executable', 'args', 'cwd',
  'runtimeHome', 'accountSettingsApplication', 'environment', 'unsetEnvKeys', 'preserveEnvKeys', 'selectedMaterials',
  'retireOperationRuntime',
]);
const OPERATION_CLEANUP_KEYS = new Set(['v', 'action', 'runtimeHome', 'nativeIdentity']);
const CWD_RESOLUTION_KEYS = new Set(['v', 'action', 'nativeIdentity', 'cwd', 'workspaceRoots']);

function parseOptionalEnvironmentKeys(value: unknown): readonly string[] | null | undefined {
  if (value === undefined) return undefined;
  const keys = readStrictArray(value);
  return keys?.every((key): key is string =>
    typeof key === 'string' && !FORBIDDEN_RECORD_KEYS.has(key) && ENV_KEY_PATTERN.test(key)) ? keys : null;
}

function tryParseLaunchPayload(input: unknown): AgentLaunchPayload | null {
  if (!isPlainRecord(input) || !hasOnlyAllowedKeys(input, PAYLOAD_KEYS)) return null;
  if (input.v !== 1 || !isAbsolutePath(input.executable) || !isAbsolutePath(input.cwd) || !isAbsolutePath(input.runtimeHome)) {
    return null;
  }
  const rawArgs = readStrictArray(input.args);
  if (!rawArgs) return null;
  const args: string[] = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (!isNonNullString(arg)) return null;
    args.push(arg);
  }
  let nativeIdentity: AgentLaunchNativeIdentity | undefined;
  if (input.nativeIdentity !== undefined) {
    const parsed = parseNativeIdentity(input.nativeIdentity);
    if (!parsed) return null;
    nativeIdentity = parsed;
  }
  let nativeSocketDirectory: AgentLaunchNativeSocketDirectory | undefined;
  if (input.nativeSocketDirectory !== undefined) {
    const parsed = parseNativeSocketDirectory(input.nativeSocketDirectory);
    if (!parsed) return null;
    nativeSocketDirectory = parsed;
  }
  let accountSettingsApplication: AgentLaunchAccountSettingsApplication | undefined;
  if (input.accountSettingsApplication !== undefined) {
    const parsed = parseAccountSettingsApplication(input.accountSettingsApplication);
    if (!parsed) return null;
    accountSettingsApplication = parsed;
  }
  if (input.retireOperationRuntime !== undefined && input.retireOperationRuntime !== true) return null;
  const envEntries = readPlainRecordEntries(input.environment);
  if (!envEntries) return null;
  const environment: Record<string, string> = Object.create(null);
  for (let i = 0; i < envEntries.length; i += 1) {
    const [key, val] = envEntries[i]!;
    if (FORBIDDEN_RECORD_KEYS.has(key) || !ENV_KEY_PATTERN.test(key) || !isNonNullString(val)) return null;
    environment[key] = val;
  }
  const unsetEnvKeys = parseOptionalEnvironmentKeys(input.unsetEnvKeys);
  const preserveEnvKeys = parseOptionalEnvironmentKeys(input.preserveEnvKeys);
  if (unsetEnvKeys === null || preserveEnvKeys === null) return null;
  const rawMaterials = readStrictArray(input.selectedMaterials);
  if (!rawMaterials) return null;
  const selectedMaterials: AgentLaunchSelectedMaterial[] = [];
  const seenPaths = new Set<string>();
  for (let i = 0; i < rawMaterials.length; i += 1) {
    const item = rawMaterials[i];
    if (!isPlainRecord(item) || !hasOnlyAllowedKeys(item, SELECTED_MATERIAL_KEYS)) return null;
    if (!isRelativeMaterialPath(item.relativePath) || !isBase64Bytes(item.contentBase64)) return null;
    if (seenPaths.has(item.relativePath)) return null;
    seenPaths.add(item.relativePath);
    selectedMaterials.push({ relativePath: item.relativePath, contentBase64: item.contentBase64 });
  }
  return {
    v: 1,
    ...(nativeIdentity ? { nativeIdentity } : {}),
    ...(nativeSocketDirectory ? { nativeSocketDirectory } : {}),
    executable: input.executable,
    args,
    cwd: input.cwd,
    runtimeHome: input.runtimeHome,
    ...(accountSettingsApplication ? { accountSettingsApplication } : {}),
    environment,
    ...(unsetEnvKeys?.length ? { unsetEnvKeys } : {}),
    ...(preserveEnvKeys?.length ? { preserveEnvKeys } : {}),
    selectedMaterials,
    ...(input.retireOperationRuntime === true ? { retireOperationRuntime: true as const } : {}),
  };
}

function tryParseOperationCleanup(input: unknown): AgentLaunchOperationCleanup | null {
  if (!isPlainRecord(input) || !hasOnlyAllowedKeys(input, OPERATION_CLEANUP_KEYS)) return null;
  if (input.v !== 1 || input.action !== 'retire_operation' || !isAbsolutePath(input.runtimeHome)) return null;
  let nativeIdentity: AgentLaunchNativeIdentity | undefined;
  if (input.nativeIdentity !== undefined) {
    const parsed = parseNativeIdentity(input.nativeIdentity);
    if (!parsed) return null;
    nativeIdentity = parsed;
  }
  return { v: 1, action: 'retire_operation', runtimeHome: input.runtimeHome, ...(nativeIdentity ? { nativeIdentity } : {}) };
}

function tryParseCwdResolution(input: unknown): AgentLaunchCwdResolution | null {
  if (!isPlainRecord(input) || !hasOnlyAllowedKeys(input, CWD_RESOLUTION_KEYS)) return null;
  if (input.v !== 1 || input.action !== 'resolve_cwd' || !isAbsolutePath(input.cwd)) return null;
  const nativeIdentity = parseNativeIdentity(input.nativeIdentity);
  if (!nativeIdentity) return null;
  const rawRoots = readStrictArray(input.workspaceRoots);
  if (!rawRoots) return null;
  const workspaceRoots: string[] = [];
  for (let i = 0; i < rawRoots.length; i += 1) {
    const root = rawRoots[i];
    if (!isAbsolutePath(root)) return null;
    workspaceRoots.push(root);
  }
  return { v: 1, action: 'resolve_cwd', nativeIdentity, cwd: input.cwd, workspaceRoots };
}

const CWD_RESULT_RESOLVED_KEYS = new Set(['status', 'cwd', 'workspaceRoots']);
const CWD_RESULT_CWD_UNAVAILABLE_KEYS = new Set(['status', 'reason']);
const CWD_RESULT_ROOT_UNAVAILABLE_KEYS = new Set(['status', 'reason', 'rootIndex']);

export function parseAgentLaunchCwdResolutionResult(stdout: string | Buffer, rootCount: number): AgentLaunchCwdResolutionResult {
  let decoded: unknown;
  try { decoded = JSON.parse(String(stdout)); } catch { throw new AgentLaunchFrameError(); }
  if (!isPlainRecord(decoded)) throw new AgentLaunchFrameError();
  if (decoded.status === 'resolved') {
    const rawRoots = readStrictArray(decoded.workspaceRoots);
    if (
      !hasOnlyAllowedKeys(decoded, CWD_RESULT_RESOLVED_KEYS)
      || !isAbsolutePath(decoded.cwd)
      || !rawRoots
      || rawRoots.length !== rootCount
    ) {
      throw new AgentLaunchFrameError();
    }
    const workspaceRoots: Array<string | null> = [];
    let resolvedAnyRoot = false;
    for (let i = 0; i < rawRoots.length; i += 1) {
      const entry = rawRoots[i];
      if (entry === null) {
        workspaceRoots.push(null);
      } else if (isAbsolutePath(entry)) {
        workspaceRoots.push(entry);
        resolvedAnyRoot = true;
      } else {
        throw new AgentLaunchFrameError();
      }
    }
    if (rootCount > 0 && !resolvedAnyRoot) {
      throw new AgentLaunchFrameError();
    }
    return { status: 'resolved', cwd: decoded.cwd, workspaceRoots };
  }
  if (decoded.status === 'unavailable') {
    if (decoded.reason === 'cwd_unavailable') {
      if (!hasOnlyAllowedKeys(decoded, CWD_RESULT_CWD_UNAVAILABLE_KEYS)) throw new AgentLaunchFrameError();
      return { status: 'unavailable', reason: 'cwd_unavailable' };
    }
    if (decoded.reason === 'root_unavailable') {
      if (
        !hasOnlyAllowedKeys(decoded, CWD_RESULT_ROOT_UNAVAILABLE_KEYS)
        || !isNonNegativeSafeInt(decoded.rootIndex)
        || decoded.rootIndex >= rootCount
      ) {
        throw new AgentLaunchFrameError();
      }
      return { status: 'unavailable', reason: 'root_unavailable', rootIndex: decoded.rootIndex };
    }
  }
  throw new AgentLaunchFrameError();
}

function parseAgentLaunchControlFrame(input: unknown): AgentLaunchFramePayload {
  const parsed = tryParseLaunchPayload(input) ?? tryParseOperationCleanup(input) ?? tryParseCwdResolution(input);
  if (!parsed) throw new AgentLaunchFrameError();
  return parsed;
}

export function parseAgentLaunchPayload(input: unknown): AgentLaunchPayload {
  const parsed = tryParseLaunchPayload(input);
  if (!parsed) throw new AgentLaunchFrameError();
  return parsed;
}

export function encodeAgentLaunchFrame(payload: AgentLaunchFramePayload): Buffer {
  const body = Buffer.from(JSON.stringify(parseAgentLaunchControlFrame(payload)), 'utf8');
  const header = Buffer.alloc(magic.length + 4);
  magic.copy(header);
  // The uint32 frame length is the format boundary, not a phase-local data cap.
  header.writeUInt32BE(body.length, magic.length);
  return Buffer.concat([header, body]);
}

function decodeLaunchPayloadFromPreamble(preamble: Uint8Array): AgentLaunchPayload | null {
  const bytes = Buffer.from(preamble.buffer, preamble.byteOffset, preamble.byteLength);
  if (bytes.length < magic.length + 4 || !bytes.subarray(0, magic.length).equals(magic)) return null;
  if (bytes.length !== magic.length + 4 + bytes.readUInt32BE(magic.length)) throw new AgentLaunchFrameError();
  let decoded: unknown;
  try { decoded = JSON.parse(bytes.subarray(magic.length + 4).toString('utf8')); } catch { throw new AgentLaunchFrameError(); }
  const payload = parseAgentLaunchControlFrame(decoded);
  if (!('environment' in payload)) return null;
  return payload;
}

/** A RunAs launch carries the Agent environment in this frame rather than in the
 * wrapper's process environment. Rewrites that environment; returns null when the
 * preamble is not a launch payload frame. */
export function transformAgentLaunchFrameEnvironment(
  preamble: Uint8Array,
  transform: (environment: Readonly<Record<string, string>>) => Readonly<Record<string, string>>,
): Buffer | null {
  const payload = decodeLaunchPayloadFromPreamble(preamble);
  if (!payload) return null;
  return encodeAgentLaunchFrame({ ...payload, environment: transform(payload.environment) });
}

/** Marks a single-command operation launch frame to retire its ephemeral operation
 * runtimeHome in the same `agent-launch` process right after child exit. */
export function withAgentLaunchOperationSelfRetirement(preamble: Uint8Array): Buffer | null {
  const payload = decodeLaunchPayloadFromPreamble(preamble);
  if (!payload) return null;
  return encodeAgentLaunchFrame({ ...payload, retireOperationRuntime: true });
}

async function readExactly(input: Readable, length: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let remaining = length;
  while (remaining > 0) {
    // Read only buffered bytes; do not grow Node's high-water mark to a
    // credential projection's declared frame length.
    const chunk: unknown = input.read(Math.min(remaining, Math.max(input.readableLength, 1)));
    if (chunk !== null) {
      if (!Buffer.isBuffer(chunk)) throw new AgentLaunchFrameError();
      chunks.push(chunk);
      remaining -= chunk.length;
      continue;
    }
    if (input.readableEnded || input.destroyed) throw new AgentLaunchFrameError();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        input.off('readable', onReadable);
        input.off('end', onEnd);
        input.off('error', onError);
        input.off('close', onEnd);
      };
      const onReadable = () => { cleanup(); resolve(); };
      const onEnd = () => { cleanup(); reject(new AgentLaunchFrameError()); };
      const onError = () => { cleanup(); reject(new AgentLaunchFrameError()); };
      input.once('readable', onReadable);
      input.once('end', onEnd);
      input.once('error', onError);
      input.once('close', onEnd);
    });
  }
  return Buffer.concat(chunks, length);
}

export function readAgentLaunchFrame(input: Readable, transport?: 'terminal'): Promise<AgentLaunchPayload>;
export function readAgentLaunchFrame(input: Readable, transport: 'terminal' | undefined, allowOperationCleanup: true): Promise<AgentLaunchFramePayload>;
export async function readAgentLaunchFrame(input: Readable, transport?: 'terminal', allowOperationCleanup?: true): Promise<AgentLaunchFramePayload> {
  if (transport === 'terminal') return readAgentLaunchTerminalFrame(input, allowOperationCleanup);
  const header = await readExactly(input, magic.length + 4);
  if (!header.subarray(0, magic.length).equals(magic)) throw new AgentLaunchFrameError();
  const body = await readExactly(input, header.readUInt32BE(magic.length));
  let decoded: unknown;
  try { decoded = JSON.parse(body.toString('utf8')); } catch { throw new AgentLaunchFrameError(); }
  return allowOperationCleanup ? parseAgentLaunchControlFrame(decoded) : parseAgentLaunchPayload(decoded);
}

/** A PTY starts in canonical/echo mode. No selected bytes cross it until the
 * receiving shim has made that very terminal raw and emitted this marker. */
export const AGENT_LAUNCH_TERMINAL_READY = '\x1b]777;happier-agent-launch-ready\x07';
export const AGENT_LAUNCH_TERMINAL_ACCEPTED = '\x1b]777;happier-agent-launch-accepted\x07';
export const AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED = '\x1b]777;happier-agent-launch-operation-runtime-retired\x07';

/** Preserve the binary frame over PtyProcess's UTF-8 string write boundary. */
export function encodeAgentLaunchTerminalFrame(frame: Uint8Array): string {
  return Buffer.from(frame).toString('base64') + '\n';
}

async function readAgentLaunchTerminalFrame(input: Readable, allowOperationCleanup?: true): Promise<AgentLaunchFramePayload> {
  const encoded: Buffer[] = [];
  while (true) {
    const chunk = await readExactly(input, Math.max(input.readableLength, 1));
    const newline = chunk.indexOf(10);
    if (newline < 0) { encoded.push(chunk); continue; }
    encoded.push(chunk.subarray(0, newline));
    if (newline + 1 < chunk.length) input.unshift(chunk.subarray(newline + 1));
    break;
  }
  const text = Buffer.concat(encoded).toString('ascii');
  const frame = Buffer.from(text, 'base64');
  if (!text.length || frame.toString('base64') !== text) throw new AgentLaunchFrameError();
  const decoded = Readable.from([frame], { objectMode: false });
  const payload = allowOperationCleanup ? await readAgentLaunchFrame(decoded, undefined, true) : await readAgentLaunchFrame(decoded);
  if (decoded.readableLength || decoded.read() !== null) throw new AgentLaunchFrameError();
  return payload;
}
