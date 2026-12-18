import type { BrowserSidecarResourceTarget } from '../browser/sidecar/controlAdapter';
import type { NormalizedLocalServiceInventorySnapshot } from '../local/services/inventory/scanner';
import type { ManagedServiceResourceTarget } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { readWorkspaceSessionIdle, type LiveWorkInventoryV1, type LiveWorkReadScopeV1 } from '../lifecycle/managedActivity';
import type { TrackedSession } from '../types';
import { readIdleSessionExclusion, type SessionEligibility } from './sessionEligibility';
import { indexInventoryByOwner, readGuardSessionPss, type GuardFacts, type IdlePlanningDemand, type GuardOwnership, type GuardTarget, type ReadSessionPss } from './guardPlanner';
import { equalProcessStart, processOwnerKey, type HappierProcessRoot } from '../processes/ownership/types';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { readTrackedSessionProcessIdentity } from '../processes/roots/listHappierProcessRoots';
import { readGuardSessionTitle } from './readGuardSessionTitle';

export type ReadGuardFactsDependencies = Readonly<{
  readBrowsers: () => readonly BrowserSidecarResourceTarget[];
  readServices: (signal?: AbortSignal) => Promise<NormalizedLocalServiceInventorySnapshot>;
  readInventory: (scope?: LiveWorkReadScopeV1) => Promise<LiveWorkInventoryV1>;
  readSessionPss?: ReadSessionPss;
  readServiceTargets?: () => readonly ManagedServiceResourceTarget[];
  trackedSessions: () => Iterable<TrackedSession>;
  readSessionEligibility: (tracked: TrackedSession, inventory: LiveWorkInventoryV1, signal?: AbortSignal) => Promise<SessionEligibility>;
}>;

/** Projects already-admitted owners without taking a second ownership census. */
export function createReadGuardFacts(dependencies: ReadGuardFactsDependencies) {
  return async (input: Readonly<{ ownership: GuardOwnership; inventory: LiveWorkInventoryV1; signal?: AbortSignal;
    scope?: LiveWorkReadScopeV1; demand?: IdlePlanningDemand }>): Promise<GuardFacts> => {
    const { ownership, inventory: initialInventory } = input;
    if (ownership.status !== 'ok') return { ownership, inventory: initialInventory, targets: [] };
    const nativeByPid = new Map<number, (typeof ownership.snapshot.rows)[number]>();
    for (const row of ownership.snapshot.rows) nativeByPid.set(row.pid, row);
    const ownershipByPid = new Map<number, (typeof ownership.rows)[number]>();
    for (const row of ownership.rows) ownershipByPid.set(row.pid, row);
    const trackedBySessionId = new Map<string, Array<{
      session: TrackedSession;
      identity: ReturnType<typeof readTrackedSessionProcessIdentity>;
    }>>();
    for (const item of dependencies.trackedSessions()) {
      if (!item.happySessionId) continue;
      const entry = { session: item, identity: readTrackedSessionProcessIdentity(item) };
      const bucket = trackedBySessionId.get(item.happySessionId);
      if (bucket) bucket.push(entry);
      else trackedBySessionId.set(item.happySessionId, [entry]);
    }
    const sessionRoots: Array<{ root: HappierProcessRoot; session: TrackedSession; sessionId: string }> = [];
    const serviceRoots: HappierProcessRoot[] = [];
    const browserRootsByPid = new Map<number, HappierProcessRoot[]>();
    for (const root of ownership.roots) {
      if (root.owner.kind === 'session') {
        if (!root.live) continue;
        const sessionId = root.owner.sessionId;
        const candidates = trackedBySessionId.get(sessionId);
        const match = candidates?.find(({ identity }) => identity.pid === root.pid
          && identity.processStartTimeMs === root.start.startTimeMs);
        const native = nativeByPid.get(root.pid);
        if (match && native && equalProcessStart(root.start, native.start)) {
          sessionRoots.push({ root, session: match.session, sessionId });
        }
      } else if (root.owner.kind === 'service') {
        if (!root.owner.sessionId && !root.owner.pluginId) serviceRoots.push(root);
      } else if (root.owner.kind === 'browser_sidecar') {
        const bucket = browserRootsByPid.get(root.pid);
        if (bucket) bucket.push(root);
        else browserRootsByPid.set(root.pid, [root]);
      }
    }
    const idleItems = input.demand && sessionRoots.length ? indexInventoryByOwner(initialInventory).itemsByOwner : undefined;
    const targets: GuardTarget[] = await Promise.all(sessionRoots.map(async ({ root, session, sessionId }) => ({
      kind: 'session' as const, root, tracked: session,
      eligibility: (idleItems && input.demand && readIdleSessionExclusion(idleItems.get(session), input.demand))
        ?? await dependencies.readSessionEligibility(session, initialInventory, input.signal),
      label: readGuardSessionTitle(session.happySessionMetadataFromLocalWebhook),
      wayBack: [{ label: 'resume' as const, actionId: 'session.open' as const,
        input: { sessionId, intent: 'resume', ...(session.requesterWorkAttributionV1?.serverId
          ? { serverId: session.requesterWorkAttributionV1.serverId } : {}) } }],
    })));
    const [sessionPssByPid, inventory] = await Promise.all([
      dependencies.readSessionPss ? readGuardSessionPss(ownership, targets, dependencies.readSessionPss) : undefined,
      // All draft/resume and inventory transports finish before native socket/control observations.
      dependencies.readInventory(input.scope),
    ]);
    const services = serviceRoots.length > 0 ? await dependencies.readServices(input.signal) : null;
    const serviceTargets = dependencies.readServiceTargets?.() ?? [];
    const serviceTargetsByPid = new Map<number, Array<{ target: ManagedServiceResourceTarget; ownerKey: string }>>();
    for (const target of serviceTargets) {
      const entry = { target, ownerKey: processOwnerKey(target.root.owner) };
      const bucket = serviceTargetsByPid.get(target.root.pid);
      if (bucket) bucket.push(entry);
      else serviceTargetsByPid.set(target.root.pid, [entry]);
    }
    const sessionsById = new Map<string, TrackedSession | undefined>();
    for (const { session, sessionId } of sessionRoots) {
      // A Session-only origin cannot select between multiple currently tracked runners.
      sessionsById.set(sessionId, sessionsById.has(sessionId) ? undefined : session);
    }
    const serviceRootPids = new Set<number>();
    for (const root of serviceRoots) serviceRootPids.add(root.pid);
    const listenerEntriesByRootPid = new Map<number, (NonNullable<typeof services>['entries'])[number][]>();
    if (serviceRootPids.size > 0 && services && services.entries.length > 0) {
      for (const entry of services.entries) {
        const process = entry.provenance?.process;
        if (!process) continue;
        const matchedRootPids = new Set<number>();
        const member = ownershipByPid.get(process.pid);
        if (member?.owner) {
          for (const link of member.chain) {
            if (serviceRootPids.has(link.pid)) matchedRootPids.add(link.pid);
          }
        }
        for (const ancestorPid of process.lineagePids) {
          if (serviceRootPids.has(ancestorPid)) matchedRootPids.add(ancestorPid);
        }
        for (const rootPid of matchedRootPids) {
          const bucket = listenerEntriesByRootPid.get(rootPid);
          if (bucket) bucket.push(entry);
          else listenerEntriesByRootPid.set(rootPid, [entry]);
        }
      }
    }
    for (const root of serviceRoots) {
      const rootOwnerKey = processOwnerKey(root.owner);
      const original = serviceTargetsByPid.get(root.pid)?.find(({ target, ownerKey }) => ownerKey === rootOwnerKey
        && (!target.root.start || equalProcessStart(target.root.start, root.start))
        && (target.root.processStartTimeMs === undefined || target.root.processStartTimeMs === root.start.startTimeMs))?.target;
      if (!original?.project || original.lifecyclePurpose !== 'development') continue;
      const project = original.project;
      const isOwnedListenerMember = (pid: number): boolean => {
        const member = ownershipByPid.get(pid);
        return Boolean(member?.owner && processOwnerKey(member.owner) === rootOwnerKey
          && member.chain.some(link => link.pid === root.pid));
      };
      const candidateEntries = listenerEntriesByRootPid.get(root.pid) ?? [];
      const listenerEntries = candidateEntries.filter(entry => {
        const process = entry.provenance?.process;
        if (!process) return false;
        // A late child outside the supplied census can only contribute unknown, never ownership or zero.
        return isOwnedListenerMember(process.pid) || process.lineagePids.includes(root.pid);
      });
      const wayBack = original.wayBack?.map(action => ({ ...action,
        input: projectNativeJsonValueForTransport(action.input) }));
      targets.push({ kind: 'service', root, scope: 'project', ownerRef: project,
        workspacePath: project.workspace.rootPath,
        workspaceIdle: readWorkspaceSessionIdle(inventory, {
          workspacePath: project.workspace.rootPath, workspaceId: project.workspace.id,
        }), attribution: project.requester,
        listeners: listenerEntries.length ? listenerEntries.map(entry => {
          const process = entry.provenance?.process;
          const native = process ? nativeByPid.get(process.pid) : undefined;
          const member = process ? ownershipByPid.get(process.pid) : undefined;
          return { establishedConnections:
            !process || !isOwnedListenerMember(process.pid) || !native || !member || !equalProcessStart(member.start, native.start)
              || process?.processStartTimeMs !== native.start.startTimeMs
              || services?.refreshState === 'error' || entry.state !== 'listening'
              || typeof entry.establishedConnections !== 'number' || !Number.isSafeInteger(entry.establishedConnections)
              || entry.establishedConnections < 0 ? null : entry.establishedConnections };
        }) : [{ establishedConnections: null }],
        label: listenerEntries[0]?.presentation?.displayName ?? listenerEntries[0]?.classification?.displayName ?? 'Service',
        ...(wayBack?.length ? { wayBack } : {}),
      });
    }
    // No await follows these real input/control facts, so no network read can stale them.
    for (const browser of dependencies.readBrowsers()) {
      const canonical = browserRootsByPid.get(browser.root.pid)?.find(root => equalProcessStart(root.start, browser.root.start));
      if (!canonical) continue;
      const root: HappierProcessRoot = { ...canonical, stop: browser.root.stop };
      targets.push({ ...browser, kind: 'browser', root,
        ownerRef: sessionsById.get(browser.ownerRef) ?? browser.ownerRef });
    }
    return { ownership, inventory, targets, ...(sessionPssByPid ? { sessionPssByPid } : {}) };
  };
}
