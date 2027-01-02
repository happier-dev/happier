import { startsWithoutRequesterAccountKeyV1 } from '@happier-dev/protocol/sessions/creation/enrolledWorkflowRunStepV1';
import { projectScopedUsageLimitRecoveryAdmissionV1, resolveAutomaticUsageLimitWait, type UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { isDeepStrictEqual } from 'node:util';

import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import {
  refuseActionOnSessionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1,
} from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { TrackedSession } from '../types';
import { keepScopedSessionRespawnChoices } from '../sessionRegistry';

import {
  assertRequesterSessionAccountContextCurrent,
  type ObserveAuthorizedRequesterSessionSnapshot,
  type ReleaseRequesterSessionRuntimeContext,
  type RequesterSessionRuntimeContext,
  type ResolveRequesterSessionRuntimeContext,
} from './requesterSessionCredentials';
import { isCurrentTrackedSession, type ReadonlyTrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { readRequesterHomeWithinActionLifetime } from './requesterCurrentness';
import { retainRequesterSessionRuntimeContext } from './requesterSessionRuntimeContextLifetime';

type RetainedAttribution = TrackedSession['requesterWorkAttributionV1'];
type SessionReadContext = Pick<RpcHandlerContext, 'authorization' | 'machineAdmission'>;

/**
 * Machine core's one requester-custody view for Session-scoped work. Sessions,
 * devices (computer, browser, simulator) and the broker all consume it, so no
 * role re-derives which Account a Session's work runs as. Selecting a requester
 * and validating its returned context are one read-only resolution phase; the
 * callers' later effects stay outside.
 */
export type RequesterSessionAccountContextCustody = Readonly<{
  /**
   * The Account a Session's work runs as: its requester's context, or null for this Machine's own Account.
   * Another person's Session whose sign-in isn't here has neither, and is refused.
   */
  resolveSessionAccountContext: (sessionId: string | null, retainedAttribution?: RetainedAttribution,
    signal?: AbortSignal, admittedRead?: SessionReadContext,
    observeAuthorizedSessionSnapshot?: ObserveAuthorizedRequesterSessionSnapshot) => Promise<RequesterSessionRuntimeContext | null>;
  withSessionAccountContext: <T>(sessionId: string | null,
    operation: (context: RequesterSessionRuntimeContext | null) => Promise<T>,
    retainedAttribution?: RetainedAttribution, signal?: AbortSignal, admittedRead?: SessionReadContext,
    options?: Readonly<{ waitForHome?: boolean }>) => Promise<T>;
  /**
   * For work that needs no Account of the Session's person from here: this Machine stops its process, asks its
   * runner or reads what was applied to it, and a binding uses the accounts it was made with. A Session whose
   * person's Account content stays closed here gets null, and Home still decides each request.
   * Never choose Account settings, connected accounts or keys through it.
   */
  withSessionProcessContext: <T>(sessionId: string | null,
    operation: (context: RequesterSessionRuntimeContext | null) => Promise<T>,
    retainedAttribution?: RetainedAttribution, signal?: AbortSignal) => Promise<T>;
  assertSessionProcessCurrent: (sessionId: string | null, expected: RequesterSessionRuntimeContext | null,
    retainedAttribution?: RetainedAttribution, signal?: AbortSignal) => Promise<void>;
  assertSessionAccountCurrent: (sessionId: string | null, expected: RequesterSessionRuntimeContext | null,
    retainedAttribution?: RetainedAttribution, signal?: AbortSignal) => Promise<void>;
  /**
   * Whose signed start answers for this Session, because their sign-in isn't here now: they never had Full access,
   * or it was lowered before this start. Undefined when their sign-in is here, and for every other Session.
   */
  readSignedStartRequester: (tracked: TrackedSession | null | undefined, signal?: AbortSignal) => Promise<TrackedSession['scopedSessionRequester']>;
  withSessionAccountHome: <T>(context: RequesterSessionRuntimeContext | null, operation: () => Promise<T>) => Promise<T>;
  releaseSessionAccountContext: (context: RequesterSessionRuntimeContext | null) => Promise<void>;
}>;

export function findTrackedSessionByHappySessionId(
  trackedSessions: Iterable<TrackedSession>,
  sessionIdRaw: string,
): TrackedSession | null {
  const sessionId = sessionIdRaw.trim();
  if (!sessionId) return null;
  for (const tracked of trackedSessions) {
    if (tracked.happySessionId?.trim() === sessionId) return tracked;
  }
  return null;
}

/**
 * Who a tracked Session runs for. The process marker keeps it across a daemon restart and a withdrawn share. A scoped Session
 * has it from the start its person's Home signed, under the Home's own id, so it is given this daemon's name for that Home.
 */
export function readTrackedRequester(tracked: Pick<TrackedSession, 'requesterWorkAttributionV1' | 'scopedSessionRequester'
  | 'spawnOptions'> | null | undefined, serverId: string): RetainedAttribution | undefined {
  const scoped = tracked?.scopedSessionRequester;
  const retained = tracked?.requesterWorkAttributionV1 ?? tracked?.spawnOptions?.requesterWorkAttributionV1;
  // Spawn registration can retain the scoped attribution under the signed Home id as well.
  if (scoped && (!retained || retained.serverId === scoped.attribution.serverId)) {
    return { ...(retained ?? scoped.attribution), serverId };
  }
  return retained;
}

/** The Account a Session on this computer runs for, when its start named one. The Account this daemon runs for otherwise. */
export function readSessionAccountId(session: Parameters<typeof readTrackedRequester>[0]
  & Pick<TrackedSession, 'requesterSessionRuntimeContext'>): string | undefined {
  // Only the Account is read, so the Home needs no name here.
  return (session.requesterSessionRuntimeContext?.bootstrap.attribution ?? readTrackedRequester(session, ''))?.accountId;
}

/** Whether a Session on this computer belongs to somebody other than the Account this daemon runs for. */
export function isAnotherAccountsSession(session: Parameters<typeof readSessionAccountId>[0], custodianAccountId: string | null): boolean {
  const accountId = readSessionAccountId(session);
  return accountId !== undefined && accountId !== custodianAccountId;
}

/**
 * The person a Session or its Run works for when that isn't the Account this daemon runs for: a Run's own person first.
 * `null` is a Run of somebody whom nobody knows.
 */
export function readOtherWorkAccountId(
  session: Parameters<typeof readSessionAccountId>[0] | null | undefined,
  nativeRequester: Readonly<{ requester: Readonly<{ accountId: string }> }> | null | undefined,
  custodianAccountId: string | null | undefined,
): string | null | undefined {
  const accountId = nativeRequester === undefined ? session ? readSessionAccountId(session) : undefined
    : nativeRequester?.requester.accountId ?? null;
  return accountId && accountId === custodianAccountId ? undefined : accountId;
}

/**
 * This Session runs for another person whose encrypted Account can't be read here: its key stays on their devices,
 * also when their sign-in came along with the start. Settings, accounts and native login are only what the start lent.
 * The person's own Restricted computer, and a cold one that only holds their Run, can't read it either.
 */
export function keepsAccountContentClosed(tracked: TrackedSession | null | undefined, custodianAccountId: string | null | undefined): boolean {
  const scoped = tracked?.scopedSessionRequester;
  return startsOnlyByItsPerson(tracked) && (scoped?.attribution.accountId !== custodianAccountId
    || scoped?.start !== undefined && startsWithoutRequesterAccountKeyV1(scoped.start.binding));
}

function readForeignScopedSessionRequester(tracked: Pick<TrackedSession, 'scopedSessionRequester'>) {
  const requester = tracked.scopedSessionRequester;
  const binding = requester?.start?.binding;
  return binding && binding.accountId !== binding.custodianAccountId ? requester : undefined;
}

export function readScopedSessionAutomaticUsageLimitWait(
  tracked: Pick<TrackedSession, 'scopedSessionRequester'>,
  admittedPreference?: UsageLimitRecoveryAdmissionV1,
): boolean | undefined {
  const requester = readForeignScopedSessionRequester(tracked);
  if (!requester) return undefined;
  const preference = admittedPreference === undefined || admittedPreference === 'inherit'
    ? projectScopedUsageLimitRecoveryAdmissionV1(requester.startValues?.sessionStartSettings?.startSettingsApplied)
    : admittedPreference;
  return resolveAutomaticUsageLimitWait(requester.startValues?.automaticUsageLimitWait ? 'auto_wait' : 'ask', preference);
}

export async function keepScopedSessionAutomaticUsageLimitWait(tracked: TrackedSession, enabled: boolean): Promise<boolean> {
  const requester = readForeignScopedSessionRequester(tracked);
  if (!requester || (requester.startValues?.automaticUsageLimitWait ?? false) === enabled) return true;
  const { happySessionId } = tracked;
  if (!happySessionId || !await keepScopedSessionRespawnChoices(tracked.trackingKey, happySessionId, { automaticUsageLimitWait: enabled })) return false;
  tracked.scopedSessionRequester = { ...requester, startValues: { ...requester.startValues, automaticUsageLimitWait: enabled } };
  return true;
}

/** A Session on one signed start: this Machine can neither open its content nor start it again by itself. */
export function startsOnlyByItsPerson(
  tracked: TrackedSession | null | undefined,
): tracked is TrackedSession & Required<Pick<TrackedSession, 'scopedSessionRequester'>> {
  return tracked?.scopedSessionRequester !== undefined;
}

/**
 * A scoped Session's exact requester: the start its person's Home signed for this installation.
 * It holds no Account sign-in, so it lends no credentials or keys. Only that person's admitted API
 * token input on this exact Session consumes it, and that token seals its own Session key.
 */
export type ScopedRequesterSessionCustody = Readonly<{
  attribution: NonNullable<RetainedAttribution>;
  homeServerIdentityId: string;
  serverHttpBaseUrl: string;
  getBoundSessionId: () => string;
  isCurrent: () => Promise<boolean>;
  release: () => Promise<void>;
}>;

export function readScopedRequesterSessionCustody(input: Readonly<{
  trackedSessions: ReadonlyTrackedSessionMap;
  sessionId: string;
  serverId: string;
  serverHttpBaseUrl: string;
  attribution: NonNullable<RetainedAttribution>;
  isCurrent: () => Promise<boolean>;
}>): ScopedRequesterSessionCustody | null {
  const tracked = findTrackedSessionByHappySessionId(input.trackedSessions.values(), input.sessionId);
  const scoped = tracked?.scopedSessionRequester;
  if (!tracked || !scoped || tracked.requesterSessionRuntimeContext
    || !isDeepStrictEqual({ ...scoped.attribution, serverId: input.serverId }, input.attribution)) return null;
  const { sessionId } = input;
  return Object.freeze({
    attribution: input.attribution, homeServerIdentityId: scoped.homeServerIdentityId,
    serverHttpBaseUrl: input.serverHttpBaseUrl, getBoundSessionId: () => sessionId,
    isCurrent: async () => isCurrentTrackedSession(input.trackedSessions, tracked)
      // A changed Role replaces the kept object; the start it runs on stays the same one.
      && tracked.scopedSessionRequester?.attribution === scoped.attribution && !tracked.requesterSessionRuntimeContext && await input.isCurrent(),
    release: async () => {},
  });
}

export function readTrackedSessionRequester(trackedSessions: Iterable<TrackedSession>, sessionId: string, serverId: string): RetainedAttribution | undefined {
  return readTrackedRequester(findTrackedSessionByHappySessionId(trackedSessions, sessionId), serverId);
}

export function createRequesterSessionAccountContextCustody(params: Readonly<{
  trackedSessions: ReadonlyTrackedSessionMap;
  resolveRequesterSessionRuntimeContext?: ResolveRequesterSessionRuntimeContext;
  releaseRequesterSessionRuntimeContext?: ReleaseRequesterSessionRuntimeContext;
  externalActionAccountId?: string | null;
  serverId: string;
  machineId: string;
  /** True once the owning runtime is disposed or quiescing: no new requester-less work is admitted. */
  isRetired: () => boolean;
}>): RequesterSessionAccountContextCustody {
  const resolve = params.resolveRequesterSessionRuntimeContext;
  const releaseSessionAccountContext = async (context: RequesterSessionRuntimeContext | null): Promise<void> => {
    if (context && resolve && params.releaseRequesterSessionRuntimeContext) await params.releaseRequesterSessionRuntimeContext(context);
  };
  const resolveSessionAccountContext: RequesterSessionAccountContextCustody['resolveSessionAccountContext'] = async (
    sessionId, retainedAttribution, signal, admittedRead, observeAuthorizedSessionSnapshot,
  ) => {
    if (sessionId === null) return null;
    const admission = admittedRead?.machineAdmission;
    // An admitted custodian read can use held credentials without reconstructing a Session runtime.
    if (admittedRead?.authorization?.kind === 'session.read' && admittedRead.authorization.sessionId === sessionId
      && admission && isCustodianMachineAdmission(admission) && admission.actorAccountId === params.externalActionAccountId) {
      return null;
    }
    const tracked = findTrackedSessionByHappySessionId(params.trackedSessions.values(), sessionId);
    const attribution = retainedAttribution ?? tracked?.requesterWorkAttributionV1 ?? tracked?.spawnOptions?.requesterWorkAttributionV1;
    const context = (await resolve?.(sessionId, attribution, signal, undefined, undefined, observeAuthorizedSessionSnapshot)) ?? null;
    if (context) {
      try {
        // The resolver returns only a context whose currentness it just read.
        if (attribution && !isDeepStrictEqual(context.bootstrap.attribution, attribution)) {
          throw new PluginError({ code: 'requester_session_not_current' });
        }
        return context;
      } catch (error) {
        await releaseSessionAccountContext(context);
        throw error;
      }
    }
    // The credentials of this Machine's owner are never a substitute.
    if (keepsAccountContentClosed(tracked, params.externalActionAccountId)) {
      if (retainedAttribution && !isDeepStrictEqual(readTrackedRequester(tracked, params.serverId), retainedAttribution)) {
        throw new PluginError({ code: 'requester_session_not_current' });
      }
      throw new PluginError({ code: refuseActionOnSessionWithoutRequesterSignInV1().errorCode, retryable: false,
        message: SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 });
    }
    if (attribution && (attribution.accountId !== params.externalActionAccountId
      || attribution.serverId !== params.serverId || attribution.machineId !== params.machineId)) {
      throw new PluginError({ code: 'requester_session_not_current' });
    }
    return null;
  };
  const withSessionAccountContext: RequesterSessionAccountContextCustody['withSessionAccountContext'] = async (
    sessionId, operation, retainedAttribution, signal, admittedRead, options,
  ) => {
    const read = () => resolveSessionAccountContext(sessionId, retainedAttribution, signal, admittedRead);
    const context = options?.waitForHome ? await readRequesterHomeWithinActionLifetime(read, signal) : await read();
    const releaseOperation = context ? retainRequesterSessionRuntimeContext(context) : null;
    try {
      return await operation(context);
    } finally {
      releaseOperation?.();
      await releaseSessionAccountContext(context);
    }
  };
  const assertSessionAccountCurrent: RequesterSessionAccountContextCustody['assertSessionAccountCurrent'] = async (
    sessionId, expected, retainedAttribution, signal,
  ) => {
    if (sessionId === null) {
      if (expected || params.isRetired()) throw new Error('requester_session_not_current');
      return;
    }
    await assertRequesterSessionAccountContextCurrent({
      expected,
      signal,
      resolveCurrent: () => resolveSessionAccountContext(sessionId, retainedAttribution, signal),
      readTrackedContext: () => findTrackedSessionByHappySessionId(params.trackedSessions.values(), sessionId)
        ?.requesterSessionRuntimeContext ?? null,
    });
  };
  const readSignedStartRequester: RequesterSessionAccountContextCustody['readSignedStartRequester'] = async (tracked, signal) => {
    const scoped = tracked?.scopedSessionRequester;
    if (!scoped?.start) return undefined;
    if (scoped.start.binding.sealsRequesterSignIn !== true) return scoped;
    if (tracked?.requesterSessionRuntimeContext) return undefined;
    const sessionId = tracked?.happySessionId;
    // A start by this daemon already opened the sign-in that was here. A runner from before its restart hasn't asked yet.
    if (!tracked?.reattachedFromDiskMarker || !sessionId) return scoped;
    const context = await readRequesterHomeWithinActionLifetime(async () => await resolve?.(sessionId, undefined, signal) ?? null, signal);
    await releaseSessionAccountContext(context);
    return context ? undefined : scoped;
  };
  const usesOnlyWhatWasLent = (sessionId: string | null) => sessionId !== null
    && keepsAccountContentClosed(findTrackedSessionByHappySessionId(params.trackedSessions.values(), sessionId), params.externalActionAccountId);
  return {
    resolveSessionAccountContext,
    releaseSessionAccountContext,
    withSessionAccountContext,
    withSessionProcessContext: async (sessionId, operation, retainedAttribution, signal) => usesOnlyWhatWasLent(sessionId)
      ? await operation(null) : await withSessionAccountContext(sessionId, operation, retainedAttribution, signal),
    assertSessionProcessCurrent: async (sessionId, expected, retainedAttribution, signal) => {
      if (expected === null && usesOnlyWhatWasLent(sessionId)) return;
      await assertSessionAccountCurrent(sessionId, expected, retainedAttribution, signal);
    },
    assertSessionAccountCurrent,
    readSignedStartRequester,
    withSessionAccountHome: (context, operation) => context
      ? runWithServerHttpBaseUrl(context.bootstrap.serverHttpBaseUrl, operation)
      : operation(),
  };
}
