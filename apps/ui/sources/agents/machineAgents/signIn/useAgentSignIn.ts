import * as React from 'react';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { readPublishedDaemonProjectionFamily } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { machineAgentSignInTerminalKey, type AgentSignInLaunchId, type AgentSignInStatusResponse, type MachinesAgentsSignInStartOutput, type MachinesAgentsSignInCancelOutput } from '@happier-dev/protocol/daemon/agentSignIn';
import { offersPluginCliDeviceCodeLogin } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import type { DaemonTerminalStreamEventUrl } from '@happier-dev/protocol/daemon/terminal';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { AgentSignInNativeLaunchReview } from '@happier-dev/protocol/daemon/startAgentSignIn';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { replaceTerminalSurfaceState, createEmptyTerminalSurfaceState } from '@/components/sessions/terminal/terminalSurfaceStateCache';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { refreshMachineAgents } from '../useMachineAgents';
import type { MachineAgentSignInSession } from '../machineAgentTypes';
import { startAgentSignInRpc, checkAgentSignInRpc, cancelAgentSignInRpc } from './api';

const IDLE: MachineAgentSignInSession = Object.freeze({ phase: 'idle', terminalKey: null, authUrl: null, startedAtMs: null, failure: null, launchId: undefined });
type BoundTarget = Readonly<{ serverId: string; machineId: string; agentId: string; definitionId?: string; lifetime: ServerAccountScopeLifetime }>;

function signInEntryKey(target: BoundTarget) {
  return serverAccountScopedResourceKey(target.lifetime.scope, 'agent-sign-in', target.machineId, buildMachineAgentInventoryKey(target));
}
/** The present person's review of a prepared native launch (`startMachineAgentSignIn` decides when it must confirm). */
export type ReviewNativeSignInLaunch = (review: AgentSignInNativeLaunchReview) => Promise<boolean>;
type StartTarget = BoundTarget & Readonly<{ reviewNativeSignInLaunch?: ReviewNativeSignInLaunch; launchId?: AgentSignInLaunchId }>;
type Entry = {
  state: MachineAgentSignInSession; accountLabel: string | null;
  authentication: Omit<AgentSignInStatusResponse, 'checkedAt'> | null;
  authenticationListeners: Set<() => void>;
  listeners: Set<() => void>;
  opening: Promise<MachinesAgentsSignInStartOutput | undefined> | null; checking: Promise<AgentSignInStatusResponse | null> | null;
  openAbort: AbortController | null; probeAbort: AbortController | null;
  terminalExited: boolean;
  terminalId: string | null;
};
const entries = new Map<string, Entry>();
function getEntry(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { state: IDLE, accountLabel: null, authentication: null, authenticationListeners: new Set(), listeners: new Set(),
      opening: null, checking: null, openAbort: null, probeAbort: null, terminalExited: false, terminalId: null };
    entries.set(key, entry);
  }
  return entry;
}
function publish(entry: Entry, patch: Partial<MachineAgentSignInSession>, accountLabel = entry.accountLabel, terminalChanged = false) {
  if (!terminalChanged && entry.accountLabel === accountLabel && Object.entries(patch).every(([key, value]) =>
    entry.state[key as keyof MachineAgentSignInSession] === value)) return;
  entry.accountLabel = accountLabel;
  entry.state = { ...entry.state, ...patch };
  for (const listener of entry.listeners) listener();
}
function readAuthentication(entry: Entry, target: BoundTarget, signal?: AbortSignal): Promise<AgentSignInStatusResponse | null> {
  if (entry.checking) return entry.checking;
  const abort = new AbortController(); entry.probeAbort = abort;
  const retire = target.lifetime.onRetire(() => abort.abort());
  const abortFromSignal = () => abort.abort();
  signal?.addEventListener('abort', abortFromSignal, { once: true });
  if (signal?.aborted) abort.abort();
  const checking = (async () => {
    try {
      const result = await checkAgentSignInRpc({ ...target, signal: abort.signal }, target.agentId, target.definitionId);
      if (abort.signal.aborted || !target.lifetime.isCurrent()) return null;
      const { checkedAt: _checkedAt, ...authentication } = result;
      const retained = retainDeep(entry.authentication, authentication);
      if (retained !== entry.authentication) {
        entry.authentication = retained;
        for (const listener of entry.authenticationListeners) listener();
      }
      return result;
    } catch (error) {
      if (abort.signal.aborted || !target.lifetime.isCurrent()) return null;
      throw error;
    } finally {
      retire.dispose(); signal?.removeEventListener('abort', abortFromSignal);
      if (entry.probeAbort === abort) entry.probeAbort = null;
      entry.checking = null;
    }
  })();
  entry.checking = checking; return checking;
}

async function checkAgain(entry: Entry, target: BoundTarget, signal?: AbortSignal): Promise<AgentSignInStatusResponse | null> {
  try {
    const result = await readAuthentication(entry, target, signal);
    if (!result || signal?.aborted || !target.lifetime.isCurrent()) return null;
    const accountLabel = result.accountLabel ?? null;
    if (result.status === 'signedIn') {
      const wasSignedIn = entry.state.phase === 'signedIn';
      publish(entry, { phase: 'signedIn', failure: null }, accountLabel);
      if (!wasSignedIn) fireAndForget(refreshMachineAgents({ serverId: target.serverId,
        machineId: target.machineId, accountLifetime: target.lifetime, force: true }), { tag: 'AgentSignIn.refreshInventory' });
    } else if (entry.state.terminalKey && !entry.terminalExited) {
      publish(entry, { phase: 'waiting', failure: null }, accountLabel);
    } else publish(entry, { failure: entry.state.failure === 'agent_login_not_confirmed' ? entry.state.failure : null }, accountLabel);
    return result;
  } catch (error) {
    if (signal?.aborted || !target.lifetime.isCurrent()) return null;
    const failure = readRpcErrorCode(error) ?? (error instanceof Error ? error.message : 'sign_in_status_unavailable');
    publish(entry, { phase: 'failed', failure });
    throw error;
  }
}
async function start(entry: Entry, target: StartTarget, signal?: AbortSignal, restartTerminalId?: string) {
  if (entry.opening) return await entry.opening;
  const waiting = entry.state.phase === 'waiting' ? entry.state : null;
  // Asking by name for another login than the one that waits replaces it. The start sequence asks the person first and
  // closes the old one only then. Asking for the same login, or for none by name, joins it.
  const replaces = target.launchId !== undefined && target.launchId !== (waiting?.launchId ?? 'primary');
  if (waiting?.terminalKey && entry.terminalId && !replaces && restartTerminalId === undefined) return { terminalKey: waiting.terminalKey, terminalId: entry.terminalId };
  if (!target.lifetime.isCurrent()) return;
  const abort = new AbortController(); entry.openAbort = abort;
  // A presenter unmount is non-owning; only an Action's request lifetime aborts its acquisition.
  const retire = target.lifetime.onRetire(() => abort.abort());
  const abortFromSignal = () => abort.abort();
  signal?.addEventListener('abort', abortFromSignal, { once: true });
  if (signal?.aborted) abort.abort();
  const originalTerminalId = entry.terminalId;
  const stillHasOriginal = () => originalTerminalId !== null && entry.terminalId === originalTerminalId;
  const openingState = {
    terminalKey: machineAgentSignInTerminalKey(target.machineId, target.agentId, target.definitionId),
    authUrl: null, startedAtMs: Date.now(), failure: null, launchId: target.launchId,
  };
  if (originalTerminalId === null) {
    entry.terminalExited = false;
    publish(entry, { ...openingState, phase: 'opening' }, null);
  }
  const opening = (async () => {
    try {
      const result = await startAgentSignInRpc({ ...target, signal: abort.signal }, { agentId: target.agentId, method: 'native',
        ...(target.definitionId === undefined ? {} : { definitionId: target.definitionId }),
        ...(target.launchId ? { launchId: target.launchId } : {}),
        ...(restartTerminalId === undefined ? {} : { terminalId: restartTerminalId }) }, (terminalId) => {
        entry.terminalId = terminalId;
      }, target.reviewNativeSignInLaunch);
      if (abort.signal.aborted) {
        if (stillHasOriginal()) return result;
        if (entry.terminalId && 'errorCode' in result) throw new Error(result.errorCode);
        if (target.lifetime.isCurrent()) publish(entry, IDLE);
        return result;
      }
      if (!target.lifetime.isCurrent()) return;
      if ('terminalKey' in result) {
        entry.terminalId = result.terminalId;
        entry.terminalExited = false;
        publish(entry, { ...openingState, phase: 'waiting', terminalKey: result.terminalKey }, null, originalTerminalId !== result.terminalId);
        // The daemon reports the OS-user scope. Existing credentials do not settle this new login.
        void readAuthentication(entry, target, abort.signal).catch(() => undefined);
      } else if (!stillHasOriginal()) {
        if ('errorCode' in result && isActionApprovalDeclinedErrorCode(result.errorCode)) publish(entry, IDLE);
        else publish(entry, { ...openingState, phase: 'failed', failure: 'errorCode' in result ? result.errorCode : 'agent_login_unsupported' }, null);
      }
      return result;
    } catch (error) {
      if (abort.signal.aborted && entry.terminalId && !stillHasOriginal()) throw error;
      if (!abort.signal.aborted && target.lifetime.isCurrent() && !stillHasOriginal()) publish(entry, {
        ...openingState, phase: 'failed', failure: error instanceof Error ? error.message : 'sign_in_unavailable',
      }, null);
    } finally { retire?.dispose(); signal?.removeEventListener('abort', abortFromSignal); entry.opening = null; if (entry.openAbort === abort) entry.openAbort = null; }
  })();
  entry.opening = opening; return await opening;
}
async function cancel(entry: Entry, target: BoundTarget, acquiredTerminalId?: string, signal?: AbortSignal) {
  if (!target.lifetime.isCurrent()) return { ok: false as const, errorCode: 'sign_in_unavailable', error: 'Sign-in Account is unavailable.' };
  if (acquiredTerminalId && entry.terminalId && acquiredTerminalId !== entry.terminalId) {
    return { ok: false as const, errorCode: 'sign_in_terminal_changed', error: 'The acquired sign-in terminal is no longer current.' };
  }
  entry.openAbort?.abort(); entry.probeAbort?.abort();
  const key = entry.state.terminalKey;
  publish(entry, IDLE, null); entry.terminalExited = false;
  try {
    await entry.opening;
    const terminalId = entry.terminalId ?? acquiredTerminalId;
    if (terminalId && target.lifetime.isCurrent()) {
      const abort = new AbortController();
      const retire = target.lifetime.onRetire(() => abort.abort());
      const abortFromSignal = () => abort.abort();
      signal?.addEventListener('abort', abortFromSignal, { once: true });
      if (signal?.aborted) abort.abort();
      const closed = await cancelAgentSignInRpc({ ...target, signal: abort.signal }, target.agentId, terminalId, target.definitionId)
        .finally(() => { retire.dispose(); signal?.removeEventListener('abort', abortFromSignal); });
      // The daemon no longer has this terminal: another device started its own sign-in, so there is nothing left to close.
      if (!closed.ok && closed.errorCode !== 'sign_in_terminal_changed') {
        if (target.lifetime.isCurrent()) publish(entry, { phase: 'failed', terminalKey: key ?? machineAgentSignInTerminalKey(target.machineId, target.agentId, target.definitionId), failure: closed.error ?? closed.errorCode });
        return closed;
      }
      if (key) replaceTerminalSurfaceState(key, createEmptyTerminalSurfaceState());
    }
    entry.terminalId = null;
    return { ok: true as const };
  } catch (error) {
    const failure = error instanceof Error ? error.message : 'sign_in_unavailable';
    if (target.lifetime.isCurrent() && entry.terminalId) publish(entry, {
      phase: 'failed', terminalKey: key ?? machineAgentSignInTerminalKey(target.machineId, target.agentId, target.definitionId), failure,
    });
    return { ok: false as const, errorCode: 'sign_in_unavailable', error: failure };
  }
}

/** Admitted Actions and passive presenters consume the same Account-scoped process custody and state. */
type LifecycleTarget = StartTarget & Readonly<{ signal?: AbortSignal }>;
export function executeAgentSignInLifecycle(target: LifecycleTarget, operation: 'cancel', terminalId: string): Promise<MachinesAgentsSignInCancelOutput>;
export function executeAgentSignInLifecycle(target: LifecycleTarget, operation: 'start' | 'restart', terminalId?: string): Promise<MachinesAgentsSignInStartOutput>;
export function executeAgentSignInLifecycle(target: LifecycleTarget, operation: 'status'): Promise<AgentSignInStatusResponse>;
export async function executeAgentSignInLifecycle(
  target: LifecycleTarget,
  operation: 'start' | 'cancel' | 'restart' | 'status',
  terminalId?: string,
): Promise<MachinesAgentsSignInStartOutput | MachinesAgentsSignInCancelOutput | AgentSignInStatusResponse> {
  if (!target.lifetime.isCurrent() || target.lifetime.scope.serverId !== target.serverId) {
    if (operation === 'status') throw new Error('sign_in_unavailable');
    return { ok: false, errorCode: 'sign_in_unavailable', error: 'Sign-in Account is unavailable.' };
  }
  const entry = getEntry(signInEntryKey(target));
  if (operation === 'status') {
    const result = await checkAgain(entry, target, target.signal);
    if (!result) throw new Error('sign_in_status_unavailable');
    return result;
  }
  const launchId = target.launchId ?? (operation === 'restart' ? entry.state.launchId : undefined);
  if (operation === 'cancel') return await cancel(entry, target, terminalId, target.signal);
  return await start(entry, { ...target, launchId }, target.signal, operation === 'restart' ? terminalId : undefined)
    ?? { ok: false, errorCode: 'sign_in_unavailable', error: 'Sign-in did not start.' };
}

export function useAgentSignIn(target: Readonly<{ serverId?: string | null; machineId: string | null; agentId: string; definitionId?: string }>,
  options?: Readonly<{ reviewNativeSignInLaunch?: ReviewNativeSignInLaunch }>) {
  const activeServer = useActiveServerSnapshot(!target.serverId);
  const serverId = target.serverId?.trim() || activeServer.serverId;
  const { binding, execute, getSignal } = useMountedActionExecution(serverId);
  const review = React.useRef(options?.reviewNativeSignInLaunch);
  review.current = options?.reviewNativeSignInLaunch;
  const boundTarget = React.useMemo<BoundTarget | null>(() => binding?.isCurrent() && target.machineId
    ? { serverId: binding.scope.serverId, machineId: target.machineId, agentId: target.agentId, definitionId: target.definitionId, lifetime: binding } : null,
  [binding, serverId, target.machineId, target.agentId, target.definitionId]);
  const key = boundTarget ? signInEntryKey(boundTarget) : null;
  const entry = React.useMemo(() => key ? getEntry(key) : null, [key]);
  const subscribe = React.useCallback((listener: () => void) => {
    if (!entry || !boundTarget) return () => {};
    entry.listeners.add(listener);
    const retirement = boundTarget.lifetime.onRetire(listener);
    return () => {
      retirement.dispose(); entry.listeners.delete(listener);
    };
  }, [boundTarget, entry]);
  const read = React.useCallback(() => entry && boundTarget?.lifetime.isCurrent() ? entry.state : IDLE, [boundTarget, entry]);
  const state: MachineAgentSignInSession = React.useSyncExternalStore(subscribe, read, read);
  const subscribeScope = React.useCallback((listener: () => void) => {
    if (!entry || !boundTarget) return () => {};
    entry.authenticationListeners.add(listener);
    const retirement = boundTarget.lifetime.onRetire(listener);
    return () => { retirement.dispose(); entry.authenticationListeners.delete(listener); };
  }, [boundTarget, entry]);
  const readScope = React.useCallback(() => entry && boundTarget?.lifetime.isCurrent()
    ? entry.authentication?.signInScope ?? null : null, [boundTarget, entry]);
  const signInScope = React.useSyncExternalStore(subscribeScope, readScope, readScope);
  const executeIntent = React.useCallback(async (operation: 'start' | 'status' | 'cancel' | 'restart', launchId?: AgentSignInLaunchId) => {
    if (!entry || !boundTarget?.lifetime.isCurrent()) return;
    // Cancel/restart address the daemon's acquired process, never a made-up terminal id.
    if ((operation === 'cancel' || operation === 'restart') && !entry.terminalId && entry.opening) await entry.opening;
    const terminalId = entry.terminalId;
    if (operation === 'cancel' && !terminalId) return;
    const actionOperation = !terminalId && operation === 'restart' ? 'start' : operation;
    if (!boundTarget.lifetime.isCurrent()) return;
    const reviewLaunch = actionOperation === 'start' || actionOperation === 'restart' ? review.current : undefined;
    const selectedLaunchId = operation === 'start' ? launchId : entry.state.launchId;
    const reportFailure = (failure: string) => {
      if (!boundTarget.lifetime.isCurrent()) return;
      if (actionOperation === 'start' && !entry.terminalId) {
        publish(entry, { phase: 'failed', failure });
      } else if (actionOperation === 'restart' && entry.state.terminalKey && entry.terminalId === terminalId) {
        publish(entry, { failure });
      }
    };
    const result = await execute(`machines.agents.signIn.${actionOperation}`, {
      machineId: boundTarget.machineId, agentId: boundTarget.agentId,
      ...(boundTarget.definitionId === undefined ? {} : { definitionId: boundTarget.definitionId }),
      ...(actionOperation === 'start' ? { method: 'native' } : {}),
      ...((actionOperation === 'start' || actionOperation === 'restart') && selectedLaunchId ? { launchId: selectedLaunchId } : {}),
      ...((actionOperation === 'cancel' || actionOperation === 'restart') ? { terminalId } : {}),
    }, reviewLaunch ? { reviewNativeSignInLaunch: reviewLaunch } : undefined).catch((error: unknown) => {
      if (operation === 'restart') reportFailure('sign_in_unavailable');
      throw error;
    });
    if (!result.ok && !isActionApprovalDeclinedErrorCode(result.errorCode)) reportFailure(result.errorCode);
    return result;
  }, [boundTarget, entry, execute]);
  const actions = React.useMemo(() => ({
    start: (launchId?: AgentSignInLaunchId) => executeIntent('start', launchId),
    checkAgain: () => executeIntent('status'),
    cancel: () => executeIntent('cancel'),
    restart: () => executeIntent('restart'),
    openTerminalUrl: () => {
      const url = entry?.state.authUrl;
      if (!boundTarget || !url) return;
      return requestOpenExternalUrl(url, {
        serverId: boundTarget.serverId, expectedAccountId: boundTarget.lifetime.scope.accountId, signal: getSignal(),
      });
    },
    copyTerminalDeviceCode: (terminalId: string, text: string) => {
      if (!entry || !boundTarget?.lifetime.isCurrent() || entry.terminalId !== terminalId
        || entry.state.phase !== 'waiting' || entry.terminalExited) return;
      return execute('clipboard.write', { text }, { retainInvocation: true });
    },
    reportTerminalUrl: (event: Pick<DaemonTerminalStreamEventUrl, 'kind' | 'url'> | null) => {
      if (entry && boundTarget?.lifetime.isCurrent() && event?.kind === 'auth' && entry.state.terminalKey) publish(entry, { authUrl: event.url });
    },
    reportTerminalExit: async (terminalId: string) => {
      if (!entry || !boundTarget?.lifetime.isCurrent() || !entry.state.terminalKey || entry.terminalId !== terminalId || entry.terminalExited) return;
      entry.terminalExited = true;
      await entry.checking?.catch(() => null);
      if (!entry.state.terminalKey || !boundTarget.lifetime.isCurrent() || entry.terminalId !== terminalId || entry.state.phase === 'signedIn') return;
      const result = await checkAgain(entry, boundTarget).catch(() => null);
      if (boundTarget.lifetime.isCurrent() && entry.state.terminalKey && entry.terminalId === terminalId && result?.status !== 'signedIn') {
        publish(entry, { phase: 'failed', failure: entry.state.failure ?? 'agent_login_not_confirmed' });
      }
    },
    reportTerminalFailure: (failure: string) => {
      if (entry && boundTarget?.lifetime.isCurrent() && entry.state.terminalKey) { entry.probeAbort?.abort(); publish(entry, { phase: 'failed', failure }); }
    },
  }), [boundTarget, entry, execute, executeIntent, getSignal]);
  return { ...state, state, terminalId: state.terminalKey ? entry?.terminalId ?? null : null,
    available: Boolean(boundTarget?.lifetime.isCurrent()),
    accountLabel: entry?.accountLabel ?? null, signInScope, ...actions };
}

const NO_SIGN_IN_SESSIONS: ReadonlyMap<string, MachineAgentSignInSession> = new Map();

/**
 * The sign-in each listed agent on one Machine is in, read passively (a row or card beside the form): the same
 * Account-scoped entries `useAgentSignIn` and the sign-in Actions drive, so a row reads "waiting in the terminal"
 * while its form holds the terminal open. Unchanged entries keep the snapshot's identity.
 */
export function useMachineAgentSignInSessions(target: Readonly<{
  serverId: string; machineId: string | null; agents: readonly Pick<BoundTarget, 'agentId' | 'definitionId'>[];
}>): ReadonlyMap<string, MachineAgentSignInSession> {
  const { binding } = useServerCredentialAccountScopeBinding(target.serverId);
  const { machineId } = target;
  const agentKeys = Array.from(new Set(target.agents.map(buildMachineAgentInventoryKey).filter(Boolean))).join('\n');
  const rows = React.useMemo(() => !binding || !machineId || !agentKeys ? [] : agentKeys.split('\n').map(agentKey =>
    [agentKey, getEntry(serverAccountScopedResourceKey(binding.scope, 'agent-sign-in', machineId, agentKey))] as const),
  [agentKeys, binding, machineId]);
  const held = React.useRef(NO_SIGN_IN_SESSIONS);
  const subscribe = React.useCallback((listener: () => void) => {
    if (!binding) return () => {};
    for (const [, entry] of rows) entry.listeners.add(listener);
    const retirement = binding.onRetire(listener);
    return () => { retirement.dispose(); for (const [, entry] of rows) entry.listeners.delete(listener); };
  }, [binding, rows]);
  const read = React.useCallback(() => {
    if (!binding?.isCurrent()) return NO_SIGN_IN_SESSIONS;
    const previous = held.current;
    if (previous.size === rows.length && rows.every(([agentId, entry]) => previous.get(agentId) === entry.state)) return previous;
    return held.current = new Map(rows.map(([agentId, entry]) => [agentId, entry.state]));
  }, [binding, rows]);
  return React.useSyncExternalStore(subscribe, read, read);
}

export type MachineCliSignInAuthentication = Omit<AgentSignInStatusResponse, 'checkedAt'>;

/** A CLI's declared connected-account launch (plan E U4): the qualified purpose its Account default is keyed by. */
export type MachineCliConnectedLaunch = Readonly<{
  purpose: Readonly<{ consumer: Readonly<{ pluginId: string; localId: string }>; purpose: string }>;
  service: Readonly<{ pluginId: string; localId: string }>;
}>;

export type MachineCliSignInRow = Readonly<{
  id: string;
  title: string;
  kind: 'agent' | 'systemTool';
  connectedLaunch?: MachineCliConnectedLaunch;
  supportsDeviceCodeSignIn: boolean;
  authentication: MachineCliSignInAuthentication | null;
  signIn: MachineAgentSignInSession;
}>;
const EMPTY_CLI_SIGN_INS: readonly MachineCliSignInRow[] = Object.freeze([]);
type CliSignInsSnapshot = Readonly<{ items: readonly MachineCliSignInRow[]; pending: boolean; settledFor: string | null }>;
const EMPTY_CLI_SIGN_INS_SNAPSHOT: CliSignInsSnapshot = Object.freeze({ items: EMPTY_CLI_SIGN_INS, pending: false, settledFor: null });
const CLI_SIGN_IN_SECTIONS = ['agentsById', 'familiesById.systemTools'] as const;
const SYSTEM_TOOL_SIGN_IN_SECTIONS = ['familiesById.systemTools'] as const;

/** A demanded Machine catalog, with state produced by the existing sign-in Actions and shared process owner. */
export function useMachineCliSignIns(target: Readonly<{
  serverId?: string | null; machineId: string | null; presented: boolean;
  connectedServiceKey?: string | null;
}>) {
  const activeServer = useActiveServerSnapshot(!target.serverId);
  const serverId = target.serverId?.trim() || activeServer.serverId;
  const { binding, execute } = useMountedActionExecution(serverId);
  const serviceKey = target.connectedServiceKey;
  const projection = useDaemonMergedProjectionInputs({ accountLifetime: binding, serverId, machineId: target.machineId,
    enabled: target.presented, sections: serviceKey == null ? CLI_SIGN_IN_SECTIONS : SYSTEM_TOOL_SIGN_IN_SECTIONS });
  const rows = React.useMemo(() => {
    const inputs = projection.inputs;
    if (!binding || !target.machineId || !inputs) return [];
    const agents = Object.entries(serviceKey == null ? inputs.pluginProjectionV2?.agentsById ?? {} : {}).map(([id, agent]) => ({
      id, title: agent.title ?? id, kind: 'agent' as const,
      supportsDeviceCodeSignIn: offersPluginCliDeviceCodeLogin(agent.cli?.auth.loginLaunches),
    }));
    const tools = Object.values(readPublishedDaemonProjectionFamily(inputs, 'systemTools')?.entriesById ?? {})
      .filter(tool => tool.definition.authentication)
      .flatMap(tool => {
        const launch = tool.definition.connectedAccountLaunch;
        const service = !launch ? null : typeof launch.service === 'string'
          ? { pluginId: tool.pluginId, localId: launch.service } : launch.service;
        if (serviceKey != null && (!service || buildQualifiedPluginContributionKey(service) !== serviceKey)) return [];
        return [{ id: tool.id, title: resolvePluginLocalizedStringV2Text(tool.definition.title), kind: 'systemTool' as const,
          supportsDeviceCodeSignIn: offersPluginCliDeviceCodeLogin(tool.definition.authentication?.loginLaunches),
          ...(launch && service ? { connectedLaunch: { service,
            purpose: { consumer: { pluginId: tool.pluginId, localId: tool.definition.id }, purpose: launch.purpose } } } : {}) }];
      });
    return [...agents, ...tools].map(row => ({ ...row,
      entry: getEntry(serverAccountScopedResourceKey(binding.scope, 'agent-sign-in', target.machineId!, row.id)),
    }));
  }, [binding, projection.inputs, serverId, serviceKey, target.machineId]);
  const held = React.useRef<CliSignInsSnapshot>(EMPTY_CLI_SIGN_INS_SNAPSHOT);
  const projectionPhase = projection.phase;
  const subscribe = React.useCallback((listener: () => void) => {
    if (!target.presented || !binding) return () => {};
    for (const row of rows) {
      row.entry.listeners.add(listener); row.entry.authenticationListeners.add(listener);
    }
    const retirement = binding.onRetire(listener);
    return () => {
      retirement.dispose();
      for (const row of rows) {
        row.entry.listeners.delete(listener); row.entry.authenticationListeners.delete(listener);
      }
    };
  }, [binding, rows, target.presented]);
  const read = React.useCallback(() => {
    if (!binding?.isCurrent()) return EMPTY_CLI_SIGN_INS_SNAPSHOT;
    const items = rows.map(({ entry, ...row }) => ({ ...row,
      authentication: entry.authentication, signIn: entry.state,
    })).filter(row => row.authentication?.installed === true
      && (row.authentication.nativeLogin !== 'unsupported' || row.authentication.connectedServices.length > 0));
    // Settling an entirely absent catalog must still publish ready with no rows.
    const pending = rows.some(row => row.entry.authentication === null && row.entry.state.phase !== 'failed');
    // Which CLIs are installed is known only once each has reported, so the rows land together the first time: until
    // then none are published and the section holds its place, instead of growing row by row as reports arrive.
    const settledFor = held.current.settledFor === target.machineId
      || (projectionPhase === 'ready' && !pending) ? target.machineId : null;
    return held.current = retainDeep(held.current, { items: settledFor === null ? EMPTY_CLI_SIGN_INS : items, pending, settledFor });
  }, [binding, projectionPhase, rows, target.machineId]);
  const snapshot = React.useSyncExternalStore(subscribe, read, read);
  const refresh = React.useCallback(async () => {
    if (!target.presented || !target.machineId || projection.phase !== 'ready') return;
    await Promise.all(rows.map(row => execute('machines.agents.signIn.status', { machineId: target.machineId, agentId: row.id })));
  }, [execute, projection.phase, rows, target.machineId, target.presented]);
  React.useEffect(() => { fireAndForget(refresh(), { tag: 'MachineCliSignIns.refresh' }); }, [refresh]);
  const startSignIn = React.useCallback((id: string, choice: Readonly<{ method: 'native' | 'connected'; serviceId?: string; launchId?: AgentSignInLaunchId }>,
    reviewNativeSignInLaunch?: ReviewNativeSignInLaunch) =>
    execute('machines.agents.signIn.start', { machineId: target.machineId, agentId: id, ...choice },
      reviewNativeSignInLaunch ? { reviewNativeSignInLaunch } : undefined), [execute, target.machineId]);
  const phase = projection.phase === 'ready' && snapshot.pending ? 'loading' : projection.phase;
  return { phase, items: snapshot.items, refresh, start: startSignIn };
}
