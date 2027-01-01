import type { TerminalHostAdapter, TerminalHostHandle } from '@happier-dev/agents';

import { hasActiveTerminalControlServiceabilityDescriptor } from '@/daemon/startup/terminalControlServiceabilityProjection';
import { probeTerminalHostForRecovery } from '@/integrations/terminal/host/recoveryLiveness';
import {
  readTerminalHostAttachmentInfo as readDefaultTerminalHostAttachmentInfo,
  readTerminalHostAttachmentState,
  removeTerminalHostAttachmentInfo as removeDefaultTerminalHostAttachmentInfo,
  type ExactTerminalHostAttachmentInfo,
  type TerminalHostAttachmentInfo,
} from '@/terminal/attachment/terminalAttachmentInfo';
import { executeTerminalHostDisposition } from '@/terminal/attachment/terminalHostDisposition';
import { readTerminalClientProcessState } from '@/terminal/host/terminalClientCustody';
import { logger } from '@/ui/logger';
import type { TerminalMode } from '@/terminal/runtime/terminalConfig';
import { resolveTerminalHostRealizedMode } from '@/terminal/runtime/terminalMetadata';

import { removeSessionMarker as removeDefaultSessionMarker } from '../sessionRegistry';
import type { SessionRunnerServiceabilityProbe } from './isSessionRunnerActive';
import type { ExactTerminalControlServiceabilityRetirement } from './retireTerminalControlServiceability';
import type { TrackedSession } from '../types';
import { probeAdoptableSessionHolder, type SessionHeldAgentV1 } from '@/subprocess/supervision/sessionHolder';
import type { HeldAgentOwner } from '@/daemon/processSupervision/sparedHeldAgents';
import type { SessionTrackingKey } from './sessionTrackingKey';
import { resolveTrackedSessionTerminalPresentation } from './resolveTrackedSessionTerminalPresentation';

export type RetainedTerminalHandoverAdmission = Readonly<{
  action: 'resume';
  retainedTerminalRecovery: 'adopt';
  panePid: number;
}>;

export type DisconnectedTerminalHostCandidate = Readonly<{
  sessionId: string;
  trackingKey: SessionTrackingKey;
  pid: number;
  happyHomeDir: string;
  attachmentId: NonNullable<TerminalHostHandle['attachmentId']>;
  handle: TerminalHostHandle & Readonly<{ attachmentId: NonNullable<TerminalHostHandle['attachmentId']> }>;
  terminalMode?: TerminalMode;
  controlDescriptorAvailable?: boolean;
  spawnOptions?: TrackedSession['spawnOptions'];
  controllerWorkspaceRelaySocketPath?: TrackedSession['controllerWorkspaceRelaySocketPath'];
  metadata?: TrackedSession['happySessionMetadataFromLocalWebhook'];
  /** The exact adoption already admitted before the old runner's remainder was ended. */
  admittedHandover?: RetainedTerminalHandoverAdmission;
  /** The Session holder's record of the primary Agent: a `pty` host's only liveness source. */
  heldAgent?: SessionHeldAgentV1;
}>;

export type DisconnectedTerminalHostSupervisionResult =
  | Readonly<{ state: 'servable' }>
  | Readonly<{ state: 'recoverable_unservable'; reason: string; panePid?: number }>
  | Readonly<{ state: 'stopped' }>
  | Readonly<{ state: 'unknown'; reason: 'attachment_changed' | 'adapter_unavailable' | 'probe_inconclusive' | 'retirement_failed' }>;

export function resolveDisconnectedTerminalHostResumeGate(
  result: DisconnectedTerminalHostSupervisionResult,
  recovery?: Readonly<{
    controlDescriptorAvailable?: boolean;
    retainedTerminalRecovery?: NonNullable<Awaited<ReturnType<typeof resolveTrackedSessionTerminalPresentation>>>['retainedTerminalRecovery'];
  }>,
): Readonly<{ action: 'resume'; retainedTerminalRecovery?: 'adopt'; panePid?: number }> | Readonly<{ action: 'fence'; reason: string }> {
  const admittedRecovery = result.state === 'recoverable_unservable'
    && result.reason === 'runner_absent'
    && recovery?.controlDescriptorAvailable === true
    && recovery.retainedTerminalRecovery === 'adopt';
  if (admittedRecovery) return {
    action: 'resume', retainedTerminalRecovery: 'adopt',
    ...(result.panePid !== undefined ? { panePid: result.panePid } : {}),
  };
  return result.state === 'stopped' || result.state === 'servable'
    ? { action: 'resume' }
    : { action: 'fence', reason: result.reason };
}

type TerminalHostAdapters = Readonly<Partial<Record<TerminalHostAdapter['kind'], TerminalHostAdapter>>>;

/** Final-exit marker retention; unexpected daemon recovery remains caller-owned. */
export async function shouldRetainTrackedTerminalHostExitMarker(input: Readonly<{
  tracked: TrackedSession;
  happyHomeDir: string;
}>): Promise<boolean> {
  const tracked = input.tracked;
  const sessionId = tracked.happySessionId?.trim();
  if (sessionId) {
    const attachment = await readTerminalHostAttachmentState({ happyHomeDir: input.happyHomeDir, sessionId });
    // A historical launch mode/attachment id is not retained host custody.
    // Home finality and deferred control retirement retain their own evidence.
    if (attachment.status === 'absent') return false;
    if (attachment.status === 'unreadable') return true;
    const presentation = await resolveTrackedSessionTerminalPresentation(
      tracked, attachment.status === 'present' ? attachment.info.handle.kind : 'plain',
    );
    if (presentation?.kind === 'provider_attach') {
      return attachment.status === 'present' && attachment.info.version !== 3;
    }
  }
  if (tracked.publishedTerminalControlServiceabilityAttachmentLifecycle === 'borrowed') return false;
  const terminal = tracked.happySessionMetadataFromLocalWebhook?.terminal ?? tracked.hostedTerminal;
  return Boolean(tracked.publishedTerminalControlServiceabilityAttachmentId)
    || Boolean(terminal?.mode && terminal.mode !== 'plain');
}

const heldAgentOf = (tracked: TrackedSession): SessionHeldAgentV1 | undefined =>
  tracked.heldAgentsV1?.find(agent => agent.role === 'primary');

/** Final-exit owned-host selection; borrowed-shell release has its own disposition. */
export async function resolveTrackedSessionTerminalHostExitCandidate(input: Readonly<{
  tracked: TrackedSession;
  pid: number;
  happyHomeDir: string;
  attachmentInfo: TerminalHostAttachmentInfo | null;
}>): Promise<DisconnectedTerminalHostCandidate | null> {
  const { tracked, attachmentInfo } = input;
  const sessionId = tracked.happySessionId?.trim();
  if (!sessionId) return null;
  if (!attachmentInfo) {
    // The nullable reader also maps unreadable custody to null. Only positive
    // absence allows final exit to retire tracking; a replacement must be observed anew.
    const current = await readTerminalHostAttachmentState({ happyHomeDir: input.happyHomeDir, sessionId });
    if (current.status === 'absent') return null;
    throw new Error('terminal_host_attachment_unavailable_after_runner_exit');
  }
  const terminal = tracked.happySessionMetadataFromLocalWebhook?.terminal ?? tracked.hostedTerminal;
  if (attachmentInfo?.version !== 2) {
    const optionalPresentation = (await resolveTrackedSessionTerminalPresentation(
      tracked, attachmentInfo?.handle.kind ?? 'plain',
    ))?.kind === 'provider_attach';
    if (!optionalPresentation
      && (tracked.publishedTerminalControlServiceabilityAttachmentId || (terminal?.mode && terminal.mode !== 'plain'))) {
      throw new Error('terminal_host_attachment_unavailable_after_runner_exit');
    }
    return null;
  }
  const terminalMode = resolveTerminalHostRealizedMode({
    terminal: tracked.happySessionMetadataFromLocalWebhook?.terminal, launchedTerminal: tracked.hostedTerminal,
    hostKind: attachmentInfo.handle.kind, attachmentId: attachmentInfo.attachmentId,
  });
  if (!terminalMode) throw new Error('terminal_host_mode_unresolved_after_runner_exit');
  const controlDescriptorAvailable = tracked.publishedTerminalControlServiceabilityAttachmentId === attachmentInfo.attachmentId
    || hasActiveTerminalControlServiceabilityDescriptor({
      terminal: tracked.happySessionMetadataFromLocalWebhook?.terminal,
      attachmentId: attachmentInfo.attachmentId,
    });
  return { sessionId, trackingKey: tracked.trackingKey, pid: input.pid, happyHomeDir: input.happyHomeDir,
    attachmentId: attachmentInfo.attachmentId, handle: attachmentInfo.handle, terminalMode,
    ...(tracked.spawnOptions ? { spawnOptions: tracked.spawnOptions } : {}),
    ...(tracked.controllerWorkspaceRelaySocketPath ? {
      controllerWorkspaceRelaySocketPath: tracked.controllerWorkspaceRelaySocketPath,
    } : {}),
    ...(tracked.happySessionMetadataFromLocalWebhook ? { metadata: tracked.happySessionMetadataFromLocalWebhook } : {}),
    ...(heldAgentOf(tracked) ? { heldAgent: heldAgentOf(tracked)! } : {}),
    ...(controlDescriptorAvailable ? { controlDescriptorAvailable: true } : {}),
  };
}

/**
 * Observe the optional frontend using the existing heartbeat, not Session lifetime.
 * The heartbeat calls this only while the runner is alive, and a runner exit reaches the
 * exit-candidate path (which probes serviceability), so a live host here needs no Session call:
 * only a positively dead host is retired.
 */
export async function superviseTrackedOptionalTerminalPresentation(input: Readonly<{
  tracked: TrackedSession;
  isCurrent: () => boolean;
  happyHomeDir: string;
  readAttachment: (sessionId: string) => Promise<TerminalHostAttachmentInfo | null>;
  loadTerminalHostAdapters: () => Promise<TerminalHostAdapters>;
  retireExactTerminalControlServiceability: NonNullable<Parameters<typeof superviseDisconnectedTerminalHostCandidate>[0]['retireExactTerminalControlServiceability']>;
}>): Promise<void> {
  const sessionId = input.tracked.happySessionId;
  if (!sessionId || !input.isCurrent()) return;
  const attachment = await input.readAttachment(sessionId);
  if (!input.isCurrent()) return;
  if (attachment?.version === 3 && attachment.nativeClientProcess) {
    if (await readTerminalClientProcessState(attachment.nativeClientProcess) !== 'dead' || !input.isCurrent()) return;
    const terminalMode = resolveTerminalHostRealizedMode({
      terminal: input.tracked.happySessionMetadataFromLocalWebhook?.terminal, launchedTerminal: input.tracked.hostedTerminal,
      hostKind: attachment.handle.kind, attachmentId: attachment.attachmentId,
    });
    if (!terminalMode) return;
    const result = await executeTerminalHostDisposition({
      happyHomeDir: input.happyHomeDir, sessionId, expectedAttachmentId: attachment.attachmentId,
      intent: { kind: 'release_borrowed_host', reason: 'provider_exit' },
      beforeDescriptorRetirement: async (fact) => {
        if (!input.isCurrent()) throw new Error('Optional terminal presentation owner changed');
        await input.retireExactTerminalControlServiceability({ ...fact, terminalMode });
      },
    });
    if (result.status !== 'retired') logger.infoFile('[DAEMON RUN] Borrowed native presentation retirement is incomplete', {
      sessionId, attachmentId: attachment.attachmentId, status: result.status,
      ...(result.status === 'parked' ? { reason: result.reason } : {}),
    });
    return;
  }
  if (attachment?.version !== 2) return;
  if ((await resolveTrackedSessionTerminalPresentation(input.tracked, attachment.handle.kind))?.kind !== 'provider_attach'
    || !input.isCurrent()) return;
  const adapters = await input.loadTerminalHostAdapters();
  if (!input.isCurrent()) return;
  await probeDisconnectedTerminalHostCandidate({
    candidate: { sessionId, trackingKey: input.tracked.trackingKey, pid: input.tracked.pid, happyHomeDir: input.happyHomeDir,
      attachmentId: attachment.attachmentId, handle: attachment.handle,
      ...(input.tracked.spawnOptions ? { spawnOptions: input.tracked.spawnOptions } : {}),
      ...(input.tracked.happySessionMetadataFromLocalWebhook
        ? { metadata: input.tracked.happySessionMetadataFromLocalWebhook } : {}),
    },
    terminalHostAdapters: adapters,
    isCurrent: input.isCurrent,
    removeSessionMarker: async () => {},
    retireExactTerminalControlServiceability: async (fact) => {
      if (!input.isCurrent()) throw new Error('Optional terminal presentation owner changed');
      return await input.retireExactTerminalControlServiceability(fact);
    },
  }, attachment);
}

/**
 * A `pty` host's Agent is held by its Session holder, outside every runner and this daemon, so
 * only the holder's record proves it alive or dead. The PTY adapter of a process that never owned
 * the terminal knows nothing; without a record the answer is inconclusive, never dead.
 */
async function probeHeldAgentForRecovery(
  candidate: DisconnectedTerminalHostCandidate,
  isAlive: HeldAgentLivenessProbe,
): Promise<Readonly<{ status: 'alive' | 'dead' | 'inconclusive'; liveness?: never }>> {
  const held = candidate.heldAgent;
  if (!held) return { status: 'inconclusive' };
  const owner = {
    happySessionId: candidate.sessionId,
    spawnOptions: candidate.spawnOptions,
    controllerWorkspaceRelaySocketPath: candidate.controllerWorkspaceRelaySocketPath,
  };
  return { status: await isAlive(owner, held) ? 'alive' : 'dead' };
}

/** The held-Agent liveness owner (`createSparedHeldAgentCustody().isHeldAgentAlive`, placement-aware). */
export type HeldAgentLivenessProbe = (owner: HeldAgentOwner, held: SessionHeldAgentV1) => Promise<boolean>;

/** Without the custody's placement-aware owner, a local Session's holder answers for its Agent. */
const probeLocalHeldAgent: HeldAgentLivenessProbe = async (_owner, held) => await probeAdoptableSessionHolder(held);

type DisconnectedTerminalHostSupervisionInput = Readonly<{
  candidate: DisconnectedTerminalHostCandidate;
  terminalHostAdapters: TerminalHostAdapters;
  readTerminalAttachmentInfo?: (input: Readonly<{ happyHomeDir: string; sessionId: string }>) => Promise<TerminalHostAttachmentInfo | null>;
  removeTerminalAttachmentInfo?: typeof removeDefaultTerminalHostAttachmentInfo;
  removeSessionMarker?: (trackingKey: SessionTrackingKey) => Promise<void>;
  isCurrent?: () => boolean;
  /** Before exit staging, a liveness read cannot retire the attachment or its turn evidence. */
  deferRetirement?: true;
  probeSessionServiceability?: (sessionId: string) => Promise<SessionRunnerServiceabilityProbe>;
  retireExactTerminalControlServiceability?: (input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    attachmentInfo: ExactTerminalHostAttachmentInfo;
    terminalMode: TerminalMode;
  }>) => Promise<ExactTerminalControlServiceabilityRetirement | void>;
  isHeldAgentAlive?: HeldAgentLivenessProbe;
}>;

export function superviseDisconnectedTerminalHostCandidate(input: DisconnectedTerminalHostSupervisionInput): Promise<DisconnectedTerminalHostSupervisionResult> {
  return probeDisconnectedTerminalHostCandidate(input);
}

async function probeDisconnectedTerminalHostCandidate(input: DisconnectedTerminalHostSupervisionInput,
  observedOptionalAttachment?: Extract<TerminalHostAttachmentInfo, { version: 2 }>,
): Promise<DisconnectedTerminalHostSupervisionResult> {
  const readAttachment = input.readTerminalAttachmentInfo ?? readDefaultTerminalHostAttachmentInfo;
  const current = observedOptionalAttachment ?? await readAttachment({
    happyHomeDir: input.candidate.happyHomeDir,
    sessionId: input.candidate.sessionId,
  });
  if (input.isCurrent?.() === false || (
    current?.version !== 2
    || current.attachmentId !== input.candidate.attachmentId
    || current.handle.attachmentId !== input.candidate.attachmentId
  )) {
    return { state: 'unknown', reason: 'attachment_changed' };
  }

  const adapter = input.terminalHostAdapters[current.handle.kind];
  if (!adapter) return { state: 'unknown', reason: 'adapter_unavailable' };

  const probe = current.handle.kind === 'pty'
    ? await probeHeldAgentForRecovery(input.candidate, input.isHeldAgentAlive ?? probeLocalHeldAgent)
    : await probeTerminalHostForRecovery({ adapter, handle: current.handle });
  if (input.isCurrent?.() === false) return { state: 'unknown', reason: 'attachment_changed' };
  let destroyOptionalClient = false;
  if (probe.status === 'alive') {
    // The healthy runner already classified this same-pass observation. Only a
    // destructive disposition below needs a fresh exact descriptor.
    if (observedOptionalAttachment) return { state: 'servable' };
    const optionalPresentation = (await resolveTrackedSessionTerminalPresentation({
      trackingKey: input.candidate.trackingKey, pid: input.candidate.pid, startedBy: 'daemon', happySessionId: input.candidate.sessionId,
      spawnOptions: input.candidate.spawnOptions,
      happySessionMetadataFromLocalWebhook: input.candidate.metadata,
    }, current.handle.kind))?.kind === 'provider_attach';
    if (!optionalPresentation && input.candidate.controlDescriptorAvailable === false) {
      return { state: 'recoverable_unservable', reason: 'control_descriptor_missing' };
    }
    if (!input.probeSessionServiceability) return { state: 'unknown', reason: 'probe_inconclusive' };
    const serviceability = await input.probeSessionServiceability(input.candidate.sessionId);
    if (input.isCurrent?.() === false) return { state: 'unknown', reason: 'attachment_changed' };
    if (serviceability.state === 'runner_absent') {
      if (!optionalPresentation) {
        const panePid = probe.liveness?.panePid;
        return { state: 'recoverable_unservable', reason: 'runner_absent',
          ...(panePid !== undefined ? { panePid } : {}) };
      }
      destroyOptionalClient = true;
    } else if (serviceability.state === 'runner_unknown') {
      return { state: 'unknown', reason: 'probe_inconclusive' };
    } else if (serviceability.control.state === 'servable') return { state: 'servable' };
    else if (serviceability.control.state === 'recoverable_unservable') {
      return { state: 'recoverable_unservable', reason: serviceability.control.reason };
    } else return { state: 'unknown', reason: 'probe_inconclusive' };
  }
  if (probe.status === 'inconclusive') return { state: 'unknown', reason: 'probe_inconclusive' };
  if (input.deferRetirement) return { state: 'recoverable_unservable', reason: 'terminal_retirement_pending' };

  const terminalMode = current.handle.kind === 'pty'
    ? input.candidate.terminalMode
    : current.handle.kind;
  if (!terminalMode) return { state: 'unknown', reason: 'retirement_failed' };

  const disposition = await executeTerminalHostDisposition({
    happyHomeDir: input.candidate.happyHomeDir,
    sessionId: input.candidate.sessionId,
    expectedAttachmentId: input.candidate.attachmentId,
    intent: destroyOptionalClient
      ? { kind: 'destroy_owned_host', reason: 'unrecoverable_control_recovery' }
      : { kind: 'retire_confirmed_dead_attachment', reason: 'positive_dead_recovery' },
    adapter,
    readAttachmentInfo: readAttachment,
    removeAttachmentInfo: input.removeTerminalAttachmentInfo ?? removeDefaultTerminalHostAttachmentInfo,
    beforeDescriptorRetirement: input.retireExactTerminalControlServiceability
      ? async ({ attachmentInfo }) => {
          if (attachmentInfo.version !== 2) {
            throw new Error('disconnected supervision cannot retire a borrowed terminal');
          }
          try {
            await input.retireExactTerminalControlServiceability!({
              happyHomeDir: input.candidate.happyHomeDir,
              sessionId: input.candidate.sessionId,
              attachmentInfo,
              terminalMode,
            });
          } catch (error) {
            logger.debug('[DAEMON RUN] Confirmed-dead terminal host retained for serviceability retirement retry', {
              sessionId: input.candidate.sessionId,
              attachmentId: input.candidate.attachmentId,
              error,
            });
            throw error;
          }
        }
      : undefined,
  });
  if (disposition.status !== 'retired' && (disposition.status !== 'destroyed' || disposition.descriptorRetained)) {
    return { state: 'unknown', reason: 'retirement_failed' };
  }
  await (input.removeSessionMarker ?? removeDefaultSessionMarker)(input.candidate.trackingKey);
  return { state: 'stopped' };
}
