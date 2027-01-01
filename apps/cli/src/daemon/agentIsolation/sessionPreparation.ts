import type { PreparedRequesterNativeIdentity } from './prepareNativeOperation';
import type { MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { isDeepStrictEqual } from 'node:util';
import { readMachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { MachineMetadataFieldReadV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import type { RequesterAccountActionCustody } from '../sessionEncryption/requesterAccountActionProjection';
import type { PrepareAgentIsolationMember, ResolvedAgentIsolationMemberPlacement } from '../spawn/prepareDaemonAgentIsolationIdentity';
import { selectHostRequesterExecutionIdentity, assertHostRequesterExecutionAdmissionForHost, resolveHostRequesterAgentPlacementForHost, type HostAgentIsolationLaunchContext,
  type HostRequesterExecutionIdentity, type HostRequesterExecutionIdentityInput, isHostAgentIsolationPolicyUnread,
  refuseIsolationNotReady } from './agentIsolationLaunchPolicy';

/** Canonical isolation-readiness signal: resolves only when metadata is actually
 * readable or when closed (daemon stop / terminal registration failure). No timer. */
export function createMachineIsolationReadinessSignal<T>(input: Readonly<{
  read(): T;
  isUnread(snapshot: NoInfer<T>): boolean;
}>): Readonly<{
  awaitReadable(): Promise<void>;
  notifyChanged(): void;
  close(): void;
}> {
  let closed = false;
  let pending: Readonly<{ promise: Promise<void>; resolve: () => void }> | null = null;
  const release = () => {
    if (!pending) return;
    const current = pending;
    pending = null;
    current.resolve();
  };
  return {
    awaitReadable() {
      if (closed || !input.isUnread(input.read())) return Promise.resolve();
      if (!pending) {
        let resolve!: () => void;
        const promise = new Promise<void>(done => { resolve = done; });
        pending = { promise, resolve };
      }
      return pending.promise;
    },
    notifyChanged() {
      if (pending && !input.isUnread(input.read())) release();
    },
    close() {
      closed = true;
      release();
    },
  };
}

/** No timer: the request's own cancellation bounds a wait on a readiness that may never come. */
function untilSettledOrAborted(readable: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { signal?.removeEventListener('abort', done); resolve(); };
    signal?.addEventListener('abort', done, { once: true });
    void readable.then(done, done);
  });
}

/** Both Machine work-kind and native Agent isolation read the same daemon binding. */
export async function readSettledMachineIsolationPolicy<T>(input: Readonly<{
  read(): T;
  isUnread(snapshot: NoInfer<T>): boolean;
  awaitReadable?: HostAgentIsolationLaunchContext['awaitReadable'];
  signal?: AbortSignal;
}>): Promise<T> {
  const snapshot = input.read();
  if (!input.awaitReadable || !input.isUnread(snapshot) || input.signal?.aborted) return snapshot;
  await untilSettledOrAborted(input.awaitReadable(), input.signal);
  return input.signal?.aborted ? snapshot : input.read();
}

/** The one user everybody's Agents run as here, once its setup is proved. A Session and a move of one both start from it. */
export async function prepareSharedAgentNativeIdentity(agentIsolation: HostAgentIsolationLaunchContext | undefined,
  identity: HostRequesterExecutionIdentity, signal?: AbortSignal) {
  await agentIsolation?.qualifyNativeReadiness?.({ requesterIdentity: identity, signal });
  const snapshot = agentIsolation?.read();
  assertHostRequesterExecutionAdmissionForHost({ identity, snapshot, agentLaunchKind: 'exec' });
  // Only this placement reads the native identity; every runner loads the policy above at start.
  const { readAgentIsolationNativeIdentity } = await import('./agentIsolationNativeIdentity');
  return { snapshot, identity: await readAgentIsolationNativeIdentity(signal) };
}

/** Why this Machine cannot run a guest's Session directly, or null when it can. */
export async function readDirectSessionPlacementRefusal(input: Readonly<{
  readMachineMetadataSnapshot?(): MachineMetadataFieldReadV1;
  awaitReadable?: HostAgentIsolationLaunchContext['awaitReadable'];
}>): Promise<'sandbox_required' | 'machine_isolation_policy_unreadable' | null> {
  const { readMachineMetadataSnapshot } = input;
  if (!readMachineMetadataSnapshot) return 'machine_isolation_policy_unreadable';
  const snapshot = await readSettledMachineIsolationPolicy({ read: readMachineMetadataSnapshot,
    isUnread: read => read.status !== 'ready', awaitReadable: input.awaitReadable });
  if (snapshot.status !== 'ready') return 'machine_isolation_policy_unreadable';
  try { return readMachineIsolationPolicyV1(snapshot.metadata)?.workKinds.sessions.kind === 'sandbox' ? 'sandbox_required' : null; }
  catch { return 'machine_isolation_policy_unreadable'; }
}

/**
 * Whether an Agent somebody else than this computer's owner runs here works as another user than the daemon.
 * Its conversation then lies in that user's folder. A policy that can't be read counts as separate.
 */
export async function guestAgentRunsAsAnotherUser(input: Readonly<{
  isOwnersSession: boolean;
  /** A running Session's Agent was started that way, whatever the setting says now. */
  startedAsAnotherUser?: boolean;
  agentIsolation: HostAgentIsolationLaunchContext | undefined;
  signal?: AbortSignal;
}>): Promise<boolean> {
  if (input.isOwnersSession) return false;
  if (input.startedAsAnotherUser) return true;
  if (!input.agentIsolation) return false;
  const { agentIsolation } = input;
  const policy = await readSettledMachineIsolationPolicy({ read: () => agentIsolation.read(),
    isUnread: isHostAgentIsolationPolicyUnread, awaitReadable: agentIsolation.awaitReadable, signal: input.signal });
  return resolveMachineAgentExecutionPlacementV1({ policy: policy ?? { enabled: false }, platform: process.platform }) !== 'daemon';
}

/** Private admitted sources remain distinct: current Account custody never
 * replaces an unavailable historical Session requester. */
export type SessionAgentIsolationAccountSource = Readonly<{
  origin: CurrentMachineExecutionOriginContext;
} & ({ kind: 'freshAccount'; hostAccountAgent: NonNullable<HostRequesterExecutionIdentityInput['hostAccountAgent']> }
  | { kind: 'ordinarySession'; custody: RequesterAccountActionCustody })>;

/**
 * The folder a Run without a chosen one works in, when its work runs as the requester's own user here: the place
 * where that user's Sessions without a folder get theirs. Undefined: the work runs in this computer's own home.
 */
export async function resolveRequesterWorkFolder(options: Parameters<typeof createSessionAgentIsolationMemberPreparation>[0],
  requester: NonNullable<Parameters<ReturnType<typeof createSessionAgentIsolationMemberPreparation>>[0]>,
  work: 'agent' | 'command', lifetimeSignal: AbortSignal, signal?: AbortSignal): Promise<string | undefined> {
  // The computer owner's own command runs as the computer's user.
  if (work === 'command' && requester.bootstrap.attribution.accountId === options.custodianAccountId) return undefined;
  const { agentIsolation } = options;
  const policy = await readSettledMachineIsolationPolicy({ read: () => agentIsolation?.read(),
    isUnread: isHostAgentIsolationPolicyUnread, awaitReadable: agentIsolation?.awaitReadable, signal });
  // A policy that can't be read is refused by the preparation below, as a Session is.
  if (!policy || !isHostAgentIsolationPolicyUnread(policy) && resolveMachineAgentExecutionPlacementV1({ policy,
    platform: process.platform }) !== 'member') return undefined;
  const prepared = await createSessionAgentIsolationMemberPreparation(options)(requester, lifetimeSignal)({ signal });
  return prepared?.kind === 'member' ? prepared.identity.workspaceRoot : undefined;
}

/** Session birth/recovery selects once; native preparation consumes that exact
 * requester through the existing Machine setup owner. */
export function createSessionAgentIsolationMemberPreparation(options: Readonly<{
  machineId: string;
  custodianAccountId?: string | null;
  agentIsolation?: HostAgentIsolationLaunchContext;
  resolveCurrentMachineExecutionOriginContext?(signal?: AbortSignal): Promise<CurrentMachineExecutionOriginContext | null>;
}>) {
  return (
    requester: Readonly<{ bootstrap: Pick<RequesterSessionRuntimeContext['bootstrap'], 'attribution' | 'homeServerIdentityId'> & Readonly<{
      savedSecretOperationContext: Pick<RequesterSessionRuntimeContext['bootstrap']['savedSecretOperationContext'], 'machineAdmission'>;
    }> }> | null | undefined,
    lifetimeSignal: AbortSignal,
    accountSourceInput?: SessionAgentIsolationAccountSource | ((signal: AbortSignal) => Promise<SessionAgentIsolationAccountSource | undefined>),
  ): PrepareAgentIsolationMember => bindSessionNativeIdentityPreparation(async input => {
    const signal = input.signal ? AbortSignal.any([lifetimeSignal, input.signal]) : lifetimeSignal;
    signal.throwIfAborted();
    const birth = requester?.bootstrap;
    const policy = await readSessionAgentIsolationPolicy(options.agentIsolation, signal);
    const isolationEnabled = policy?.enabled === true;
    let identity: HostRequesterExecutionIdentity;
    let homeServerIdentityId: string;
    if (!birth) {
      if (input.requesterWorkAttributionV1
        && input.requesterWorkAttributionV1.accountId !== options.custodianAccountId) {
        throw new PluginError({ code: 'agent_isolation_unavailable',
          message: 'Retained Session requester is unavailable', retryable: false });
      }
      // Both native placements retain the admitted Account source. A missing
      // historical Session requester never becomes focused-Account authority.
      if (!isolationEnabled) {
        return { placement: 'daemon', prepare: async () => { signal.throwIfAborted(); return undefined; } };
      }
      const accountSource = typeof accountSourceInput === 'function' ? await accountSourceInput(signal) : accountSourceInput;
      if (!accountSource || accountSource.origin.machineId !== options.machineId
        || !accountSource.origin.serverIdentityId) throw new PluginError({ code: 'agent_isolation_unavailable',
          message: 'Ordinary Session requester custody is unavailable', retryable: false });
      homeServerIdentityId = accountSource.origin.serverIdentityId;
      if (accountSource.kind === 'freshAccount') {
        identity = selectHostRequesterExecutionIdentity({ hostAccountAgent: accountSource.hostAccountAgent,
          hostHomeServerIdentityId: homeServerIdentityId });
        if (accountSource.hostAccountAgent.custodianAccountId !== options.custodianAccountId)
          identity = { kind: 'unknown', reason: 'requester_authority_unavailable' } as const;
      } else {
        const custody = accountSource.custody;
        if (!custody.getBoundSessionId?.() || input.requesterWorkAttributionV1
          && !isDeepStrictEqual(input.requesterWorkAttributionV1, custody.attribution)) {
          throw new PluginError({ code: 'agent_isolation_unavailable',
            message: 'Ordinary Session requester custody changed', retryable: false });
        }
        identity = selectHostRequesterExecutionIdentity({ sessionRequester: custody.attribution,
          sessionRequesterHomeServerIdentityId: homeServerIdentityId,
          hostHomeServerIdentityId: homeServerIdentityId, sessionCustodianAccountId: options.custodianAccountId });
      }
      if (identity.kind !== 'isolated' || identity.separationRequired
        || identity.requester.accountId !== options.custodianAccountId
        || identity.requester.machineId !== options.machineId
        // An attribution names the Home by this computer's saved profile, a fresh source by the Home's own id.
        || accountSource.kind === 'freshAccount' && input.requesterWorkAttributionV1
          && !isDeepStrictEqual({ ...input.requesterWorkAttributionV1, serverId: identity.requester.serverId }, identity.requester)) {
        throw new PluginError({ code: 'agent_isolation_unavailable',
          message: 'Ordinary Session requester custody is unavailable', retryable: false });
      }
    } else {
      if (input.requesterWorkAttributionV1
        && !isDeepStrictEqual(input.requesterWorkAttributionV1, birth.attribution)) {
        throw new PluginError({ code: 'agent_isolation_unavailable',
          message: 'Retained Session requester changed', retryable: false });
      }
      if (!birth.homeServerIdentityId) throw new PluginError({ code: 'agent_isolation_unavailable',
        message: 'Retained Session Home is unavailable', retryable: false });
      homeServerIdentityId = birth.homeServerIdentityId;
      const origin = await options.resolveCurrentMachineExecutionOriginContext?.(signal);
      identity = selectHostRequesterExecutionIdentity({ sessionRequester: birth.attribution,
        sessionRequesterHomeServerIdentityId: homeServerIdentityId,
        hostHomeServerIdentityId: origin?.machineId === options.machineId ? origin.serverIdentityId : null,
        sessionCustodianAccountId: options.custodianAccountId });
    }
    if (identity.kind !== 'isolated') throw new PluginError({ code: 'agent_isolation_unavailable',
      message: 'Retained Session requester is unavailable', retryable: false });
    return resolveAdmittedSessionNativePlacement({
      identity, homeServerIdentityId, agentIsolation: options.agentIsolation, policy, signal,
      requesterMachineRole: birth?.savedSecretOperationContext.machineAdmission?.role,
    });
  });
}

function bindSessionNativeIdentityPreparation(
  resolvePlacement: NonNullable<PrepareAgentIsolationMember['resolvePlacement']>,
): PrepareAgentIsolationMember {
  const prepare: PrepareAgentIsolationMember = async input => (await resolvePlacement(input)).prepare();
  return Object.assign(prepare, { resolvePlacement });
}

export async function readSessionAgentIsolationPolicy(agentIsolation: HostAgentIsolationLaunchContext | undefined, signal: AbortSignal) {
  const awaitReadable = agentIsolation?.awaitReadable;
  const policy = await readSettledMachineIsolationPolicy({
    read: () => agentIsolation?.read(), isUnread: isHostAgentIsolationPolicyUnread, awaitReadable, signal,
  });
  if (awaitReadable && policy && isHostAgentIsolationPolicyUnread(policy))
    refuseIsolationNotReady(policy.status, 'agent_isolation_unavailable', 'exec');
  return policy;
}

type AdmittedSessionNativeIdentityInput = Readonly<{
  identity: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
  homeServerIdentityId: string;
  agentIsolation?: HostAgentIsolationLaunchContext;
  policy: Awaited<ReturnType<typeof readSessionAgentIsolationPolicy>>;
  signal: AbortSignal;
  requesterMachineRole?: MachineAccessRoleV1;
}>;

function resolveAdmittedSessionNativePlacement(input: AdmittedSessionNativeIdentityInput): ResolvedAgentIsolationMemberPlacement {
  const { identity, homeServerIdentityId, agentIsolation, policy, signal, requesterMachineRole } = input;
  const placement = resolveHostRequesterAgentPlacementForHost({ identity, snapshot: policy });
  return { placement, prepare: async () => {
    signal.throwIfAborted();
    if (placement === 'daemon') return undefined;
    const requesterIdentity = { ...identity, homeServerIdentityId };
    if (placement === 'sharedAgent') {
      return { kind: 'sharedAgent', requesterIdentity,
        ...await prepareSharedAgentNativeIdentity(agentIsolation, identity, signal) };
    }
    if (!agentIsolation?.prepareMember) throw new PluginError({ code: 'agent_isolation_unavailable',
      message: 'Requester native setup is unavailable', retryable: false });
    const native = await agentIsolation.prepareMember({ requesterIdentity, signal, requesterMachineRole });
    return { kind: 'member', requesterIdentity, snapshot: policy, identity: native.identity, daemonObservation: native.daemonObservation };
  } };
}

/** Session birth and a Run's directory effect consume the same native placement. */
export async function prepareAdmittedSessionNativeIdentity(input: AdmittedSessionNativeIdentityInput): Promise<PreparedRequesterNativeIdentity | undefined> {
  return resolveAdmittedSessionNativePlacement(input).prepare();
}
