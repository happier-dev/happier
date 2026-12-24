import { watch, type FSWatcher } from 'node:fs';
import { chmod, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import type { Metadata } from '@/api/types';
import { isMultiplexerTerminalHost } from '@happier-dev/agents/runtime/terminal/inputInjection';
import type { TerminalHostHandle } from '@happier-dev/agents';
import { normalizeHerdrCoreTerminalIdentity, readAgentManagerTerminalIdentity } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import type { ProcessBirthWitness } from '@/daemon/processIdentity';
import { ProcessBirthWitnessSchema } from '@/processes/census/decodeHelperCensus';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { isTerminalMode } from '@/terminal/runtime/terminalConfig';
import type { BorrowedTerminalProcessIdentity } from '@/terminal/host/borrowedTerminalProcess';

const TERMINAL_HOST_DESCRIPTOR_LOCK_TIMEOUT_MS = 5_000;
const TERMINAL_HOST_DESCRIPTOR_LOCK_STALE_AFTER_MS = 30_000;
const TERMINAL_ATTACHMENT_METADATA_LOCK_TIMEOUT_MS = 5_000;
const TERMINAL_ATTACHMENT_METADATA_LOCK_STALE_AFTER_MS = 30_000;

export type TerminalAttachmentInfo = {
  version: 1;
  sessionId: string;
  terminal: NonNullable<Metadata['terminal']>;
  updatedAt: number;
};

export type TerminalAttachmentId = NonNullable<TerminalHostHandle['attachmentId']>;

export type LegacyTerminalHostAttachmentInfo = Readonly<{
  version: 1;
  sessionId: string;
  handle: TerminalHostHandle;
  updatedAt: number;
}>;

export type BoundTerminalHostAttachmentInfo = Readonly<{
  version: 2;
  attachmentId: TerminalAttachmentId;
  sessionId: string;
  handle: TerminalHostHandle & Readonly<{ attachmentId: TerminalAttachmentId }>;
  updatedAt: number;
}>;

export type BorrowedTerminalHostAttachmentInfo = Readonly<{
  version: 3;
  lifecycle: 'borrowed';
  nativeClientProcess?: BorrowedTerminalProcessIdentity;
  nativeClientDescendants?: readonly BorrowedTerminalClientDescendant[];
  attachmentId: TerminalAttachmentId;
  sessionId: string;
  handle: TerminalHostHandle & Readonly<{ attachmentId: TerminalAttachmentId }>;
  updatedAt: number;
}>;

export type BorrowedTerminalClientDescendant = ProcessBirthWitness
  | (BorrowedTerminalProcessIdentity & Readonly<{ ancestryUnverified?: true }>)
  | Readonly<{ pid: number; processInstanceFingerprint: null; ancestryUnverified?: never }>;

export type ExactTerminalHostAttachmentInfo = BoundTerminalHostAttachmentInfo | BorrowedTerminalHostAttachmentInfo;
export type TerminalHostAttachmentInfo = LegacyTerminalHostAttachmentInfo | ExactTerminalHostAttachmentInfo;

export type TerminalHostAttachmentReadState =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'present'; info: TerminalHostAttachmentInfo }>
  | Readonly<{ status: 'unreadable'; reason: 'invalid' | 'io_error' }>;

export function createTerminalAttachmentId(): TerminalAttachmentId {
  return randomUUID() as TerminalAttachmentId;
}

function sessionsDir(happyHomeDir: string): string {
  return join(happyHomeDir, 'terminal', 'sessions');
}

function sessionIdToFilename(sessionId: string): string {
  return encodeURIComponent(sessionId);
}

function sessionFilePath(happyHomeDir: string, sessionId: string): string {
  return join(sessionsDir(happyHomeDir), `${sessionIdToFilename(sessionId)}.json`);
}

function terminalHostFilePath(happyHomeDir: string, sessionId: string): string {
  return join(sessionsDir(happyHomeDir), `${sessionIdToFilename(sessionId)}.host.json`);
}

async function withTerminalAttachmentMetadataLock<TResult>(
  path: string,
  effect: () => Promise<TResult>,
): Promise<TResult> {
  return await withJsonOwnerFileLock({
    lockPath: `${path}.lock`,
    timeoutMs: TERMINAL_ATTACHMENT_METADATA_LOCK_TIMEOUT_MS,
    staleAfterMs: TERMINAL_ATTACHMENT_METADATA_LOCK_STALE_AFTER_MS,
    errorCode: 'terminal_attachment_metadata_lock_unavailable',
  }, effect);
}

async function withTerminalHostDescriptorLock<TResult>(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>, effect: () => Promise<TResult>): Promise<TResult> {
  return await withJsonOwnerFileLock({
    lockPath: `${terminalHostFilePath(params.happyHomeDir, params.sessionId)}.lock`,
    timeoutMs: TERMINAL_HOST_DESCRIPTOR_LOCK_TIMEOUT_MS,
    staleAfterMs: TERMINAL_HOST_DESCRIPTOR_LOCK_STALE_AFTER_MS,
    errorCode: 'terminal_host_descriptor_lock_unavailable',
  }, effect);
}

function legacySessionFilePath(happyHomeDir: string, sessionId: string): string {
  return join(sessionsDir(happyHomeDir), `${sessionId}.json`);
}

export async function writeTerminalAttachmentInfo(params: {
  happyHomeDir: string;
  sessionId: string;
  terminal: NonNullable<Metadata['terminal']>;
}): Promise<void> {
  const dir = sessionsDir(params.happyHomeDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // Best-effort: mkdir does not update permissions for existing dirs.
  await chmod(dir, 0o700).catch(() => {});

  const info: TerminalAttachmentInfo = {
    version: 1,
    sessionId: params.sessionId,
    terminal: params.terminal,
    updatedAt: Date.now(),
  };

  const path = sessionFilePath(params.happyHomeDir, params.sessionId);
  await withTerminalAttachmentMetadataLock(path, async () => {
    const current = await readRemoteDevBoundTerminalAttachmentState(params, [path]);
    // A 0.2 record can still hold the children an unfinished Stop has to end.
    if (current.status === 'present' && await hasRetainedDescendants(current.info)) return;
    await writeJsonAtomic(path, info);
  });
}

function parseTerminalHostHandle(value: unknown): TerminalHostHandle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  // Released 0.2 wrote the in-runner console host as `windows_console`; it is the `pty` host's kind now.
  if (record.kind === 'windows_console') return parseTerminalHostHandle({ ...record, kind: 'pty' });
  if (!isMultiplexerTerminalHost(record.kind) && record.kind !== 'pty') return null;
  if (typeof record.sessionName !== 'string' || !record.sessionName.trim()) return null;
  if (record.kind === 'herdr' && (
    typeof record.socketPath !== 'string' || !record.socketPath.trim()
    || typeof record.terminalId !== 'string' || !record.terminalId.trim()
  )) return null;
  if (record.kind === 'agent_manager' && !readAgentManagerTerminalIdentity(record)) return null;
  if (record.kind === 'herdr_core' && !normalizeHerdrCoreTerminalIdentity(record)) return null;
  const attachMetadata = record.attachMetadata;
  if (!attachMetadata || typeof attachMetadata !== 'object' || Array.isArray(attachMetadata)) return null;
  const metadata = attachMetadata as Record<string, unknown>;
  if (metadata.attachStrategy !== 'terminal_host') return null;
  if (metadata.topology !== 'exclusive' && metadata.topology !== 'shared') return null;
  const expectedCommandFragments = Array.isArray(record.expectedCommandFragments)
    && record.expectedCommandFragments.every((fragment) => typeof fragment === 'string')
    ? record.expectedCommandFragments as string[]
    : undefined;
  return {
    ...(typeof record.attachmentId === 'string' && record.attachmentId.trim()
      ? { attachmentId: record.attachmentId as TerminalAttachmentId }
      : {}),
    kind: record.kind,
    sessionName: record.sessionName,
    ...(typeof record.paneId === 'string' && record.paneId ? { paneId: record.paneId } : {}),
    ...(typeof record.socketDir === 'string' && record.socketDir ? { socketDir: record.socketDir } : {}),
    ...(typeof record.socketPath === 'string' && record.socketPath ? { socketPath: record.socketPath } : {}),
    ...(typeof record.terminalId === 'string' && record.terminalId ? { terminalId: record.terminalId } : {}),
    ...(expectedCommandFragments ? { expectedCommandFragments } : {}),
    attachMetadata: {
      attachStrategy: 'terminal_host',
      topology: metadata.topology,
      ...(metadata.locality === 'same_machine'
        || metadata.locality === 'session_machine'
        || metadata.locality === 'network_reachable'
        ? { locality: metadata.locality }
        : {}),
      ...(typeof metadata.maxClients === 'number' || metadata.maxClients === null
        ? { maxClients: metadata.maxClients }
        : {}),
      ...(typeof metadata.requiresLocalAttachmentInfo === 'boolean'
        ? { requiresLocalAttachmentInfo: metadata.requiresLocalAttachmentInfo }
        : {}),
      ...(metadata.liveProbe === 'none' || metadata.liveProbe === 'optional' || metadata.liveProbe === 'required'
        ? { liveProbe: metadata.liveProbe }
        : {}),
    },
  };
}

function terminalHostHandlesEqual(left: TerminalHostHandle, right: TerminalHostHandle): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function parseNativeClientProcess(value: unknown): BorrowedTerminalProcessIdentity | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return typeof record.pid === 'number' && Number.isInteger(record.pid) && record.pid > 0
    && typeof record.processInstanceFingerprint === 'string' && record.processInstanceFingerprint.trim()
    ? { pid: record.pid, processInstanceFingerprint: record.processInstanceFingerprint } : null;
}

export function terminalMetadataMatchesHostHandle(
  terminal: NonNullable<Metadata['terminal']>,
  handle: TerminalHostHandle,
  knownAttachmentId: string | undefined = terminal.controlServiceabilityV1?.attachmentId,
): boolean {
  const socketDir = typeof handle.socketDir === 'string' ? handle.socketDir.trim() : '';
  if (handle.kind === 'tmux') {
    const paneId = typeof handle.paneId === 'string' ? handle.paneId.trim() : '';
    const target = paneId ? `${handle.sessionName.trim()}:${paneId}` : handle.sessionName.trim();
    const persistedTmpDir = typeof terminal.tmux?.tmpDir === 'string' ? terminal.tmux.tmpDir.trim() : '';
    return terminal.mode === 'tmux'
      && terminal.tmux?.target.trim() === target
      && persistedTmpDir === socketDir;
  }
  if (handle.kind === 'zellij') {
    const terminalRecord = terminal as typeof terminal & Readonly<{
      zellij?: Readonly<{ sessionName?: unknown; paneId?: unknown; socketDirV1?: unknown }>;
    }>;
    const sessionName = typeof terminalRecord.zellij?.sessionName === 'string'
      ? terminalRecord.zellij.sessionName.trim()
      : '';
    const paneId = typeof terminalRecord.zellij?.paneId === 'string'
      ? terminalRecord.zellij.paneId.trim()
      : '';
    const persistedSocketDir = typeof terminalRecord.zellij?.socketDirV1 === 'string'
      ? terminalRecord.zellij.socketDirV1.trim()
      : '';
    return terminal.mode === 'zellij'
      && sessionName === handle.sessionName.trim()
      && paneId === (handle.paneId?.trim() ?? '')
      && persistedSocketDir === socketDir;
  }
  if (handle.kind === 'agent_manager') {
    const identity = readAgentManagerTerminalIdentity(terminal.agentManager);
    return terminal.mode === 'agent_manager'
      && identity !== null
      && identity.sessionName === handle.sessionName
      && identity.socketPath === handle.socketPath
      && identity.paneId === handle.paneId
      && identity.terminalId === handle.terminalId;
  }
  if (handle.kind === 'herdr') {
    return terminal.mode === 'herdr'
      && terminal.herdr?.sessionName === handle.sessionName.trim()
      && terminal.herdr?.socketPath === handle.socketPath?.trim()
      && terminal.herdr?.terminalId === handle.terminalId?.trim();
  }
  if (handle.kind === 'herdr_core') {
    if (terminal.mode !== 'herdr_core') return false;
    const recorded = normalizeHerdrCoreTerminalIdentity(terminal.herdrCore);
    const expected = normalizeHerdrCoreTerminalIdentity(handle);
    return recorded !== null && expected !== null
      && recorded.sessionName === expected.sessionName
      && recorded.socketPath === expected.socketPath
      && recorded.terminalId === expected.terminalId;
  }
  if (handle.kind === 'pty') {
    // PTY metadata has no reconstructible host geometry; its committed ID is the binding.
    const attachmentId = knownAttachmentId?.trim();
    return (terminal.mode === 'pty' ? terminal.pty?.host === 'holder'
      : terminal.mode === 'windows_console' && terminal.windows?.host === 'console')
      && Boolean(attachmentId) && attachmentId === handle.attachmentId;
  }
  return false;
}

/** Whether an unfinished Stop recorded a child that isn't proven dead. */
async function hasRetainedDescendants(info: TerminalHostAttachmentInfo): Promise<boolean> {
  if (info.version !== 3 || !info.nativeClientDescendants?.length) return false;
  const { readTerminalClientProcessState } = await import('@/terminal/host/terminalClientCustody');
  for (const descendant of info.nativeClientDescendants) {
    if (await readTerminalClientProcessState(descendant) !== 'dead') return true;
  }
  return false;
}

function isExactAttachmentVersion(version: unknown): version is 2 | 3 | 4 {
  return version === 2 || version === 3 || version === 4;
}

function parseExactTerminalHostAttachmentInfo(
  parsed: Record<string, unknown>,
  sessionId: string,
  handle: TerminalHostHandle,
): ExactTerminalHostAttachmentInfo | null {
  if (!isExactAttachmentVersion(parsed.version) || parsed.sessionId !== sessionId) return null;
  const borrowed = parsed.version !== 2;
  if (borrowed && parsed.lifecycle !== 'borrowed') return null;
  if (typeof parsed.attachmentId !== 'string' || !parsed.attachmentId.trim()) return null;
  if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
  if (handle.attachmentId !== parsed.attachmentId) return null;
  const nativeClientProcess = parsed.nativeClientProcess === undefined ? undefined : parseNativeClientProcess(parsed.nativeClientProcess);
  if (parsed.nativeClientProcess !== undefined && (!borrowed || !nativeClientProcess)) return null;
  let nativeClientDescendants: BorrowedTerminalClientDescendant[] | undefined;
  if (parsed.nativeClientDescendants !== undefined) {
    if (!nativeClientProcess || !Array.isArray(parsed.nativeClientDescendants)) return null;
    nativeClientDescendants = [];
    const seen = new Set<number>();
    for (const candidate of parsed.nativeClientDescendants) {
      const member = parseBorrowedTerminalClientDescendant(candidate);
      if (!member || seen.has(member.pid)
        || ('processInstanceFingerprint' in member && member.pid === nativeClientProcess.pid
          && member.processInstanceFingerprint === nativeClientProcess.processInstanceFingerprint)) return null;
      seen.add(member.pid);
      nativeClientDescendants.push(member);
    }
  }
  const exactBase = {
    attachmentId: parsed.attachmentId as TerminalAttachmentId,
    sessionId,
    handle: handle as TerminalHostHandle & Readonly<{ attachmentId: TerminalAttachmentId }>,
    updatedAt: parsed.updatedAt,
  };
  return borrowed
    ? { version: 3, lifecycle: 'borrowed', ...exactBase, ...(nativeClientProcess ? { nativeClientProcess } : {}),
        ...(nativeClientDescendants ? { nativeClientDescendants } : {}) }
    : { version: 2, ...exactBase };
}

function parseBorrowedTerminalClientDescendant(value: unknown): BorrowedTerminalClientDescendant | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.pid !== 'number' || !Number.isSafeInteger(record.pid) || record.pid <= 1) return null;
  if ('start' in record) {
    const witness = ProcessBirthWitnessSchema.safeParse(record);
    return witness.success ? witness.data : null;
  }
  const { pid, ancestryUnverified } = record;
  if (record.processInstanceFingerprint === null && ancestryUnverified === undefined) {
    return { pid, processInstanceFingerprint: null };
  }
  if (ancestryUnverified !== undefined && ancestryUnverified !== true) return null;
  const identity = parseNativeClientProcess(record);
  return identity && (ancestryUnverified ? { ...identity, ancestryUnverified } : identity);
}

function parseRemoteDevExactTerminalAttachmentInfo(
  parsed: Record<string, unknown>,
  sessionId: string,
): ExactTerminalHostAttachmentInfo | null {
  if (!parsed.terminal || typeof parsed.terminal !== 'object' || Array.isArray(parsed.terminal)) return null;
  const handle = parseTerminalHostHandle(parsed.handle);
  if (!handle || !terminalMetadataMatchesHostHandle(parsed.terminal as NonNullable<Metadata['terminal']>, handle)) return null;
  return parseExactTerminalHostAttachmentInfo(parsed, sessionId, handle);
}

function remoteDevTerminalAttachmentPaths(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>): string[] {
  const encodedPath = sessionFilePath(params.happyHomeDir, params.sessionId);
  const paths = [encodedPath];
  if (!params.sessionId.includes('/') && !params.sessionId.includes('\\')) {
    const legacyPath = legacySessionFilePath(params.happyHomeDir, params.sessionId);
    if (legacyPath !== encodedPath) paths.push(legacyPath);
  }
  return paths;
}

type StoredTerminalHostAttachment =
  | Exclude<TerminalHostAttachmentReadState, { status: 'present' }>
  | Readonly<{ status: 'present'; info: TerminalHostAttachmentInfo; path: string; record: Record<string, unknown> }>;

async function readRemoteDevBoundTerminalAttachmentState(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>, paths = remoteDevTerminalAttachmentPaths(params)): Promise<StoredTerminalHostAttachment> {
  for (const path of paths) {
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      return { status: 'unreadable', reason: 'io_error' };
    }
    try {
      const record = JSON.parse(raw) as Record<string, unknown>;
      if (!isExactAttachmentVersion(record.version)) return { status: 'absent' };
      const info = parseRemoteDevExactTerminalAttachmentInfo(record, params.sessionId);
      return info
        ? { status: 'present', info, path, record }
        : { status: 'unreadable', reason: 'invalid' };
    } catch {
      return { status: 'unreadable', reason: 'invalid' };
    }
  }
  return { status: 'absent' };
}

export async function writeTerminalHostAttachmentInfo(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  handle: TerminalHostHandle;
  lifecycle?: 'owned' | 'borrowed';
  nativeClientProcess?: BorrowedTerminalProcessIdentity;
}>): Promise<ExactTerminalHostAttachmentInfo> {
  const handle = parseTerminalHostHandle(params.handle);
  if (!handle) throw new Error('Invalid terminal host handle');
  const nativeClientProcess = params.nativeClientProcess === undefined ? undefined : parseNativeClientProcess(params.nativeClientProcess);
  if (params.nativeClientProcess !== undefined && (params.lifecycle !== 'borrowed' || !nativeClientProcess)) {
    throw new Error('Invalid borrowed terminal client custody');
  }
  const attachmentId = handle.attachmentId ?? createTerminalAttachmentId();
  const boundHandle = { ...handle, attachmentId };
  const dir = sessionsDir(params.happyHomeDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  const info: ExactTerminalHostAttachmentInfo = params.lifecycle === 'borrowed'
    ? {
        version: 3,
        lifecycle: 'borrowed',
        ...(nativeClientProcess ? { nativeClientProcess } : {}),
        attachmentId,
        sessionId: params.sessionId,
        handle: boundHandle,
        updatedAt: Date.now(),
      }
    : {
        version: 2,
        attachmentId,
        sessionId: params.sessionId,
        handle: boundHandle,
        updatedAt: Date.now(),
      };
  await withTerminalHostDescriptorLock(params, async () => {
    const current = await readStoredTerminalHostAttachment(params);
    if (current.status === 'present' && await hasRetainedDescendants(current.info)) {
      throw new Error('terminal_native_client_retirement_in_progress');
    }
    await writeJsonAtomic(terminalHostFilePath(params.happyHomeDir, params.sessionId), info);
  });
  return info;
}

export async function readTerminalHostAttachmentState(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>): Promise<TerminalHostAttachmentReadState> {
  const state = await readStoredTerminalHostAttachment(params);
  return state.status === 'present' ? { status: 'present', info: state.info } : state;
}

async function readStoredTerminalHostAttachment(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>): Promise<StoredTerminalHostAttachment> {
  const path = terminalHostFilePath(params.happyHomeDir, params.sessionId);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? await readRemoteDevBoundTerminalAttachmentState(params)
      : { status: 'unreadable', reason: 'io_error' };
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const handle = parseTerminalHostHandle(parsed.handle);
    if (parsed.sessionId !== params.sessionId || !handle) {
      return { status: 'unreadable', reason: 'invalid' };
    }
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) {
      return { status: 'unreadable', reason: 'invalid' };
    }
    if (parsed.version !== 1) {
      const info = parseExactTerminalHostAttachmentInfo(parsed, params.sessionId, handle);
      return info ? { status: 'present', info, path, record: parsed } : { status: 'unreadable', reason: 'invalid' };
    }
    return { status: 'present', path, record: parsed, info: {
        version: 1,
        sessionId: params.sessionId,
        handle,
        updatedAt: parsed.updatedAt,
      } };
  } catch {
    return { status: 'unreadable', reason: 'invalid' };
  }
}

/** Use the lock and file of the exact native custody record, including released 0.2 attachments. */
export async function withBorrowedTerminalClientCustody(input: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  attachmentId: TerminalAttachmentId;
  identity: BorrowedTerminalProcessIdentity;
}>, effect: (custody: Readonly<{
  retainedDescendants: readonly BorrowedTerminalClientDescendant[];
  retainDescendants: (descendants: readonly BorrowedTerminalClientDescendant[]) => Promise<void>;
}>) => Promise<void>): Promise<'absent' | 'settled'> {
  const settle = async (stored: StoredTerminalHostAttachment) => {
    if (stored.status === 'absent') return 'absent' as const;
    if (stored.status !== 'present' || stored.info.version !== 3 || stored.info.attachmentId !== input.attachmentId
      || stored.info.nativeClientProcess?.pid !== input.identity.pid
      || stored.info.nativeClientProcess.processInstanceFingerprint !== input.identity.processInstanceFingerprint) {
      throw new Error('terminal_native_client_custody_changed');
    }
    let retained = stored.info.nativeClientDescendants ?? [];
    await effect({
      retainedDescendants: retained,
      retainDescendants: async descendants => {
        if (JSON.stringify(descendants) === JSON.stringify(retained)) return;
        await writeJsonAtomic(stored.path, {
          ...stored.record, version: 4, nativeClientDescendants: descendants,
        });
        retained = descendants;
      },
    });
    return 'settled' as const;
  };
  return await withTerminalHostDescriptorLock(input, async () => {
    const stored = await readStoredTerminalHostAttachment(input);
    if (stored.status === 'present' && stored.path !== terminalHostFilePath(input.happyHomeDir, input.sessionId)) {
      return await withTerminalAttachmentMetadataLock(stored.path, async () => settle(
        await readRemoteDevBoundTerminalAttachmentState(input, [stored.path]),
      ));
    }
    return await settle(stored);
  });
}

export async function readTerminalHostAttachmentInfo(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>): Promise<TerminalHostAttachmentInfo | null> {
  const state = await readTerminalHostAttachmentState(params);
  return state.status === 'present' ? state.info : null;
}

/** The final descriptor rename publishes membership to every process using this Home.
 * Subscribe before the retained census so a runner can attach during daemon recovery.
 */
export function observePublishedTerminalHostAttachments(params: Readonly<{
  happyHomeDir: string;
  signal: AbortSignal;
  onUnavailable?: (error: unknown) => void;
}>): (sessionId: string) => Promise<TerminalHostAttachmentInfo | null> {
  const { happyHomeDir, signal } = params;
  const directory = sessionsDir(happyHomeDir);
  let members = new Map<string, string>();
  let watcher: FSWatcher | undefined;
  let unavailable = false;

  const onError = (error: unknown) => {
    watcher?.close();
    unavailable = true;
    if (!signal.aborted) params.onUnavailable?.(error);
  };
  const observeFile = async (target: Map<string, string>, filename: string) => {
    const path = join(directory, filename);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      target.delete(path);
      return;
    }
    let record: { sessionId?: unknown; version?: unknown } | null;
    try { record = JSON.parse(raw); } catch { record = null; }
    const sessionId = record?.sessionId;
    if (typeof sessionId === 'string' && isExactAttachmentVersion(record?.version)
      && (path === terminalHostFilePath(happyHomeDir, sessionId)
        || remoteDevTerminalAttachmentPaths({ happyHomeDir, sessionId }).includes(path))) {
      // Membership carries no host custody. Liveness still uses the exact reader.
      target.set(path, sessionId);
    } else {
      target.delete(path);
    }
  };
  const reconcile = async () => {
    const snapshot = new Map<string, string>();
    const entries = await readdir(directory, { withFileTypes: true });
    if (signal.aborted) return;
    const jsonEntries = entries.filter(
      (entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.json'),
    );
    await Promise.all(jsonEntries.map(async (entry) => {
      if (signal.aborted) return;
      await observeFile(snapshot, entry.name);
    }));
    if (signal.aborted) return;
    members = snapshot;
  };
  let pending = (async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (signal.aborted) return;
    watcher = watch(directory, { persistent: false, signal }, (_event, filename) => {
      if (filename !== null && !filename.endsWith('.json')) return;
      pending = pending.then(async () => {
        if (unavailable || signal.aborted) return;
        if (filename === null) await reconcile();
        else await observeFile(members, filename);
      }).catch(onError);
    });
    watcher.on('error', onError);
    await reconcile();
  })().catch(onError);

  return async (sessionId) => {
    await pending;
    if (signal.aborted) return null;
    const location = { happyHomeDir, sessionId };
    if (!unavailable && members.get(terminalHostFilePath(happyHomeDir, sessionId)) !== sessionId
      && !remoteDevTerminalAttachmentPaths(location).some(path => members.get(path) === sessionId)) return null;
    return await readTerminalHostAttachmentInfo(location);
  };
}

async function removeRemoteDevBoundTerminalAttachmentInfo(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  expectedHandle?: TerminalHostHandle;
  expectedAttachmentId?: TerminalAttachmentId | string;
}>): Promise<boolean> {
  for (const path of remoteDevTerminalAttachmentPaths(params)) {
    const removed = await withTerminalAttachmentMetadataLock(path, async () => {
      let raw: string;
      try {
        raw = await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
        throw error;
      }
      const current = parseRemoteDevExactTerminalAttachmentInfo(JSON.parse(raw) as Record<string, unknown>, params.sessionId);
      if (!current) return false;
      const expectedAttachmentId = params.expectedAttachmentId ?? params.expectedHandle?.attachmentId;
      if (!expectedAttachmentId || current.attachmentId !== expectedAttachmentId) return false;
      if (params.expectedHandle && !terminalHostHandlesEqual(current.handle, params.expectedHandle)) return false;
      await unlink(path);
      return true;
    });
    if (removed) return true;
  }
  return false;
}

export async function removeTerminalHostAttachmentInfo(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  expectedHandle?: TerminalHostHandle;
  expectedAttachmentId?: TerminalAttachmentId | string;
}>): Promise<boolean> {
  return await withTerminalHostDescriptorLock(params, async () => {
    const current = await readTerminalHostAttachmentInfo(params);
    if (!current) return false;
    const expectedHandle = params.expectedHandle ? parseTerminalHostHandle(params.expectedHandle) : null;
    if (current.version === 2 || current.version === 3) {
      const expectedAttachmentId = params.expectedAttachmentId ?? expectedHandle?.attachmentId;
      if (!expectedAttachmentId || current.attachmentId !== expectedAttachmentId) return false;
    } else if (!expectedHandle || !terminalHostHandlesEqual(current.handle, expectedHandle)) {
      return false;
    }
    try {
      await unlink(terminalHostFilePath(params.happyHomeDir, params.sessionId));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return await removeRemoteDevBoundTerminalAttachmentInfo({
          ...params,
          expectedHandle: expectedHandle ?? undefined,
        });
      }
      throw error;
    }
  });
}

function parseTerminalAttachmentInfo(
  raw: string,
  sessionId: string,
): TerminalAttachmentInfo | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if ((parsed.version !== 1 && !isExactAttachmentVersion(parsed.version)) || parsed.sessionId !== sessionId) return null;
    if (!parsed.terminal || typeof parsed.terminal !== 'object') return null;
    const terminal = parsed.terminal as NonNullable<Metadata['terminal']>;
    if (!isTerminalMode(terminal.mode)) return null;
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    if (parsed.version !== 1 && !parseRemoteDevExactTerminalAttachmentInfo(parsed, sessionId)) return null;
    return {
      version: 1,
      sessionId,
      terminal,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

function terminalAttachmentSnapshotsEqual(
  current: TerminalAttachmentInfo,
  expected: TerminalAttachmentInfo,
): boolean {
  return JSON.stringify(current) === JSON.stringify(expected);
}

async function removeTerminalAttachmentInfoPath(params: Readonly<{
  path: string;
  sessionId: string;
  expected: TerminalAttachmentInfo;
}>): Promise<boolean> {
  return await withTerminalAttachmentMetadataLock(params.path, async () => {
    let raw: string;
    try {
      raw = await readFile(params.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      throw error;
    }
    const current = parseTerminalAttachmentInfo(raw, params.sessionId);
    if (!current || !terminalAttachmentSnapshotsEqual(current, params.expected)) return false;
    try {
      await unlink(params.path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      throw error;
    }
  });
}

export async function removeTerminalAttachmentInfo(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  expected: TerminalAttachmentInfo;
}>): Promise<boolean> {
  const encodedPath = sessionFilePath(params.happyHomeDir, params.sessionId);
  if (await removeTerminalAttachmentInfoPath({
    path: encodedPath,
    sessionId: params.sessionId,
    expected: params.expected,
  })) {
    return true;
  }
  if (params.sessionId.includes('/') || params.sessionId.includes('\\')) return false;
  const legacyPath = legacySessionFilePath(params.happyHomeDir, params.sessionId);
  if (legacyPath === encodedPath) return false;
  return await removeTerminalAttachmentInfoPath({
    path: legacyPath,
    sessionId: params.sessionId,
    expected: params.expected,
  });
}

export async function disposeTerminalAttachmentInfoForSession(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>): Promise<void> {
  // Exact host descriptors are attachment state. Only terminal-host disposition may retire them.
  const encodedPath = sessionFilePath(params.happyHomeDir, params.sessionId);
  const paths = [encodedPath];
  if (!params.sessionId.includes('/') && !params.sessionId.includes('\\')) {
    const legacyPath = legacySessionFilePath(params.happyHomeDir, params.sessionId);
    if (legacyPath !== encodedPath) paths.push(legacyPath);
  }
  await Promise.all(paths.map(async (path) => {
    await withTerminalAttachmentMetadataLock(path, async () => {
      let raw: string;
      try {
        raw = await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
        throw error;
      }
      // Remote Dev stored exact v2/v3 host descriptors at the display-metadata
      // path. Preserve supported predecessors until terminal-host disposition
      // proves and retires the exact host.
      if (parseRemoteDevExactTerminalAttachmentInfo(JSON.parse(raw) as Record<string, unknown>, params.sessionId)) return;
      await unlink(path);
    });
  }));
}

export async function readTerminalAttachmentInfo(params: {
  happyHomeDir: string;
  sessionId: string;
}): Promise<TerminalAttachmentInfo | null> {
  try {
    const encodedPath = sessionFilePath(params.happyHomeDir, params.sessionId);
    let raw: string;
    try {
      raw = await readFile(encodedPath, 'utf8');
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err?.code !== 'ENOENT') throw e;
      // Only allow legacy fallback for filename-safe session ids. The legacy filename
      // used the raw sessionId, so path separators would allow traversal outside the
      // intended sessions directory.
      if (params.sessionId.includes('/') || params.sessionId.includes('\\')) throw e;
      const legacyPath = legacySessionFilePath(params.happyHomeDir, params.sessionId);
      if (legacyPath === encodedPath) throw e;
      raw = await readFile(legacyPath, 'utf8');
    }
    return parseTerminalAttachmentInfo(raw, params.sessionId);
  } catch {
    return null;
  }
}
