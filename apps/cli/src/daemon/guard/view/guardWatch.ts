import { createHash } from 'node:crypto';
import type { MachineGuardViewV1, MachineGuardWatchInputV1, MachineGuardWatchResultV1,
  MachineGuardWarningV1, MachineGuardWarningsWatchResultV1 } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import type { MachineGuardStateV1 } from '@happier-dev/protocol/machines/guard/guardStateV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import type { MachineVitalsSampler } from '../../vitals/createMachineVitalsSampler';
import type { MachineResourcesPolicyRuntime } from '../../resources/machineResourcesPolicy';
import type { createProcessOwnershipRuntime } from '../../processes/ownership/processOwnershipRuntime';
import type { GuardFacts, GuardOwnership } from '../guardPlanner';
import type { ActivityLog } from '../activityLog';
import { projectGuardActivityRowsForRequester } from '../activityLog';
import { createParkWatch, parkWatch } from '../../lifecycle/parkWatch';
import { waitForChangeOrDeadline } from '../../lifecycle/waitForChangeOrDeadline';
import type { LiveWorkReadScopeV1 } from '../../lifecycle/managedActivity';
import { projectGuardLadderV1, type GuardTarget } from '../guardPlanner';
import type { RequesterWorkAttributionV1 } from '../../lifecycle/requesterWorkAttribution';
import type { createGuardRuntime } from '../guardRuntime';
import type { MachineGuardPolicyV1 } from '@happier-dev/protocol/machines/guard/guardPolicyV1';
import { attributeMachineUsage } from '@happier-dev/protocol/machines/resources/machineUsageAttribution';
import { processTotals } from '../../processes/view/projectMachineProcesses';
import { resolveTrackedSessionRuntimeAgentId } from '../../sessions/resolveTrackedSessionCatalogAgentId';

export type GuardTerminalPreview = Readonly<{
  terminalId: string; terminalKey: string; label: string; idleMs: number; eligible: boolean;
  commandRunning: boolean | null; status: 'eligible' | 'stops_at' | 'not_yet'; stopAt?: number;
  reasons: readonly ('foreground_unknown' | 'finite_work' | 'stop_pending' | 'native_owner_unknown' | 'not_yet' | 'warning_unavailable' | 'wrong_target')[];
  attribution: RequesterWorkAttributionV1 | Readonly<{ kind: 'unknown' }>;
}>;

export type GuardViewRequester = Readonly<{ serverId: string; accountId: string; isCustodian: boolean; machineId?: string; installationId?: string }>;
type AttributedWarning = MachineGuardWarningV1 & Readonly<{ attribution: GuardTerminalPreview['attribution'] }>;
export type GuardWatchInput = Readonly<{
  policy: Pick<MachineResourcesPolicyRuntime, 'read' | 'subscribeKey'>;
  sampler: Pick<MachineVitalsSampler, 'latest' | 'demand' | 'subscribe' | 'samplesSince'>;
  ownership: Pick<ReturnType<typeof createProcessOwnershipRuntime>, 'readOwners'>;
  /** Fresh when `scope` is omitted; `changed` only for the Guard's own planning tick. */
  readFacts(ownership: GuardOwnership, signal?: AbortSignal, scope?: LiveWorkReadScopeV1): Promise<GuardFacts>;
  readState(): MachineGuardStateV1;
  readTarget(): Readonly<{ serverId: string; machineId: string; installationId: string }>;
  activityLog: Pick<ActivityLog, 'list' | 'subscribe'>;
  readLeftBehind(ownership: GuardOwnership): MachineGuardViewV1['leftBehind'];
  sessionState: Pick<ReturnType<typeof createGuardRuntime>, 'readSessionWarning' | 'readActiveSessionWarning' | 'readKeepRunningAnchor' | 'observeFacts' | 'planMemory' | 'subscribe'>;
  terminalState?: Readonly<{
    readPreview(input: Readonly<{ ownership: GuardOwnership; policy: MachineGuardPolicyV1; now: number }>): readonly GuardTerminalPreview[] | undefined;
    readWarnings(): readonly AttributedWarning[];
    subscribe(listener: () => void): () => void;
  }>;
  subscribe(listener: () => void): () => void;
  readManagedRetentionRef?: () => string | undefined;
  platform?: NodeJS.Platform;
  nowMs?: () => number;
}>;
export class GuardViewUnavailableError extends Error {
  constructor(public readonly reason: 'policy_unavailable' | 'stopped' | 'cancelled' | 'wrong_target' | 'read_failed') {
    super(reason); this.name = 'GuardViewUnavailableError';
  }
}
const GUARD_SUMMARY_INTERVAL_MS = 15_000;

export function createGuardWatch(input: GuardWatchInput) {
  const nowMs = input.nowMs ?? Date.now;
  type Read = Readonly<{ facts: GuardFacts; view: MachineGuardViewV1; now: number; terminalRows?: readonly GuardTerminalPreview[] }>;
  type Watcher = { requester: GuardViewRequester; view?: MachineGuardViewV1; since: number;
    error?: unknown; notify: () => void };
  const watchers = new Set<Watcher>();
  const lifetime = new AbortController();
  let stopped = false;
  // Retain the last observed snapshot across immediate baseline->watch and 1->0->1 transitions
  // so parking a watch at the current revision does not trigger a redundant full read().
  let observed: (Read & { revision: number }) | undefined;
  let activityEpoch = 0;
  let fingerprint: string | undefined;
  let measurementFingerprint: string | undefined;
  let since = 0;
  let releases: Array<() => void> = [];
  let observation: AbortController | undefined;
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  let pendingSummary: MachineVitalsSampleV1 | undefined;
  const byRef = (a: { ref: string }, b: { ref: string }) => a.ref.localeCompare(b.ref);
  const publish = (view: MachineGuardViewV1, fromSummary = false): number => {
    const { policyRevision: _policyRevision, ladder, leftBehind, ...guard } = view;
    // Native RSS, footprint ordering, and host memory estimates advance on the sampler's summary cadence.
    const next = JSON.stringify({ ...guard,
      idle: view.idle.map(({ idleMs: _idleMs, ...row }) => row),
      idleTerminals: view.idleTerminals?.map(({ idleMs: _idleMs, ...row }) => row),
      leftBehind: { count: leftBehind.count, footprintReported: leftBehind.footprintBytes !== null },
      ladder: {
        steps: ladder.steps.map(({ freesAboutBytes: _bytes, candidates, ...step }) => ({ ...step,
          candidates: candidates.map(({ footprintBytes: _footprint, ...row }) => row).sort(byRef),
        })),
        excluded: ladder.excluded.map(({ footprintBytes, ...row }) => ({ ...row, footprintReported: footprintBytes !== null })).sort(byRef),
        workingSessions: ladder.summary.workingSessions,
        leftAloneSessions: ladder.summary.leftAloneSessions,
      },
    });
    if (next === fingerprint && !fromSummary) return since;
    const measurements = JSON.stringify([ladder, leftBehind.footprintBytes]);
    if (next !== fingerprint || measurements !== measurementFingerprint) {
      fingerprint = next;
      measurementFingerprint = measurements;
      since++;
    }
    return since;
  };

  const assertAvailable = (signal?: AbortSignal) => {
    if (stopped) throw new GuardViewUnavailableError('stopped');
    if (signal?.aborted) throw new GuardViewUnavailableError('cancelled');
  };
  const targetAttribution = (target: GuardTarget, facts: GuardFacts) => {
    if (target.kind === 'service' && target.scope === 'project') return target.attribution;
    const ownerRef = target.kind === 'session' ? target.tracked : target.ownerRef;
    return facts.inventory.items.find(item => item.ownerRef === ownerRef)?.attribution
      ?? (target.kind === 'session' ? target.tracked.requesterWorkAttributionV1 : undefined);
  };
  const visible = (attribution: RequesterWorkAttributionV1 | Readonly<{ kind: 'unknown' }> | undefined,
    requester: GuardViewRequester) => {
    if (requester.isCustodian) return true;
    const target = input.readTarget();
    return attribution !== undefined && 'accountId' in attribution
      && attribution.serverId === requester.serverId && attribution.serverId === target.serverId
      && attribution.accountId === requester.accountId && attribution.machineId === target.machineId
      && attribution.installationId === target.installationId;
  };
  const watchWarnings = async (cursor: string | undefined, requester: GuardViewRequester, signal?: AbortSignal): Promise<MachineGuardWarningsWatchResultV1> => {
    const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    const snapshot = () => {
      const policy = input.policy.read();
      if (policy.status !== 'ready') return null;
      const current = input.sessionState.readActiveSessionWarning();
      const pending: readonly AttributedWarning[] = [...(current ? [current] : []),
        ...(input.terminalState?.readWarnings() ?? [])];
      const warnings = pending.filter(row => visible(row.attribution, requester)).map(({ attribution: _attribution, ...warning }) => warning);
      const revision = createHash('sha256').update(JSON.stringify([input.readTarget(), requester.accountId, warnings])).digest('base64url');
      return { cursor: revision, warnings };
    };
    let current = snapshot();
    const changed = () => current?.cursor !== cursor || current === null;
    const answer = await parkWatch({ passive: true, signal: combined, isNewer: changed, read: () => current,
      subscribe(listener) {
        const check = () => { current = snapshot(); if (changed()) listener(); };
        const releaseSession = input.sessionState.subscribe(check);
        const releaseTerminals = input.terminalState?.subscribe(check);
        const releasePolicy = input.policy.subscribeKey('guard', check);
        check();
        return () => { releaseSession(); releaseTerminals?.(); releasePolicy(); };
      },
    });
    if (!answer.changed || combined.aborted) return { changed: false };
    if (!answer.snapshot) throw new GuardViewUnavailableError('policy_unavailable');
    return { changed: true, ...answer.snapshot };
  };
  const projectLadder = (facts: GuardFacts, policy: MachineGuardViewV1['policy'], state: MachineGuardStateV1, now: number) => {
    const ladder = projectGuardLadderV1(input.sessionState.planMemory(facts, policy.memoryGuard, now).ladder);
    if (state.episode?.state === 'acting' || state.episode?.state === 'verifying') {
      ladder.steps = ladder.steps.map((step, index) => state.episode?.step === index + 1 ? { ...step, status: 'run' } : step);
    }
    return ladder;
  };
  const project = (read: Pick<Read, 'view' | 'facts' | 'now' | 'terminalRows'>, requester: GuardViewRequester): MachineGuardViewV1 => {
    if (requester.serverId !== input.readTarget().serverId) throw new GuardViewUnavailableError('wrong_target');
    if (requester.isCustodian) return read.view;
    const targets = read.facts.targets.filter(target => visible(targetAttribution(target, read.facts), requester));
    const sessionIds = new Set(targets.flatMap(target => target.kind === 'session'
      && target.tracked.happySessionId ? [target.tracked.happySessionId] : []));
    const activity = projectGuardActivityRowsForRequester(read.view.recentActivity, {
      ...input.readTarget(), accountId: requester.accountId, serverId: requester.serverId,
    });
    const terminals = read.terminalRows?.filter(terminal => visible(terminal.attribution, requester));
    // The canonical planner projects own bytes; native OS aggregates and global coverage remain machine facts.
    return { ...read.view, ladder: projectLadder({ ...read.facts, targets }, read.view.policy, read.view.state, read.now),
      idle: read.view.idle.filter(item => sessionIds.has(item.sessionRef)), recentActivity: activity.entries,
      ...(terminals ? { idleTerminals: terminals.map(({ attribution: _attribution, ...terminal }) => ({ ...terminal, reasons: [...terminal.reasons] })) } : {}),
      recentActivityOthers: activity.others, othersWorkCount: read.facts.targets.length - targets.length
        + (read.terminalRows?.length ?? 0) - (terminals?.length ?? 0),
      leftBehind: { ...read.view.leftBehind, footprintBytes: null } };
  };
  const read = async (signal?: AbortSignal, summarySample?: MachineVitalsSampleV1): Promise<Read> => {
    const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    assertAvailable(combined);
    let result!: Read;
    await waitForChangeOrDeadline({ signal: combined, waitForChange: async () => {
      if (input.policy.read().status !== 'ready') throw new GuardViewUnavailableError('policy_unavailable');
      const ownership = await input.ownership.readOwners({ freshness: 'shared' });
      // The shared native read stays live, but a cancelled observer must not start its successor.
      assertAvailable(combined);
      const [capturedFacts, activity] = await Promise.all([input.readFacts(ownership, combined), input.activityLog.list({ range: 'today' })]);
      assertAvailable(combined);
      const policy = input.policy.read();
      if (policy.status !== 'ready') throw new GuardViewUnavailableError('policy_unavailable');
      let facts = input.sessionState.observeFacts(capturedFacts);
      const memory = (summarySample ?? input.sampler.latest())?.memory;
      if (memory?.reported && ownership.status === 'ok') {
        const native = new Map(ownership.snapshot.rows.map(row => [row.pid, row]));
        const totals = (rows: typeof ownership.rows) => processTotals(rows.map(row => ({ memoryBytes: native.get(row.pid)?.memory?.bytes ?? null })));
        const inUseBytes = memory.totalBytes - memory.availableBytes;
        const usage = attributeMachineUsage({
          happier: totals(ownership.rows.filter(row => row.owner && (row.level === 'proven' || row.level === 'likely' || row.level === 'unknown'))),
          leftBehind: totals(ownership.rows.filter(row => row.level === 'left_behind')),
        }, { usedMemoryBytes: inUseBytes, cpuBusyPercent: null });
        facts = { ...facts, memoryUsage: { inUseBytes, notHappiersBytes: usage.everythingElse.memoryBytes } };
      }
      const now = nowMs();
      const state = input.readState();
      const ladder = projectLadder(facts, policy.policy.guard, state, now);
      const idle: MachineGuardViewV1['idle'] = facts.targets.flatMap(target => {
        if (target.kind !== 'session' || !target.tracked.happySessionId) return [];
        const sessionRef = target.tracked.happySessionId;
        const session = target.tracked;
        const settledAt = target.eligibility.eligible ? target.eligibility.settledAt
          : facts.inventory.items.find(item => item.ownerRef === session && item.category === 'session')?.settledAt;
        const keptAt = input.sessionState.readKeepRunningAnchor(sessionRef);
        const anchor = settledAt === undefined ? undefined : Math.max(settledAt, keptAt ?? 0);
        const keptRunning = keptAt !== undefined && settledAt !== undefined && keptAt >= settledAt;
        const reason = target.eligibility.eligible ? undefined : target.eligibility.reasons[0]?.kind ?? 'activity_unknown';
        // Only a live memory-pressure Session warning supplies a countdown. Idle stops are silent.
        const stopAt = input.sessionState.readSessionWarning(sessionRef)?.stopAt;
        return [{ sessionRef, title: target.label, agentId: resolveTrackedSessionRuntimeAgentId(session) ?? '',
          status: reason || keptRunning && stopAt === undefined ? 'kept' as const
            : stopAt === undefined ? 'not_yet' as const : 'stops_at' as const,
          ...(reason ? { reason } : keptRunning && stopAt === undefined ? { reason: 'kept_running' as const } : {}),
          ...(stopAt === undefined ? {} : { stopAt }), idleMs: anchor === undefined ? 0 : Math.max(0, now - anchor) }];
      });
      const retentionRef = input.readManagedRetentionRef?.();
      const terminalRows = input.terminalState?.readPreview({ ownership, policy: policy.policy.guard, now });
      const view: MachineGuardViewV1 = { policy: policy.policy.guard, policyRevision: policy.revision, state, ladder, idle,
        ...(terminalRows ? { idleTerminals: terminalRows.map(({ attribution: _attribution, ...terminal }) => ({ ...terminal, reasons: [...terminal.reasons] })) } : {}),
        leftBehind: input.readLeftBehind(ownership), keepAwake: { holding: state.keepAwakeHolding, workingSessions: ladder.summary.workingSessions },
        ...(retentionRef ? { managed: { retentionRef } } : {}), recentActivity: activity.entries, recentActivityOthers: 0,
        othersWorkCount: 0 };
      result = { facts, view, now, terminalRows };
    } });
    // With no deadline, a non-cancelled wait returns only after the whole read assigned its result.
    assertAvailable(combined);
    return result;
  };
  const otherMemoryGuards = (facts: GuardFacts): NonNullable<MachineGuardViewV1['otherMemoryGuards']> => {
    if ((input.platform ?? process.platform) !== 'linux' || facts.ownership.status !== 'ok') return [];
    // Names supply this information line only; they never supply process ownership or eligibility.
    const names = new Set(facts.ownership.snapshot.rows.map(row => row.name));
    return (['systemd-oomd', 'earlyoom'] as const).filter(name => names.has(name));
  };
  const readReusableObserved = (): (Read & { revision: number }) | undefined => {
    if (!observed) return undefined;
    const currentPolicy = input.policy.read();
    if (currentPolicy.status !== 'ready' || currentPolicy.revision !== observed.view.policyRevision) {
      observed = undefined;
      return undefined;
    }
    return observed;
  };
  const releaseObservation = (clearObserved = false) => {
    observation?.abort(); observation = undefined;
    if (clearObserved) observed = undefined;
    pendingSummary = undefined;
    for (const release of releases.splice(0)) release();
  };
  const refresh = () => {
    if (stopped || !watchers.size) return;
    if (refreshing) { refreshAgain = true; return; }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        const signal = observation?.signal;
        if (!signal) return;
        observed = undefined;
        const summarySample = pendingSummary;
        pendingSummary = undefined;
        try {
          const next = await read(signal, summarySample);
          if (signal.aborted) continue;
          const revision = publish(next.view, summarySample !== undefined);
          observed = { ...next, revision };
          for (const watcher of watchers) {
            if (!watcher.view || revision > watcher.since) {
              watcher.view = { ...project(next, watcher.requester), otherMemoryGuards: watcher.view?.otherMemoryGuards ?? otherMemoryGuards(next.facts) };
              watcher.since = revision; watcher.notify();
            }
          }
        } catch (error) {
          if (stopped) return;
          if (signal.aborted) continue;
          for (const watcher of watchers) { watcher.error = error; watcher.notify(); }
        }
      } while (refreshAgain && watchers.size && !stopped);
    })().finally(() => { refreshing = null; });
  };
  // A committed journal change can alter a longer Activity query while Today stays identical.
  // Keep only this invalidation across parked-watch gaps; it never starts work without a viewer.
  const releaseActivity = input.activityLog.subscribe(() => { activityEpoch++; fingerprint = undefined; observed = undefined; refresh(); });
  const park = createParkWatch({ onWatcherCountChanged(count) {
    if (!count) { releaseObservation(); return; }
    if (releases.length) return;
    observation = new AbortController();
    let sampleCursor = input.sampler.latest()?.sampledAt ?? 0;
    // Subscribe before any gap-closing read so owner changes cannot be missed.
    // Viewed previews share the sampler's clock and the canonical census, but refresh
    // native measurements at most every 15 s even when a faster viewing cadence is active.
    releases = [input.sampler.demand('summary'), input.sampler.subscribe(() => {
      const sample = input.sampler.samplesSince(sampleCursor, 'summary').at(-1);
      if (!sample) return;
      if (sample.sampledAt >= sampleCursor && sample.sampledAt - sampleCursor < GUARD_SUMMARY_INTERVAL_MS) return;
      sampleCursor = sample.sampledAt;
      pendingSummary = sample;
      refresh();
    }),
      input.policy.subscribeKey('guard', refresh), input.subscribe(refresh)];
    if (!readReusableObserved()) refresh();
  } });
  return {
    async readView(requester: GuardViewRequester, signal?: AbortSignal): Promise<MachineGuardViewV1> {
      const next = await read(signal);
      assertAvailable(signal);
      return { ...project(next, requester), otherMemoryGuards: otherMemoryGuards(next.facts) };
    },
    async watch(request: MachineGuardWatchInputV1, requester: GuardViewRequester, signal?: AbortSignal): Promise<MachineGuardWatchResultV1> {
      if (signal?.aborted || stopped) return { changed: false };
      const target = input.readTarget();
      if (request.machineId !== target.machineId || request.serverId !== undefined && request.serverId !== target.serverId) {
        throw new GuardViewUnavailableError('wrong_target');
      }
      if (requester.serverId !== target.serverId) throw new GuardViewUnavailableError('wrong_target');
      // Reuse `observed` while observation is active, or when parking against the last observed revision.
      // A cold baseline (`since === undefined`) without an active observation still reads fresh and seeds `observed`.
      const reusable = observation || request.since !== undefined ? readReusableObserved() : undefined;
      let next: Read | undefined = reusable;
      let revision = reusable?.revision ?? 0;
      if (!next && request.since === undefined && !observation) {
        const baselineEpoch = activityEpoch;
        try {
          next = await read(signal);
          revision = publish(next.view);
          if (!stopped && !observation && activityEpoch === baselineEpoch) observed = { ...next, revision };
        }
        catch (error) {
          if (signal?.aborted || stopped) return { changed: false };
          throw error;
        }
      }
      const watcher: Watcher = { requester, since: revision,
        view: next ? { ...project(next, requester), otherMemoryGuards: otherMemoryGuards(next.facts) } : undefined,
        notify: () => {} };
      const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
      const result = await park.parkWatch({ signal: combined,
        isNewer: () => watcher.error !== undefined || watcher.view !== undefined
          && (request.since === undefined || watcher.since > request.since),
        read: () => {
          if (watcher.error) throw watcher.error;
          // park reads only after a projected view or a typed error is available.
          return { view: watcher.view!, since: watcher.since };
        },
        subscribe: listener => {
          watcher.notify = () => {
            if (watcher.error !== undefined || request.since === undefined || watcher.since > request.since) listener();
          };
          watchers.add(watcher);
          return () => { watchers.delete(watcher); };
        },
      });
      return result.changed ? { changed: true, ...result.snapshot } : result;
    },
    watchWarnings,
    dispose() { if (stopped) return; stopped = true; lifetime.abort(); releaseObservation(true); releaseActivity(); },
  };
}
