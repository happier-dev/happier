import { isPidAliveBySignal } from '@/daemon/processRunState';
import type { Metadata } from '@/api/types';
import { buildTerminalHostHandleFromAttachmentMetadata } from '@/agent/runtime/terminal/attachmentMetadata';
import { evaluateTerminalHostLivenessForRecovery } from '@/integrations/terminalHost/livenessPolicy';
import type { Credentials } from '@/persistence';
import type { TerminalHostRegistry } from '@/integrations/terminalHost/registry';
import { resolveZellijSocketDir } from '@/integrations/zellij/socketDir';
import { tryDecryptSessionMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { SessionTerminalMetadataSchema } from '@happier-dev/protocol';
import { readSessionRunnerLockStatus } from '@/daemon/sessionRunnerLock';
import { classifySessionRunnerLockPresence } from './isSessionRunnerActive';
import { incompleteStopSession, type StopSessionResult } from './stopSessionContract';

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
  sessionId: string;
  happyHomeDir: string;
}>): Promise<'absent' | 'not_proven' | 'missing_host_pid'> {
  const pid = readHostPid(params.metadata);
  if (pid === null) return 'missing_host_pid';
  if (isPidAliveBySignal(pid)) return 'not_proven';
  // Stop does not claim the lock, so a suspended holder is a live replacement that SIGCONT revives.
  const lockPresence = await classifySessionRunnerLockPresence({
    sessionId: params.sessionId,
    readSessionRunnerLockStatus: async ({ sessionId }) =>
      await readSessionRunnerLockStatus({ sessionId, happyHomeDir: params.happyHomeDir }),
  });
  return lockPresence === 'absent' ? 'absent' : 'not_proven';
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

export async function recoverStrandedTerminalControlServiceability(params: Readonly<{
  credentials: Credentials;
  currentMachineId: string;
  happyHomeDir: string;
  sessionId: string;
  expectedAttachmentId?: string;
  loadTerminalHostAdapters: () => Promise<TerminalHostRegistry>;
  fetchSession?: (input: Readonly<{ token: string; sessionId: string }>) => Promise<RawSessionRecord | null>;
  retireExactTerminalControlServiceability: (input: Readonly<{
    sessionId: string;
    attachmentId: string;
    terminalMode: NonNullable<Metadata['terminal']>['mode'];
  }>) => Promise<'retired' | 'superseded'>;
}>): Promise<StopSessionResult | null> {
  const currentMachineId = params.currentMachineId.trim();
  if (!currentMachineId) return null;

  const fetchSession = params.fetchSession ?? fetchSessionByIdCompat;
  const rawSession = await fetchSession({
    token: params.credentials.token,
    sessionId: params.sessionId,
  });
  if (!rawSession) return null;

  const metadata = tryDecryptSessionMetadata({ credentials: params.credentials, rawSession });
  if (!metadata || readNonEmptyString(metadata.machineId) !== currentMachineId) return null;

  const parsedTerminal = SessionTerminalMetadataSchema.safeParse(metadata.terminal);
  // createSessionMetadata omits terminal when no terminal runtime was requested.
  if (metadata.terminal === undefined || (parsedTerminal.success && parsedTerminal.data.mode === 'plain')) {
    if (params.expectedAttachmentId) return incompleteStopSession('attachment_mismatch');
    // Only the owning machine can prove this runner absent. The RPC server captures
    // publisher authority before Stop and fences the inactive transition after this proof.
    const runner = await proveRunnerAbsent({ metadata, sessionId: params.sessionId, happyHomeDir: params.happyHomeDir });
    if (runner === 'missing_host_pid') return incompleteStopSession('missing_topology_proof');
    return runner === 'absent' ? { status: 'stopped' } : incompleteStopSession('tracked_runner_absent');
  }
  if (!parsedTerminal.success) return null;
  const terminal = parsedTerminal.data;
  const serviceability = terminal.controlServiceabilityV1;
  const attachmentId = readNonEmptyString(serviceability?.attachmentId);
  const expectedAttachmentId = readNonEmptyString(params.expectedAttachmentId);
  if (serviceability?.v === 1 && serviceability.retired === true && !expectedAttachmentId) {
    // The attachment was already released, as a borrowed terminal is when its runner is lost while the
    // person's shell lives on. No terminal probe can speak for the session then: only the runner can.
    const runner = await proveRunnerAbsent({ metadata, sessionId: params.sessionId, happyHomeDir: params.happyHomeDir });
    return runner === 'absent' ? { status: 'stopped' } : null;
  }
  if (
    !serviceability
    || serviceability.v !== 1
    || !attachmentId
    || (serviceability.state !== 'servable' && serviceability.state !== 'recoverable_unservable')
    || !terminal.mode
  ) {
    return null;
  }
  if (expectedAttachmentId && attachmentId !== expectedAttachmentId) {
    return incompleteStopSession('attachment_mismatch');
  }

  const reconstructedHandle = buildTerminalHostHandleFromAttachmentMetadata(terminal);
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
