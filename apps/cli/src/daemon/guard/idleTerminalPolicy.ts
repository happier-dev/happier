import type { MachineGuardPolicyV1 } from '@happier-dev/protocol/machines/guard/guardPolicyV1';
import { randomUUID } from 'node:crypto';
import type { TerminalGuardResource, TerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { createProcessOwnershipRuntime } from '../processes/ownership/processOwnershipRuntime';
import type { ActivityLog } from './activityLog';
import type { GuardPolicyWork } from './guardRuntime';
import type { GuardTerminalPreview, GuardViewRequester, GuardWatchInput } from './view/guardWatch';
import type { GuardOwnership } from './guardPlanner';
import { equalProcessStart } from '../processes/ownership/types';
import { waitForChangeOrDeadline } from '../lifecycle/waitForChangeOrDeadline';
import { terminalClose } from './actuators/terminalClose';

export type IdleTerminalPolicyInput = Readonly<{
  getTerminals(): TerminalPtySessionManager | null;
  ownership: Pick<ReturnType<typeof createProcessOwnershipRuntime>, 'readOwners'>;
  activityLog: Pick<ActivityLog, 'append'>;
  readPolicy(): MachineGuardPolicyV1;
  readTarget(): Readonly<{ serverId: string; machineId: string; installationId: string }>;
  notifyWarning(input: Readonly<{ terminal: TerminalGuardResource; stopAt: number; idleMs: number; signal: AbortSignal }>): Promise<void>;
  nowMs?: () => number;
}>;

type TerminalPlan = Readonly<{ terminal: TerminalGuardResource; preview: GuardTerminalPreview;
  nextAt?: number; due?: 'warning' | 'close' }>;

const isOnTarget = (terminal: TerminalGuardResource, target: ReturnType<IdleTerminalPolicyInput['readTarget']>) =>
  !terminal.custody || (terminal.custody.serverId === target.serverId
    && terminal.custody.machineId === target.machineId && terminal.custody.installationId === target.installationId);
const readCurrentWarning = (terminal: TerminalGuardResource, policy: MachineGuardPolicyV1['idleTerminals']) => {
  const warning = terminal.guardWarning;
  return policy.enabled && warning?.timing.afterMs === policy.afterMs
    && warning.timing.warnBeforeMs === policy.warnBeforeMs ? warning : undefined;
};
const readAttribution = (terminal: TerminalGuardResource) => terminal.custody ? {
  serverId: terminal.custody.serverId, accountId: terminal.custody.requesterAccountId,
  machineId: terminal.custody.machineId, installationId: terminal.custody.installationId,
} : { kind: 'unknown' as const };

/** One eligibility projection serves private preview and the due actuator. */
export function planIdleTerminals(input: Readonly<{
  terminals: readonly TerminalGuardResource[]; ownership: GuardOwnership;
  policy: MachineGuardPolicyV1['idleTerminals']; now: number;
  target: ReturnType<IdleTerminalPolicyInput['readTarget']>;
}>): readonly TerminalPlan[] {
  const activeTerminals = input.terminals.filter(terminal => !terminal.ended);
  if (activeTerminals.length === 0) return [];
  type OkOwnership = Extract<GuardOwnership, { status: 'ok' }>;
  const nativeByPid = new Map<number, OkOwnership['snapshot']['rows'][number]>();
  const foregroundOwnerByPid = new Map<number, OkOwnership['rows'][number]>();
  const terminalRootByKey = new Map<string, OkOwnership['roots'][number]>();
  if (input.ownership.status === 'ok') {
    if (activeTerminals.length === 1) {
      const terminal = activeTerminals[0]!;
      const fgPid = typeof terminal.foregroundPid === 'number' ? terminal.foregroundPid : undefined;
      const needBoth = fgPid !== undefined && fgPid !== terminal.pid;
      let foundNative = false;
      let foundFg = !needBoth;
      for (const row of input.ownership.snapshot.rows) {
        if (!foundNative && row.pid === terminal.pid) {
          nativeByPid.set(row.pid, row);
          foundNative = true;
          if (foundFg) break;
        }
        if (!foundFg && row.pid === fgPid) {
          nativeByPid.set(row.pid, row);
          foundFg = true;
          if (foundNative) break;
        }
      }
      if (fgPid !== undefined) {
        for (const row of input.ownership.rows) {
          if (row.pid === fgPid) {
            foregroundOwnerByPid.set(row.pid, row);
            break;
          }
        }
      }
      for (const root of input.ownership.roots) {
        if (root.live && root.owner.kind === 'terminal' && root.pid === terminal.pid && root.owner.terminalId === terminal.terminalId) {
          terminalRootByKey.set(`${root.pid}:${root.owner.terminalId}`, root);
          break;
        }
      }
    } else {
      const neededSnapshotPids = new Set<number>();
      const neededForegroundPids = new Set<number>();
      const neededTerminalKeys = new Set<string>();
      for (const terminal of activeTerminals) {
        neededSnapshotPids.add(terminal.pid);
        if (typeof terminal.foregroundPid === 'number') {
          neededSnapshotPids.add(terminal.foregroundPid);
          neededForegroundPids.add(terminal.foregroundPid);
        }
        neededTerminalKeys.add(`${terminal.pid}:${terminal.terminalId}`);
      }
      for (const row of input.ownership.snapshot.rows) {
        if (neededSnapshotPids.has(row.pid) && !nativeByPid.has(row.pid)) {
          nativeByPid.set(row.pid, row);
          if (nativeByPid.size === neededSnapshotPids.size) break;
        }
      }
      if (neededForegroundPids.size > 0) {
        for (const row of input.ownership.rows) {
          if (neededForegroundPids.has(row.pid) && !foregroundOwnerByPid.has(row.pid)) {
            foregroundOwnerByPid.set(row.pid, row);
            if (foregroundOwnerByPid.size === neededForegroundPids.size) break;
          }
        }
      }
      for (const root of input.ownership.roots) {
        if (!root.live || root.owner.kind !== 'terminal') continue;
        const key = `${root.pid}:${root.owner.terminalId}`;
        if (neededTerminalKeys.has(key) && !terminalRootByKey.has(key)) {
          terminalRootByKey.set(key, root);
          if (terminalRootByKey.size === neededTerminalKeys.size) break;
        }
      }
    }
  }
  return activeTerminals.map(terminal => {
    const reasons: GuardTerminalPreview['reasons'][number][] = [];
    if (!isOnTarget(terminal, input.target)) reasons.push('wrong_target');
    const root = terminalRootByKey.get(`${terminal.pid}:${terminal.terminalId}`);
    const native = nativeByPid.get(terminal.pid);
    const owned = root !== undefined && native !== undefined && equalProcessStart(root.start, native.start);
    const foreground = typeof terminal.foregroundPid === 'number' ? nativeByPid.get(terminal.foregroundPid) : undefined;
    const foregroundOwner = typeof terminal.foregroundPid === 'number' ? foregroundOwnerByPid.get(terminal.foregroundPid) : undefined;
    const foregroundOwned = foreground && (terminal.foregroundPid === terminal.pid || foregroundOwner?.level === 'proven'
      && foregroundOwner.owner?.kind === 'terminal' && foregroundOwner.owner.terminalId === terminal.terminalId
      && !foregroundOwner.ownerEnded && equalProcessStart(foregroundOwner.start, foreground.start));
    const commandRunning = owned && foregroundOwned && Number.isSafeInteger(foreground.pgid) && foreground.pgid! > 0
      && Number.isSafeInteger(foreground.tpgid) && foreground.tpgid! > 0 ? foreground.pgid !== foreground.tpgid : null;
    if (!owned) reasons.push('native_owner_unknown');
    else if (commandRunning === null) reasons.push('foreground_unknown');
    if (terminal.finiteHold) reasons.push('finite_work');
    if (terminal.stopPending || terminal.stopUnconfirmed || root?.state === 'stopping') reasons.push('stop_pending');
    const currentWarning = readCurrentWarning(terminal, input.policy);
    if (commandRunning && currentWarning?.kind === 'unavailable') reasons.push('warning_unavailable');
    const warning = currentWarning?.kind === 'pending' ? currentWarning.state : undefined;
    const idleDeadline = terminal.lastActivityAtMs + input.policy.afterMs;
    const stopAt = warning?.stopAt ?? idleDeadline;
    const warnAt = idleDeadline - input.policy.warnBeforeMs;
    let nextAt: number | undefined;
    let due: TerminalPlan['due'];
    if (input.policy.enabled && reasons.length === 0) {
      nextAt = commandRunning && !warning ? warnAt : stopAt;
      if (input.now >= nextAt) due = commandRunning && !warning ? 'warning' : 'close';
    }
    if (!due && !warning && reasons.length === 0) reasons.push('not_yet');
    return { terminal, nextAt, due, preview: { terminalId: terminal.terminalId, terminalKey: terminal.terminalKey,
      label: terminal.terminalKey, idleMs: Math.max(0, input.now - terminal.lastActivityAtMs), commandRunning,
      eligible: due === 'close', status: warning && reasons.length === 0 ? 'stops_at' : due === 'close' ? 'eligible' : 'not_yet',
      ...(warning && reasons.length === 0 ? { stopAt } : {}), reasons, attribution: readAttribution(terminal) } };
  });
}

export function createIdleTerminalPolicy(input: IdleTerminalPolicyInput): GuardPolicyWork & {
  keepRunning(target: Readonly<{ terminalId: string }>, requester: GuardViewRequester, signal?: AbortSignal): Promise<Readonly<{ status: 'kept' | 'not_pending' }>>;
  terminalState: NonNullable<GuardWatchInput['terminalState']>;
  refreshOnTick(): void; deactivate(): void; stop(): void;
} {
  const now = input.nowMs ?? Date.now;
  const resources = (terminals: TerminalPtySessionManager) => terminals.readGuardResources();
  const subscribe = (listener: () => void) => input.getTerminals()?.getLiveWorkProducer().subscribe(listener) ?? (() => {});
  const clear = () => {
    const terminals = input.getTerminals();
    for (const terminal of terminals?.readGuardResources() ?? []) if (terminal.guardWarning)
      terminals?.setGuardState({ terminalId: terminal.terminalId, expectedLastActivityAtMs: terminal.lastActivityAtMs });
  };
  const read = async (terminals: TerminalPtySessionManager, signal: AbortSignal) => {
    if (!resources(terminals).some(terminal => !terminal.ended)) return [];
    let ownership: GuardOwnership | undefined;
    await waitForChangeOrDeadline({ signal, waitForChange: async () => {
      ownership = await input.ownership.readOwners({ freshness: 'fresh' });
    } });
    if (signal.aborted || !ownership || input.getTerminals() !== terminals) return [];
    return planIdleTerminals({ terminals: resources(terminals), ownership, policy: input.readPolicy().idleTerminals, now: now(), target: input.readTarget() });
  };
  const receipt = (terminal: TerminalGuardResource, kind: 'closed_terminal' | 'kept_running') => {
    const target = terminal.custody ?? input.readTarget();
    return input.activityLog.append({ v: 1, id: randomUUID(), at: now(), kind, rule: 'idle_terminals', outcome: 'done',
      subject: { kind: 'terminal', terminalKey: terminal.terminalKey, label: terminal.terminalKey,
        idleMs: Math.max(0, now() - terminal.lastActivityAtMs) },
      attribution: terminal.custody ? { serverId: terminal.custody.serverId, accountId: terminal.custody.requesterAccountId,
        machineId: terminal.custody.machineId, installationId: terminal.custody.installationId } : { kind: 'unknown' },
      ...(kind === 'closed_terminal' ? { wayBack: [{ label: 'reopen' as const, actionId: 'machines.terminal.open' as const,
        input: { serverId: target.serverId, machineId: target.machineId, terminalKey: terminal.terminalKey,
          cwd: terminal.cwd,
          ...(terminal.sessionId ? { sessionId: terminal.sessionId } : {}),
          ...(terminal.custody && terminal.custody.kind === undefined ? { workspace: {
            serverId: terminal.custody.serverId, workspaceId: terminal.custody.workspaceRefId,
            machineId: terminal.custody.machineId, rootPath: terminal.custody.rootPath,
          } } : {}),
        } }] } : {}),
    });
  };
  return {
    enabled: policy => policy.idleTerminals.enabled,
    subscribe,
    terminalState: {
      readPreview: request => {
        const terminals = input.getTerminals();
        return terminals ? planIdleTerminals({ terminals: resources(terminals), ownership: request.ownership,
          policy: request.policy.idleTerminals, now: request.now, target: input.readTarget() }).map(item => item.preview) : undefined;
      },
      readWarnings: () => {
        const policy = input.readPolicy().idleTerminals;
        const terminals = input.getTerminals();
        if (!terminals || !policy.enabled) return [];
        const target = input.readTarget();
        return resources(terminals).flatMap(terminal => {
          if (terminal.ended || !isOnTarget(terminal, target)) return [];
          const warning = readCurrentWarning(terminal, policy);
          return warning?.kind !== 'pending' ? [] : [{ rule: 'idle_terminals' as const,
            terminalId: terminal.terminalId, terminalKey: terminal.terminalKey, label: terminal.terminalKey,
            stopAt: warning.state.stopAt, attribution: readAttribution(terminal) }];
        });
      },
      subscribe,
    },
    refreshOnTick: () => input.getTerminals()?.clearGuardWarningFailures(),
    deactivate: clear, stop: clear,
    readPlan: async request => {
      const readSignal = request.readSignal ?? request.signal;
      if (readSignal.aborted || request.signal.aborted) return {};
      if (!request.policy.idleTerminals.enabled) { clear(); return {}; }
      const terminals = input.getTerminals();
      if (!terminals) return {};
      const plan = await read(terminals, readSignal);
      if (readSignal.aborted || request.signal.aborted) return {};
      for (const item of plan) {
        if (readSignal.aborted || request.signal.aborted) return {};
        if (item.terminal.guardWarning?.kind === 'pending' && item.preview.status !== 'stops_at')
          terminals.setGuardState({ terminalId: item.terminal.terminalId, expectedLastActivityAtMs: item.terminal.lastActivityAtMs });
      }
      if (readSignal.aborted || request.signal.aborted) return {};
      const due = plan.find(item => item.due !== undefined);
      const nextAt = plan.reduce<number | undefined>((next, item) => item.nextAt === undefined ? next
        : next === undefined ? item.nextAt : Math.min(next, item.nextAt), undefined);
      return { ...(nextAt === undefined ? {} : { nextAt }), ...(due ? { run: async () => {
        await waitForChangeOrDeadline({ signal: request.signal, waitForChange: async () => {
        // Warning delivery needs a fresh preview. A close instead delegates its
        // one final native/policy admission to the captured PTY owner below.
        const current = due.due === 'close' ? due : (await read(terminals, request.signal)).find(item => item.terminal.terminalId === due.terminal.terminalId
          && item.terminal.lastActivityAtMs === due.terminal.lastActivityAtMs);
        if (!current?.due || request.signal.aborted) return;
        if (current.due === 'warning') {
          const policy = input.readPolicy().idleTerminals;
          const stopAt = Math.max(current.terminal.lastActivityAtMs + policy.afterMs, now() + policy.warnBeforeMs);
          const timing = { afterMs: policy.afterMs, warnBeforeMs: policy.warnBeforeMs };
          if (!terminals.setGuardState({ terminalId: current.terminal.terminalId, expectedLastActivityAtMs: current.terminal.lastActivityAtMs,
            warning: { kind: 'pending', timing, state: { v: 1, kind: 'stopping', rule: 'idle_terminals', stopAt } } })) return;
          try { await input.notifyWarning({ terminal: current.terminal, stopAt, idleMs: current.preview.idleMs, signal: request.signal }); }
          catch (error) {
            if (!request.signal.aborted) terminals.setGuardState({ terminalId: current.terminal.terminalId, expectedLastActivityAtMs: current.terminal.lastActivityAtMs,
              warning: { kind: 'unavailable', timing } });
            throw error;
          }
          return;
        }
        if (await terminalClose({ terminals, terminal: current.terminal, signal: request.signal,
          verifyCurrent: async () => (await read(terminals, request.signal)).some(item => item.terminal.terminalId === current.terminal.terminalId
            && item.terminal.lastActivityAtMs === current.terminal.lastActivityAtMs && item.due === 'close') }))
          await receipt(current.terminal, 'closed_terminal');
        } });
      } } : {}) };
    },
    keepRunning: async (target, requester, signal) => {
      if (signal?.aborted) return { status: 'not_pending' };
      const terminals = input.getTerminals(); const machine = input.readTarget();
      if (!terminals || requester.serverId !== machine.serverId || requester.machineId !== machine.machineId
        || requester.installationId !== machine.installationId) return { status: 'not_pending' };
      const matches = resources(terminals).filter(terminal => terminal.terminalId === target.terminalId && terminal.guardWarning?.kind === 'pending'
        && (!terminal.custody || terminal.custody.serverId === machine.serverId && terminal.custody.machineId === machine.machineId
          && terminal.custody.installationId === machine.installationId)
        && (requester.isCustodian || terminal.custody?.requesterAccountId === requester.accountId));
      const terminal = matches.length === 1 ? matches[0] : undefined;
      if (!terminal || !terminals.keepGuardRunning({ terminalId: terminal.terminalId, expectedLastActivityAtMs: terminal.lastActivityAtMs }))
        return { status: 'not_pending' };
      await receipt(terminal, 'kept_running'); return { status: 'kept' };
    },
  };
}
