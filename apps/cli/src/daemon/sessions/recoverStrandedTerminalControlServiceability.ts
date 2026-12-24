import { isPidAliveBySignal, readProcessRunState } from '@/daemon/processRunState';
import type { Metadata } from '@/api/types';
import { buildTerminalHostHandleFromAttachmentMetadata } from '@/agent/runtime/terminal/attachmentMetadata';
import { parseAdoptedSessionName } from '@/integrations/herdrCore/sessionIdentity';
import { evaluateTerminalHostLivenessForRecovery } from '@/integrations/terminalHost/livenessPolicy';
import type { Credentials } from '@/persistence';
import type { TerminalHostRegistry } from '@/integrations/terminalHost/registry';
import { resolveZellijSocketDir } from '@/integrations/zellij/socketDir';
import { tryDecryptSessionMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { SessionTerminalMetadataSchema } from '@happier-dev/protocol';
import { readSessionRunnerLockStatus } from '@/daemon/sessionRunnerLock';
import { terminalAttachmentMatchesTerminal, type BorrowedTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { classifySessionRunnerLockPresence } from './isSessionRunnerActive';
import { incompleteStopSession, type StopSessionResult } from './stopSessionContract';

export type StrandedTerminalAttachment = Readonly<{ version: 2; attachmentId: string }> | BorrowedTerminalAttachmentInfo;

function readHostPid(metadata: Readonly<{ hostPid?: unknown }>): number | null {
  const pid = metadata.hostPid;
  return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/**
 * The recorded hostPid is the last runner to write metadata. A resumed runner claims the session runner
 * lock before it connects or rewrites hostPid, so a dead hostPid proves nothing while that lock names a
 * live replacement: both must show the runner gone.
 */
async function proveRunnerAbsent(params: Readonly<{
  metadata: Readonly<{ hostPid?: unknown }>;
  readLockPresence: () => ReturnType<typeof classifySessionRunnerLockPresence>;
}>): Promise<'absent' | 'present' | 'unproven' | 'missing_host_pid'> {
  const pid = readHostPid(params.metadata);
  if (pid === null) return 'missing_host_pid';
  if (isPidAliveBySignal(pid)) {
    const state = await readProcessRunState(pid);
    if (state !== 'dead' && state !== 'zombie') return 'present';
  }
  // Stop does not claim the lock, so a suspended holder is a live replacement that SIGCONT revives.
  const lockPresence = await params.readLockPresence();
  if (lockPresence === 'unknown') return 'unproven';
  return lockPresence === 'absent' ? 'absent' : 'present';
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

type LocalSessionIdentity = Readonly<{
  credentials: Credentials;
  currentMachineId: string;
  sessionId: string;
  fetchSession?: (input: Readonly<{ token: string; sessionId: string }>) => Promise<RawSessionRecord | null>;
}>;

async function readLocalSessionMetadata(params: LocalSessionIdentity): Promise<Record<string, unknown> | null> {
  const currentMachineId = params.currentMachineId.trim();
  if (!currentMachineId) return null;
  const fetchSession = params.fetchSession ?? fetchSessionByIdCompat;
  const rawSession = await fetchSession({ token: params.credentials.token, sessionId: params.sessionId });
  if (!rawSession) return null;
  const metadata = tryDecryptSessionMetadata({ credentials: params.credentials, rawSession });
  return metadata && readNonEmptyString(metadata.machineId) === currentMachineId ? metadata : null;
}

export async function recoverStrandedTerminalControlServiceability(params: LocalSessionIdentity & Readonly<{
  happyHomeDir: string;
  expectedAttachment?: StrandedTerminalAttachment;
  loadTerminalHostAdapters: () => Promise<TerminalHostRegistry>;
  retireExactTerminalControlServiceability: (input: Readonly<{
    sessionId: string;
    attachmentId: string;
    terminalMode: NonNullable<Metadata['terminal']>['mode'];
  }>) => Promise<'retired' | 'superseded'>;
}>): Promise<StopSessionResult | null> {
  const metadata = await readLocalSessionMetadata(params);
  if (!metadata) return null;
  const readLockPresence = () => classifySessionRunnerLockPresence({
    sessionId: params.sessionId,
    readSessionRunnerLockStatus: ({ sessionId }) =>
      readSessionRunnerLockStatus({ sessionId, happyHomeDir: params.happyHomeDir }),
  });

  const parsedTerminal = SessionTerminalMetadataSchema.safeParse(metadata.terminal);
  // createSessionMetadata omits terminal when no terminal runtime was requested.
  if (metadata.terminal === undefined || (parsedTerminal.success && parsedTerminal.data.mode === 'plain')) {
    if (params.expectedAttachment) return incompleteStopSession('attachment_mismatch');
    // Only the owning machine can prove this runner absent. The RPC server captures
    // publisher authority before Stop and fences the inactive transition after this proof.
    const runner = await proveRunnerAbsent({ metadata, readLockPresence });
    if (runner === 'unproven' || runner === 'missing_host_pid') return incompleteStopSession('missing_topology_proof');
    return runner === 'absent' ? { status: 'stopped' } : incompleteStopSession('tracked_runner_absent');
  }
  if (!parsedTerminal.success) return null;
  const terminal = parsedTerminal.data;
  const serviceability = terminal.controlServiceabilityV1;
  const expectedAttachment = params.expectedAttachment;
  const attachmentId = readNonEmptyString(serviceability?.attachmentId);
  if (expectedAttachment?.version === 3) {
    if (!terminalAttachmentMatchesTerminal(expectedAttachment, terminal)
      || (serviceability && attachmentId !== expectedAttachment.attachmentId)) {
      return incompleteStopSession('attachment_mismatch');
    }
    // A private Herdr Core PTY can persist its exact native custody before its control is published.
    const { handle, nativeClientProcess } = expectedAttachment;
    if (!serviceability && (handle.kind !== 'herdr_core' || !nativeClientProcess
      || !parseAdoptedSessionName(handle.sessionName))) return incompleteStopSession('missing_topology_proof');
  } else {
    if (serviceability?.v !== 1 || !attachmentId) return null;
    if (expectedAttachment && attachmentId !== expectedAttachment.attachmentId) {
      return incompleteStopSession('attachment_mismatch');
    }
  }
  const borrowed = expectedAttachment?.version === 3 ? expectedAttachment : undefined;
  if (borrowed || (!expectedAttachment && serviceability?.retired === true)) {
    // A borrowed pane can stay alive independently of its runner. Stop uses this proof
    // to finish release of any retained borrowed descriptor through the disposition owner.
    const runner = await proveRunnerAbsent({ metadata, readLockPresence });
    if (runner === 'absent') return { status: 'stopped' };
    if (runner === 'unproven' || (borrowed?.nativeClientProcess && runner === 'missing_host_pid')) {
      return incompleteStopSession('missing_topology_proof');
    }
    if (!borrowed || borrowed.nativeClientProcess) {
      // The daemon may treat not_found as a retry of an earlier successful Stop.
      return runner === 'present' ? incompleteStopSession('tracked_runner_absent') : null;
    }
    // Older borrowed descriptors have no native process custody. An ended exact pane
    // remains evidence for them, provided no runner has since claimed the session lock.
  }

  if (!terminal.mode || !serviceability || !attachmentId || (!borrowed
    && serviceability.state !== 'servable' && serviceability.state !== 'recoverable_unservable')) return null;
  const reconstructedHandle = borrowed?.handle ?? buildTerminalHostHandleFromAttachmentMetadata(terminal);
  if (!reconstructedHandle) return incompleteStopSession('missing_topology_proof');
  const handle = reconstructedHandle.kind === 'zellij' && !reconstructedHandle.socketDir
    ? { ...reconstructedHandle, socketDir: resolveZellijSocketDir(params.happyHomeDir) }
    : reconstructedHandle;

  const adapters = await params.loadTerminalHostAdapters().catch(() => null);
  const adapter = adapters?.[handle.kind] ?? null;
  if (!adapter) return incompleteStopSession('terminal_host_adapter_unavailable');

  const probe = await evaluateTerminalHostLivenessForRecovery(adapter, handle);
  if (probe.status === 'alive') return incompleteStopSession('tracked_runner_absent');
  if (probe.status === 'inconclusive') return incompleteStopSession('missing_topology_proof');
  if (borrowed) {
    const lockPresence = await readLockPresence();
    if (lockPresence === 'unknown') return incompleteStopSession('missing_topology_proof');
    return lockPresence === 'absent' ? { status: 'stopped' } : incompleteStopSession('tracked_runner_absent');
  }
  if (serviceability.retired === true) return { status: 'stopped' };

  try {
    const retirement = await params.retireExactTerminalControlServiceability({
      sessionId: params.sessionId,
      attachmentId,
      terminalMode: terminal.mode,
    });
    return retirement === 'retired'
      ? { status: 'stopped' }
      : incompleteStopSession('attachment_mismatch');
  } catch {
    return incompleteStopSession('terminal_control_serviceability_retirement_failed');
  }
}
