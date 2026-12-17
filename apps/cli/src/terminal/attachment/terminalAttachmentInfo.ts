import { chmod, mkdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readManagedCliLauncherSelection, withFirstPartyActivationLock } from '@happier-dev/cli-common/firstPartyRuntime';

import { buildTerminalHostHandleFromAttachmentMetadata } from '@/agent/runtime/terminal/attachmentMetadata';
import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import type { TerminalAttachmentId, TerminalHostHandle } from '@/integrations/terminalHost/_types';
import { isTerminalHostKind } from '@/integrations/terminalHost/registry';
import { isTerminalMode } from '@/terminal/runtime/terminalConfig';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import type { OwnedTerminalProcessIdentity } from '@/terminal/runtime/ownedTerminalProcess';
import type { RetainedProcessDescendant } from '../../../scripts/process_tree.cjs';

const TERMINAL_ATTACHMENT_LOCK_TIMEOUT_MS = 5_000;
const TERMINAL_ATTACHMENT_LOCK_STALE_AFTER_MS = 30_000;

export type LegacyTerminalAttachmentInfo = {
  version: 1;
  sessionId: string;
  terminal: NonNullable<Metadata['terminal']>;
  updatedAt: number;
};

export type BoundTerminalAttachmentInfo = {
  version: 2;
  attachmentId: TerminalAttachmentId;
  sessionId: string;
  handle: TerminalHostHandle & Readonly<{ attachmentId: TerminalAttachmentId }>;
  terminal: NonNullable<Metadata['terminal']>;
  updatedAt: number;
};

/**
 * Exact identity for a terminal that existed before Happier launched the provider.
 * Version 3 is intentionally distinct from the owned v2 shape: an older Happier
 * binary must reject it rather than treating the user's terminal as disposable.
 */
export type BorrowedTerminalAttachmentInfo = {
  version: 3;
  lifecycle: 'borrowed';
  /** Optional native client only; never ownership of the surrounding shell pane. */
  nativeClientProcess?: OwnedTerminalProcessIdentity;
  /** Exact descendants admitted during native cleanup, including reparented survivors. */
  nativeClientDescendants?: readonly RetainedProcessDescendant[];
  attachmentId: TerminalAttachmentId;
  sessionId: string;
  handle: TerminalHostHandle & Readonly<{ attachmentId: TerminalAttachmentId }>;
  terminal: NonNullable<Metadata['terminal']>;
  updatedAt: number;
};

export type ExactTerminalAttachmentInfo = BoundTerminalAttachmentInfo | BorrowedTerminalAttachmentInfo;

export type TerminalAttachmentInfo = LegacyTerminalAttachmentInfo | ExactTerminalAttachmentInfo;

export function matchesLegacyTerminalAttachmentSnapshot(
  current: LegacyTerminalAttachmentInfo,
  expected: LegacyTerminalAttachmentInfo,
): boolean {
  return JSON.stringify(current) === JSON.stringify(expected);
}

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

function legacySessionFilePath(happyHomeDir: string, sessionId: string): string {
  return join(sessionsDir(happyHomeDir), `${sessionId}.json`);
}

async function withTerminalAttachmentLock<TResult>(path: string, effect: () => Promise<TResult>): Promise<TResult> {
  return await withJsonOwnerFileLock({
    lockPath: `${path}.lock`,
    timeoutMs: TERMINAL_ATTACHMENT_LOCK_TIMEOUT_MS,
    staleAfterMs: TERMINAL_ATTACHMENT_LOCK_STALE_AFTER_MS,
    errorCode: 'terminal_attachment_lock_unavailable',
  }, effect);
}

function normalizeOptionalString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function terminalMetadataMatchesHostHandle(
  terminal: NonNullable<Metadata['terminal']>,
  handle: TerminalHostHandle,
): boolean {
  if (
    handle.attachMetadata.attachStrategy !== 'terminal_host'
    || (handle.attachMetadata.topology !== 'shared' && handle.attachMetadata.topology !== 'exclusive')
  ) {
    return false;
  }
  const sessionName = handle.sessionName.trim();
  const paneId = normalizeOptionalString(handle.paneId);
  const socketDir = normalizeOptionalString(handle.socketDir);
  if (!sessionName) return false;

  if (handle.kind === 'tmux') {
    if (terminal.mode !== 'tmux') return false;
    const expectedTarget = paneId ? `${sessionName}:${paneId}` : sessionName;
    const persistedRoot = normalizeOptionalString(terminal.tmux?.tmpDir);
    return normalizeOptionalString(terminal.tmux?.target) === expectedTarget
      && persistedRoot === socketDir;
  }
  if (handle.kind === 'zellij') {
    if (terminal.mode !== 'zellij') return false;
    return normalizeOptionalString(terminal.zellij?.sessionName) === sessionName
      && normalizeOptionalString(terminal.zellij?.paneId) === paneId
      && normalizeOptionalString(terminal.zellij?.socketDirV1) === socketDir;
  }
  if (handle.kind === 'herdr') {
    if (terminal.mode !== 'herdr') return false;
    return normalizeOptionalString(terminal.herdr?.sessionName) === sessionName
      && normalizeOptionalString(terminal.herdr?.socketPath) === normalizeOptionalString(handle.socketPath)
      && normalizeOptionalString(terminal.herdr?.terminalId) === normalizeOptionalString(handle.terminalId);
  }
  if (handle.kind === 'agent_manager' || handle.kind === 'herdr_core') {
    const recorded = buildTerminalHostHandleFromAttachmentMetadata(terminal);
    return recorded?.kind === handle.kind
      && recorded.sessionName === sessionName
      && recorded.socketPath === normalizeOptionalString(handle.socketPath)
      && recorded.terminalId === normalizeOptionalString(handle.terminalId)
      && normalizeOptionalString(recorded.paneId) === paneId;
  }
  return handle.kind === 'windows_console' && terminal.mode === 'windows_console';
}

/** Match hosting identity, not transient presentation or serviceability fields. */
export function terminalAttachmentMatchesTerminal(
  attachment: TerminalAttachmentInfo,
  terminal: NonNullable<Metadata['terminal']>,
  expectedAttachmentId?: string,
): boolean {
  if (attachment.version !== 1) {
    const terminalId = normalizeOptionalString(terminal.controlServiceabilityV1?.attachmentId);
    const expectedId = normalizeOptionalString(expectedAttachmentId);
    // PTY consoles have no host coordinates in metadata. Only the existing
    // reported/published attachment identity can prove their exact binding.
    return (attachment.handle.kind !== 'windows_console' || Boolean(terminalId || expectedId))
      && (!terminalId || attachment.attachmentId === terminalId)
      && (!expectedId || attachment.attachmentId === expectedId)
      && terminalMetadataMatchesHostHandle(terminal, attachment.handle);
  }
  if (normalizeOptionalString(expectedAttachmentId)) return false;
  // Regular Windows hosting retains its released v1 descriptor. Its accepted
  // runner PID and, for WT, window/tab identity replace a terminal-host handle.
  if (terminal.mode !== 'windows_console' && terminal.mode !== 'windows_terminal') return false;
  if (attachment.terminal.mode !== terminal.mode || !terminal.windows) return false;
  const current = attachment.terminal.windows;
  if (!current || current.host !== terminal.windows.host || current.pid !== terminal.windows.pid) return false;
  return terminal.mode === 'windows_console'
    || (Boolean(normalizeOptionalString(terminal.windows.windowId))
      && normalizeOptionalString(current.windowId) === normalizeOptionalString(terminal.windows.windowId)
      && normalizeOptionalString(current.title) === normalizeOptionalString(terminal.windows.title));
}

function parseTerminalAttachmentInfo(raw: string, sessionId: string): TerminalAttachmentInfo | null {
  const parsed = JSON.parse(raw) as Partial<Omit<BorrowedTerminalAttachmentInfo, 'version'>> & { version?: number } | null;
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.sessionId !== sessionId) return null;
  if (!parsed.terminal || typeof parsed.terminal !== 'object') return null;
  if (!isTerminalMode(parsed.terminal.mode)) return null;
  if (parsed.version === 1) return parsed as LegacyTerminalAttachmentInfo;
  if (parsed.version !== 2 && parsed.version !== 3 && parsed.version !== 4) return null;
  if (parsed.version === 4 && (!Array.isArray(parsed.nativeClientDescendants) || !parsed.nativeClientDescendants.length)) return null;
  // The checkpoint format protects recovery on rollback. Runtime custody is
  // still the same borrowed attachment.
  const candidate = (parsed.version === 4 ? { ...parsed, version: 3 } : parsed) as Partial<ExactTerminalAttachmentInfo>;
  if (candidate.version === 3 && candidate.lifecycle !== 'borrowed') return null;
  if ('nativeClientProcess' in candidate) {
    const process = candidate.version === 3 ? candidate.nativeClientProcess : undefined;
    if (!isNativeProcessIdentity(process)) return null;
  }
  if ('nativeClientDescendants' in candidate) {
    if (candidate.version !== 3 || parsed.version !== 4) return null;
    const { nativeClientProcess, nativeClientDescendants } = candidate;
    if (!nativeClientProcess || !Array.isArray(nativeClientDescendants)
      || !nativeClientDescendants.every(member => isRetainedProcessDescendant(member)
        && (member.pid !== nativeClientProcess.pid
          || member.processInstanceFingerprint !== nativeClientProcess.processInstanceFingerprint))
      || new Set(nativeClientDescendants.map(member => member.pid)).size !== nativeClientDescendants.length) return null;
  }
  if (!candidate.terminal) return null;
  if (typeof candidate.attachmentId !== 'string' || candidate.attachmentId.trim().length === 0) return null;
  if (!candidate.handle || typeof candidate.handle !== 'object') return null;
  if (candidate.handle.attachmentId !== candidate.attachmentId) return null;
  if (!isTerminalHostKind(candidate.handle.kind)) return null;
  if (typeof candidate.handle.sessionName !== 'string' || candidate.handle.sessionName.trim().length === 0) return null;
  if (!terminalMetadataMatchesHostHandle(candidate.terminal, candidate.handle)) return null;
  return candidate as ExactTerminalAttachmentInfo;
}

function isNativeProcessIdentity(value: unknown): value is OwnedTerminalProcessIdentity {
  if (typeof value !== 'object' || value === null) return false;
  const process = value as Partial<OwnedTerminalProcessIdentity>;
  return typeof process.pid === 'number' && Number.isSafeInteger(process.pid) && process.pid > 1
    && typeof process.processInstanceFingerprint === 'string' && Boolean(process.processInstanceFingerprint.trim());
}

function isRetainedProcessDescendant(value: unknown): value is RetainedProcessDescendant {
  if (!value || typeof value !== 'object') return false;
  const member = value as Partial<RetainedProcessDescendant>;
  if (member.processInstanceFingerprint === null) {
    return typeof member.pid === 'number' && Number.isSafeInteger(member.pid) && member.pid > 1
      && !('ancestryUnverified' in member);
  }
  return isNativeProcessIdentity(member) && (!('ancestryUnverified' in member) || member.ancestryUnverified === true);
}

/** Hold the existing descriptor lock while admitting and settling the exact native process tree. */
export async function withBorrowedTerminalClientCustody(input: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  attachmentId: TerminalAttachmentId;
  identity: OwnedTerminalProcessIdentity;
}>, effect: (custody: Readonly<{
  retainedDescendants: readonly RetainedProcessDescendant[];
  retainDescendants: (descendants: readonly RetainedProcessDescendant[]) => Promise<boolean>;
}>) => Promise<void>): Promise<'absent' | 'settled'> {
  const { sessionId, attachmentId, identity } = input;
  const path = sessionFilePath(input.happyHomeDir, sessionId);
  return await withTerminalAttachmentLock(path, async () => {
    const state = await readAttachmentFileState(path, sessionId);
    if (state.status === 'absent') return 'absent';
    if (state.status !== 'present' || state.info.version !== 3 || state.info.attachmentId !== attachmentId
      || state.info.nativeClientProcess?.pid !== identity.pid
      || state.info.nativeClientProcess.processInstanceFingerprint !== identity.processInstanceFingerprint) {
      throw new Error('terminal_native_client_custody_changed');
    }
    let current = state.info;
    await effect({
      retainedDescendants: current.nativeClientDescendants ?? [],
      retainDescendants: async descendants => {
        if (JSON.stringify(descendants) === JSON.stringify(current.nativeClientDescendants ?? [])) return false;
        const next = { ...current, nativeClientDescendants: descendants, version: 4 };
        if (current.nativeClientDescendants) {
          await writeJsonAtomic(path, next);
        } else {
          // An incumbent updater can restore a v3 reader after starting this binary.
          // Serialize the format change with commit/restore, and refuse a candidate
          // still running after its managed installation has selected another version.
          await withFirstPartyActivationLock({ happyHomeDir: input.happyHomeDir, operation: async () => {
            const selection = readManagedCliLauncherSelection({
              homeDir: input.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing, execPath: process.execPath,
            });
            if (selection && selection.currentVersionId !== configuration.currentCliVersion) {
              throw new Error('cli_activation_not_selected');
            }
            await writeJsonAtomic(path, next);
          } });
        }
        current = { ...current, nativeClientDescendants: descendants };
        return true;
      },
    });
    return 'settled';
  });
}

function terminalMatchesExpected(
  terminal: NonNullable<Metadata['terminal']>,
  expectedTerminal: NonNullable<Metadata['terminal']> | undefined,
): boolean {
  if (!expectedTerminal) return true;
  return JSON.stringify(terminal) === JSON.stringify(expectedTerminal);
}

async function removeTerminalAttachmentInfoPath(params: {
  path: string;
  sessionId: string;
  expectedAttachmentId?: TerminalAttachmentId | string | undefined;
  expectedLegacyAttachment?: LegacyTerminalAttachmentInfo | undefined;
  expectedTerminal?: NonNullable<Metadata['terminal']> | undefined;
}): Promise<boolean> {
  try {
    return await withTerminalAttachmentLock(params.path, async () => {
      const raw = await readFile(params.path, 'utf8');
      const parsed = parseTerminalAttachmentInfo(raw, params.sessionId);
      if (!parsed || !terminalMatchesExpected(parsed.terminal, params.expectedTerminal)) return false;
      if (params.expectedAttachmentId) {
        if (parsed.version === 1 || parsed.attachmentId !== params.expectedAttachmentId) return false;
      } else if (params.expectedLegacyAttachment) {
        if (
          parsed.version !== 1
          || !matchesLegacyTerminalAttachmentSnapshot(parsed, params.expectedLegacyAttachment)
        ) {
          return false;
        }
      } else {
        return false;
      }
      await unlink(params.path);
      return true;
    });
  } catch {
    return false;
  }
}

export async function writeTerminalAttachmentInfo(params: {
  happyHomeDir: string;
  sessionId: string;
  attachmentId?: TerminalAttachmentId | string | undefined;
  handle?: TerminalHostHandle | undefined;
  lifecycle?: 'owned' | 'borrowed' | undefined;
  nativeClientProcess?: OwnedTerminalProcessIdentity;
  terminal: NonNullable<Metadata['terminal']>;
}): Promise<TerminalAttachmentInfo> {
  const dir = sessionsDir(params.happyHomeDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // Best-effort: mkdir does not update permissions for existing dirs.
  await chmod(dir, 0o700).catch(() => {});

  const attachmentId = typeof params.attachmentId === 'string' && params.attachmentId.trim().length > 0
    ? params.attachmentId as TerminalAttachmentId
    : null;
  if (attachmentId && params.handle && !terminalMetadataMatchesHostHandle(params.terminal, params.handle)) {
    throw new Error('Terminal attachment root does not match its bound host handle');
  }
  const info: TerminalAttachmentInfo = attachmentId && params.handle
    ? params.lifecycle === 'borrowed'
      ? {
        version: 3,
        lifecycle: 'borrowed',
        ...(params.nativeClientProcess ? { nativeClientProcess: params.nativeClientProcess } : {}),
        attachmentId,
        sessionId: params.sessionId,
        handle: { ...params.handle, attachmentId },
        terminal: params.terminal,
        updatedAt: Date.now(),
      }
      : {
        version: 2,
        attachmentId,
        sessionId: params.sessionId,
        handle: { ...params.handle, attachmentId },
        terminal: params.terminal,
        updatedAt: Date.now(),
      }
    : {
        version: 1,
        sessionId: params.sessionId,
        terminal: params.terminal,
        updatedAt: Date.now(),
      };

  const path = sessionFilePath(params.happyHomeDir, params.sessionId);
  const committed = await withTerminalAttachmentLock(path, async () => {
    const current = await readAttachmentFileState(path, params.sessionId);
    if (info.version === 1 && current.status === 'present' && current.info.version !== 1) {
      return current.info;
    }
    if (current.status === 'unreadable') {
      throw new Error('terminal_attachment_descriptor_unreadable');
    }
    if (current.status === 'present' && current.info.version === 3 && current.info.nativeClientDescendants?.length) {
      throw new Error('terminal_native_client_retirement_in_progress');
    }
    await writeJsonAtomic(path, info);
    return info;
  });
  await chmod(path, 0o600).catch(() => {});
  return committed;
}

export async function removeTerminalAttachmentInfo(params: {
  happyHomeDir: string;
  sessionId: string;
  expectedAttachmentId?: TerminalAttachmentId | string | undefined;
  expectedLegacyAttachment?: LegacyTerminalAttachmentInfo | undefined;
  expectedTerminal?: NonNullable<Metadata['terminal']> | undefined;
}): Promise<boolean> {
  const encodedPath = sessionFilePath(params.happyHomeDir, params.sessionId);
  if (await removeTerminalAttachmentInfoPath({
    path: encodedPath,
    sessionId: params.sessionId,
    expectedAttachmentId: params.expectedAttachmentId,
    expectedLegacyAttachment: params.expectedLegacyAttachment,
    expectedTerminal: params.expectedTerminal,
  })) {
    return true;
  }
  if (params.sessionId.includes('/') || params.sessionId.includes('\\')) return false;
  const legacyPath = legacySessionFilePath(params.happyHomeDir, params.sessionId);
  if (legacyPath === encodedPath) return false;
  return removeTerminalAttachmentInfoPath({
    path: legacyPath,
    sessionId: params.sessionId,
    expectedAttachmentId: params.expectedAttachmentId,
    expectedLegacyAttachment: params.expectedLegacyAttachment,
    expectedTerminal: params.expectedTerminal,
  });
}

export async function readTerminalAttachmentInfo(params: {
  happyHomeDir: string;
  sessionId: string;
}): Promise<TerminalAttachmentInfo | null> {
  const state = await readTerminalAttachmentState(params);
  return state.status === 'present' ? state.info : null;
}

export type TerminalAttachmentReadState =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'present'; info: TerminalAttachmentInfo }>
  | Readonly<{ status: 'unreadable'; reason: 'invalid' | 'io_error' }>;

async function readAttachmentFileState(path: string, sessionId: string): Promise<TerminalAttachmentReadState> {
  try {
    const raw = await readFile(path, 'utf8');
    try {
      const info = parseTerminalAttachmentInfo(raw, sessionId);
      return info ? { status: 'present', info } : { status: 'unreadable', reason: 'invalid' };
    } catch {
      return { status: 'unreadable', reason: 'invalid' };
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? { status: 'absent' }
      : { status: 'unreadable', reason: 'io_error' };
  }
}

export async function readTerminalAttachmentState(params: {
  happyHomeDir: string;
  sessionId: string;
}): Promise<TerminalAttachmentReadState> {
  const encodedPath = sessionFilePath(params.happyHomeDir, params.sessionId);
  const encoded = await readAttachmentFileState(encodedPath, params.sessionId);
  if (encoded.status !== 'absent') return encoded;

  // Only allow legacy fallback for filename-safe session ids. The legacy filename
  // used the raw sessionId, so path separators would allow traversal outside the
  // intended sessions directory.
  if (params.sessionId.includes('/') || params.sessionId.includes('\\')) return encoded;
  const legacyPath = legacySessionFilePath(params.happyHomeDir, params.sessionId);
  return legacyPath === encodedPath
    ? encoded
    : await readAttachmentFileState(legacyPath, params.sessionId);
}
